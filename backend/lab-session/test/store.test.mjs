// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { EXPR, RETRY_ATTEMPTS, createStore } from '../src/store.mjs'
import { createFakeDdb } from './fake-ddb.mjs'
import { T0 } from './helpers.mjs'

const NOW = T0 / 1000
const KEY = '0123456789abcdef0123456789abcdef'
const PK = `L#${KEY}`
const DAY = '20261103'

function setup() {
  const ddb = createFakeDdb()
  const store = createStore({ ddb, tableName: 'usage-table' })
  return { ddb, store }
}

const begin = (store, over = {}) =>
  store.beginNewSession({
    learnerKey: KEY,
    sessionId: 'abcdef01',
    now: NOW,
    expiresAt: NOW + 3600,
    perLearnerCap: 3,
    globalCap: 150,
    ...over,
  })

describe('expressions', () => {
  it('alias every attribute name (ttl and others are reserved words)', () => {
    for (const [name, text] of Object.entries(EXPR)) {
      const stripped = text.replace(/attribute_not_exists|attribute_exists|\bAND\b|\bOR\b|\bSET\b|\bADD\b/g, '')
      expect(stripped, name).not.toMatch(/(^|[^#:\w])[a-zA-Z]\w*/)
    }
  })
})

describe('idempotency marker', () => {
  it('accepts a key once and refuses the repeat', async () => {
    const { ddb, store } = setup()
    const key = '3b241101-e2bb-4255-8caf-4136c566a962'
    expect(await store.putRequest({ learnerKey: KEY, key, now: NOW })).toBe(true)
    expect(await store.putRequest({ learnerKey: KEY, key, now: NOW })).toBe(false)
    expect(ddb.get(PK, `REQ#${key}`)).toEqual({ pk: PK, sk: `REQ#${key}`, ttl: NOW + 900 })
  })

  it('scopes the marker to the learner', async () => {
    const { store } = setup()
    const key = '3b241101-e2bb-4255-8caf-4136c566a962'
    expect(await store.putRequest({ learnerKey: KEY, key, now: NOW })).toBe(true)
    expect(await store.putRequest({ learnerKey: 'f'.repeat(32), key, now: NOW })).toBe(true)
  })

  it('turns an unexpected DynamoDB error into lab_unavailable', async () => {
    const { ddb, store } = setup()
    ddb.failNext('putItem', new Error('secret detail'))
    await expect(store.putRequest({ learnerKey: KEY, key: '3b241101-e2bb-4255-8caf-4136c566a962', now: NOW })).rejects.toMatchObject({
      code: 'lab_unavailable',
    })
  })
})

describe('beginNewSession', () => {
  it('writes ACTIVE and both counters in one transaction', async () => {
    const { ddb, store } = setup()
    expect(await begin(store)).toEqual({ ok: true })
    expect(ddb.get(PK, 'ACTIVE')).toEqual({
      pk: PK,
      sk: 'ACTIVE',
      sessionId: 'abcdef01',
      startedAt: NOW,
      expiresAt: NOW + 3600,
      mintCount: 1,
      lastMintAt: NOW,
      ttl: NOW + 7200,
    })
    const counterTtl = Date.UTC(2026, 10, 6) / 1000
    expect(ddb.get(PK, `DAY#${DAY}`)).toMatchObject({ n: 1, ttl: counterTtl })
    expect(ddb.get('G', `DAY#${DAY}`)).toMatchObject({ n: 1, ttl: counterTtl })
    expect(ddb.calls.filter((c) => c.op === 'transactWriteItems')).toHaveLength(1)
  })

  it('fails with "active" while a live session exists and changes nothing', async () => {
    const { ddb, store } = setup()
    await begin(store)
    const before = JSON.stringify(ddb.all())
    expect(await begin(store, { sessionId: '11111111' })).toEqual({ ok: false, reason: 'active' })
    expect(JSON.stringify(ddb.all())).toBe(before)
  })

  it('replaces an expired ACTIVE item', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', { sessionId: '00000009', startedAt: NOW - 4000, expiresAt: NOW - 1, mintCount: 4, lastMintAt: NOW - 100, ttl: NOW + 10 })
    expect(await begin(store)).toEqual({ ok: true })
    expect(ddb.get(PK, 'ACTIVE')).toMatchObject({ sessionId: 'abcdef01', mintCount: 1 })
  })

  it('stops at the per-learner cap with "daily_limit"', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, `DAY#${DAY}`, { n: 3 })
    expect(await begin(store)).toEqual({ ok: false, reason: 'daily_limit' })
    expect(ddb.get(PK, 'ACTIVE')).toBeUndefined()
    expect(ddb.get('G', `DAY#${DAY}`)).toBeUndefined()
  })

  it('stops at the global cap with "capacity"', async () => {
    const { ddb, store } = setup()
    ddb.set('G', `DAY#${DAY}`, { n: 150 })
    expect(await begin(store)).toEqual({ ok: false, reason: 'capacity' })
    expect(ddb.get(PK, 'ACTIVE')).toBeUndefined()
    expect(ddb.get(PK, `DAY#${DAY}`)).toBeUndefined()
  })

  it('reports the first failing item: active, then daily_limit, then capacity', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', { sessionId: '00000009', startedAt: NOW, expiresAt: NOW + 10, mintCount: 1, lastMintAt: NOW, ttl: 1 })
    ddb.set(PK, `DAY#${DAY}`, { n: 3 })
    ddb.set('G', `DAY#${DAY}`, { n: 150 })
    expect(await begin(store)).toEqual({ ok: false, reason: 'active' })
    ddb.set(PK, 'ACTIVE', { sessionId: '00000009', startedAt: NOW, expiresAt: NOW - 1, mintCount: 1, lastMintAt: NOW, ttl: 1 })
    expect(await begin(store)).toEqual({ ok: false, reason: 'daily_limit' })
  })

  it('throws lab_unavailable when the transaction fails for a non-transient reason', async () => {
    const { ddb, store } = setup()
    ddb.failNext('transactWriteItems', ddb.awsError('TransactionCanceledException', { CancellationReasons: [{ Code: 'ValidationError' }, { Code: 'None' }, { Code: 'None' }] }))
    await expect(begin(store)).rejects.toMatchObject({ code: 'lab_unavailable' })
    ddb.failNext('transactWriteItems', ddb.awsError('InternalServerError'))
    await expect(begin(store)).rejects.toMatchObject({ code: 'lab_unavailable' })
  })

  describe('transient conflicts', () => {
    const conflict = (ddb, codes = ['None', 'None', 'TransactionConflict']) =>
      ddb.awsError('TransactionCanceledException', { CancellationReasons: codes.map((Code) => ({ Code })) })
    const quick = (ddb, extra = {}) => createStore({ ddb, tableName: 'usage-table', sleep: async () => {}, ...extra })

    it('retries a TransactionConflict with a jittered delay and then succeeds', async () => {
      const ddb = createFakeDdb()
      const sleeps = []
      const store = quick(ddb, { sleep: async (ms) => void sleeps.push(ms), jitter: () => 0.5 })
      ddb.failNext('transactWriteItems', conflict(ddb))
      ddb.failNext('transactWriteItems', conflict(ddb, ['TransactionConflict', 'None', 'None']))
      expect(await begin(store)).toEqual({ ok: true })
      expect(sleeps).toEqual([60, 120])
      expect(ddb.get(PK, 'ACTIVE')).toBeDefined()
      expect(ddb.get('G', `DAY#${DAY}`).n).toBe(1)
    })

    it('retries throttling reasons too', async () => {
      const ddb = createFakeDdb()
      const store = quick(ddb)
      ddb.failNext('transactWriteItems', conflict(ddb, ['None', 'ThrottlingError', 'None']))
      expect(await begin(store)).toEqual({ ok: true })
    })

    it('gives up after the retry limit with lab_unavailable', async () => {
      const ddb = createFakeDdb()
      const store = quick(ddb)
      for (let i = 0; i <= RETRY_ATTEMPTS; i += 1) ddb.failNext('transactWriteItems', conflict(ddb))
      await expect(begin(store)).rejects.toMatchObject({ code: 'lab_unavailable' })
      expect(ddb.calls.filter((c) => c.op === 'transactWriteItems')).toHaveLength(RETRY_ATTEMPTS + 1)
    })

    it('never retries a real condition failure', async () => {
      const ddb = createFakeDdb()
      const store = quick(ddb)
      ddb.set(PK, `DAY#${DAY}`, { n: 3 })
      expect(await begin(store)).toEqual({ ok: false, reason: 'daily_limit' })
      expect(ddb.calls.filter((c) => c.op === 'transactWriteItems')).toHaveLength(1)
    })

    it('does not retry when a condition failure and a conflict arrive together', async () => {
      const ddb = createFakeDdb()
      const store = quick(ddb)
      ddb.failNext('transactWriteItems', conflict(ddb, ['ConditionalCheckFailed', 'None', 'TransactionConflict']))
      expect(await begin(store)).toEqual({ ok: false, reason: 'active' })
    })

    it('retries a TransactionConflictException on the re-mint update', async () => {
      const ddb = createFakeDdb()
      const store = quick(ddb)
      ddb.set(PK, 'ACTIVE', { sessionId: 'abcdef01', startedAt: NOW - 100, expiresAt: NOW + 3000, mintCount: 1, lastMintAt: NOW - 100, ttl: 1 })
      ddb.failNext('updateItem', ddb.awsError('TransactionConflictException'))
      expect(await store.remint({ learnerKey: KEY, sessionId: 'abcdef01', now: NOW, maxMints: 10, minGapSeconds: 10 })).toEqual({ ok: true })
    })

    it('retries the rollback and reports failure only when every attempt fails', async () => {
      const ddb = createFakeDdb()
      const store = quick(ddb)
      await begin(store)
      ddb.failNext('transactWriteItems', conflict(ddb))
      expect(await store.rollbackNew({ learnerKey: KEY, sessionId: 'abcdef01', now: NOW })).toBe(true)
      expect(ddb.get(PK, 'ACTIVE')).toBeUndefined()
      await begin(store)
      for (let i = 0; i <= RETRY_ATTEMPTS; i += 1) ddb.failNext('transactWriteItems', conflict(ddb))
      expect(await store.rollbackNew({ learnerKey: KEY, sessionId: 'abcdef01', now: NOW })).toBe(false)
    })
  })
})

describe('endActive', () => {
  const active = (over = {}) => ({ sessionId: 'abcdef01', startedAt: NOW - 100, expiresAt: NOW + 3000, mintCount: 1, lastMintAt: NOW - 100, ttl: 1, ...over })
  const staleRead = (ddb, over = {}) =>
    ddb.stubNext('getItem', {
      Item: {
        pk: { S: PK },
        sk: { S: 'ACTIVE' },
        sessionId: { S: 'abcdef01' },
        expiresAt: { N: String(NOW - 1) },
        ...over,
      },
    })

  it('removes the live record and says so, then answers ended:false when repeated', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', active())
    expect(await store.endActive({ learnerKey: KEY })).toEqual({ ended: true })
    expect(ddb.get(PK, 'ACTIVE')).toBeUndefined()
    expect(await store.endActive({ learnerKey: KEY })).toEqual({ ended: false })
  })

  it('sends the delete with the same-session condition', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', active())
    await store.endActive({ learnerKey: KEY })
    const sent = ddb.calls.find((c) => c.op === 'deleteItem').input
    expect(sent.ConditionExpression).toBe(EXPR.deleteMine)
    expect(sent.ExpressionAttributeValues).toEqual({ ':mine': { S: 'abcdef01' } })
  })

  it('does not delete a newer lab that replaced the expired one after the read', async () => {
    const { ddb, store } = setup()
    // The read saw the old, expired session; by the time of the delete a new lab owns the record.
    ddb.set(PK, 'ACTIVE', active({ sessionId: '00000002', expiresAt: NOW + 3600 }))
    staleRead(ddb)
    expect(await store.endActive({ learnerKey: KEY })).toEqual({ ended: false })
    expect(ddb.get(PK, 'ACTIVE')).toMatchObject({ sessionId: '00000002', expiresAt: NOW + 3600 })
  })

  it('answers ended:false when the record vanished between the read and the delete', async () => {
    const { ddb, store } = setup()
    staleRead(ddb)
    expect(await store.endActive({ learnerKey: KEY })).toEqual({ ended: false })
  })

  it('leaves a record that has no session id, and deletes nothing', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', { expiresAt: NOW + 10, ttl: 1 })
    expect(await store.endActive({ learnerKey: KEY })).toEqual({ ended: false })
    expect(ddb.get(PK, 'ACTIVE')).toBeDefined()
    expect(ddb.calls.some((c) => c.op === 'deleteItem')).toBe(false)
  })

  it('turns any other DynamoDB error into lab_unavailable', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', active())
    ddb.failNext('deleteItem', new Error('secret detail'))
    await expect(store.endActive({ learnerKey: KEY })).rejects.toMatchObject({ code: 'lab_unavailable' })
  })
})

describe('undoRemint', () => {
  it('gives the mint back and restores lastMintAt, only if nobody bumped after us', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', { sessionId: 'abcdef01', startedAt: NOW - 100, expiresAt: NOW + 3000, mintCount: 2, lastMintAt: NOW, ttl: 1 })
    const args = { learnerKey: KEY, sessionId: 'abcdef01', now: NOW, previousLastMintAt: NOW - 50 }
    expect(await store.undoRemint(args)).toBe(true)
    expect(ddb.get(PK, 'ACTIVE')).toMatchObject({ mintCount: 1, lastMintAt: NOW - 50 })
    ddb.set(PK, 'ACTIVE', { sessionId: 'abcdef01', startedAt: NOW - 100, expiresAt: NOW + 3000, mintCount: 3, lastMintAt: NOW + 20, ttl: 1 })
    expect(await store.undoRemint(args)).toBe(false)
    expect(ddb.get(PK, 'ACTIVE')).toMatchObject({ mintCount: 3, lastMintAt: NOW + 20 })
  })

  it('never throws', async () => {
    const { ddb, store } = setup()
    ddb.failNext('updateItem', new Error('down'))
    expect(await store.undoRemint({ learnerKey: KEY, sessionId: 'abcdef01', now: NOW, previousLastMintAt: 1 })).toBe(false)
  })
})

describe('remint', () => {
  const active = (over = {}) => ({ sessionId: 'abcdef01', startedAt: NOW - 100, expiresAt: NOW + 3000, mintCount: 1, lastMintAt: NOW - 100, ttl: 1, ...over })
  const mint = (store, over = {}) => store.remint({ learnerKey: KEY, sessionId: 'abcdef01', now: NOW, maxMints: 10, minGapSeconds: 10, ...over })

  it('bumps mintCount and lastMintAt', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', active())
    expect(await mint(store)).toEqual({ ok: true })
    expect(ddb.get(PK, 'ACTIVE')).toMatchObject({ mintCount: 2, lastMintAt: NOW, expiresAt: NOW + 3000 })
  })

  it('refuses inside the minimum gap, at the cap, for another session and after expiry', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', active({ lastMintAt: NOW - 9 }))
    expect(await mint(store)).toEqual({ ok: false })
    ddb.set(PK, 'ACTIVE', active({ lastMintAt: NOW - 10 }))
    expect(await mint(store)).toEqual({ ok: true })
    ddb.set(PK, 'ACTIVE', active({ mintCount: 10 }))
    expect(await mint(store)).toEqual({ ok: false })
    ddb.set(PK, 'ACTIVE', active({ sessionId: '22222222' }))
    expect(await mint(store)).toEqual({ ok: false })
    ddb.set(PK, 'ACTIVE', active({ expiresAt: NOW }))
    expect(await mint(store)).toEqual({ ok: false })
  })

  it('does not touch the counters', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', active())
    await mint(store)
    expect(ddb.get(PK, `DAY#${DAY}`)).toBeUndefined()
    expect(ddb.get('G', `DAY#${DAY}`)).toBeUndefined()
  })
})

describe('getActive', () => {
  it('reads strongly consistent and parses numbers', async () => {
    const { ddb, store } = setup()
    ddb.set(PK, 'ACTIVE', { sessionId: 'abcdef01', startedAt: 5, expiresAt: 6, mintCount: 2, lastMintAt: 4 })
    expect(await store.getActive({ learnerKey: KEY })).toEqual({ sessionId: 'abcdef01', startedAt: 5, expiresAt: 6, mintCount: 2, lastMintAt: 4 })
    expect(ddb.calls.at(-1).input.ConsistentRead).toBe(true)
  })

  it('returns null when there is no item and fails closed on a corrupt one', async () => {
    const { ddb, store } = setup()
    expect(await store.getActive({ learnerKey: KEY })).toBeNull()
    ddb.set(PK, 'ACTIVE', { sessionId: 'oops', startedAt: 5, expiresAt: 6, mintCount: 2, lastMintAt: 4 })
    await expect(store.getActive({ learnerKey: KEY })).rejects.toMatchObject({ code: 'lab_unavailable' })
  })
})

describe('rollbackNew', () => {
  it('removes ACTIVE and returns both counters, keeping nothing else', async () => {
    const { ddb, store } = setup()
    await begin(store)
    expect(await store.rollbackNew({ learnerKey: KEY, sessionId: 'abcdef01', now: NOW })).toBe(true)
    expect(ddb.get(PK, 'ACTIVE')).toBeUndefined()
    expect(ddb.get(PK, `DAY#${DAY}`).n).toBe(0)
    expect(ddb.get('G', `DAY#${DAY}`).n).toBe(0)
  })

  it('does not delete somebody else\'s session and never throws', async () => {
    const { ddb, store } = setup()
    await begin(store)
    expect(await store.rollbackNew({ learnerKey: KEY, sessionId: '99999999', now: NOW })).toBe(false)
    expect(ddb.get(PK, 'ACTIVE')).toBeDefined()
    ddb.failNext('transactWriteItems', new Error('down'))
    await expect(store.rollbackNew({ learnerKey: KEY, sessionId: 'abcdef01', now: NOW })).resolves.toBe(false)
  })
})

describe('usage log', () => {
  it('writes exactly the documented fields', async () => {
    const { ddb, store } = setup()
    await store.putUsageLog({
      learnerKey: KEY,
      sessionId: 'abcdef01',
      roleSessionName: `lab-${KEY.slice(0, 16)}-abcdef01`,
      startedAt: NOW,
      expiresAt: NOW + 3600,
      durationSeconds: 3600,
      modelSet: 'nova',
      policyVersion: 'v1',
    })
    const item = ddb.get(PK, 'S#2026-11-03T12:00:00Z#abcdef01')
    expect(Object.keys(item).sort()).toEqual(
      ['durationSeconds', 'expiresAt', 'learnerHash', 'modelSet', 'pk', 'policyVersion', 'roleSessionName', 'sessionId', 'sk', 'startTime', 'ttl'].sort(),
    )
    expect(item).toMatchObject({
      learnerHash: KEY,
      startTime: '2026-11-03T12:00:00Z',
      expiresAt: NOW + 3600,
      durationSeconds: 3600,
      ttl: NOW + 3600 + 90 * 86400,
    })
  })
})
