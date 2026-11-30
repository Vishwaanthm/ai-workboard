// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createHandler } from '../src/handler.mjs'
import { learnerHash, learnerKeyFromHash, ROLE_SESSION_NAME_PATTERN } from '../src/identity.mjs'
import { createStore } from '../src/store.mjs'
import {
  ACCOUNT_ID,
  FAKE,
  OTHER_SUB,
  SITE_URL,
  SUB,
  USER_POOL_ID,
  configWith,
  createHarness,
  makeClaims,
  makeEvent,
} from './helpers.mjs'

const KEY = learnerKeyFromHash(learnerHash(USER_POOL_ID, SUB))
const OTHER_KEY = learnerKeyFromHash(learnerHash(USER_POOL_ID, OTHER_SUB))
const PK = `L#${KEY}`
const DAY = '20261103'
const SESSION_ID = '00000001'
const ROLE_NAME = `lab-${KEY.slice(0, 16)}-${SESSION_ID}`

describe('NEW session', () => {
  it('returns the documented 200 body and headers', async () => {
    const h = createHarness()
    const { res, body } = await h.call()
    expect(res.statusCode).toBe(200)
    expect(res.headers).toEqual({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    expect(Object.keys(body).sort()).toEqual(
      ['expiresAt', 'learnerCode', 'linkValidSeconds', 'modelSet', 'reused', 'region', 'remainingSeconds', 'sessionId', 'url'].sort(),
    )
    // The learner's own code is the session tag the lab policy matches function names against.
    expect(body.learnerCode).toBe(KEY)
    expect(body).toMatchObject({
      expiresAt: '2026-11-03T13:00:00Z',
      remainingSeconds: 3600,
      linkValidSeconds: 900,
      sessionId: ROLE_NAME,
      reused: false,
      modelSet: 'nova',
      region: 'ap-southeast-2',
    })
    const url = new URL(body.url)
    expect(url.origin + url.pathname).toBe('https://signin.aws.amazon.com/federation')
    expect(url.searchParams.get('Action')).toBe('login')
    expect(url.searchParams.get('Issuer')).toBe(SITE_URL)
    expect(url.searchParams.get('Destination')).toBe(
      'https://ap-southeast-2.console.aws.amazon.com/bedrock/home?region=ap-southeast-2#/',
    )
    expect(url.searchParams.get('SigninToken')).toBe(FAKE.signinToken)
  })

  it('calls STS once with exactly the allowed input', async () => {
    const h = createHarness()
    await h.call()
    expect(h.sts.calls).toHaveLength(1)
    const input = h.sts.calls[0]
    expect(Object.keys(input).sort()).toEqual(['DurationSeconds', 'Policy', 'RoleArn', 'RoleSessionName', 'SourceIdentity', 'Tags'])
    expect(input.RoleArn).toBe(`arn:aws:iam::${ACCOUNT_ID}:role/ai-workboard-lab-learner`)
    expect(input.RoleSessionName).toBe(ROLE_NAME)
    expect(ROLE_SESSION_NAME_PATTERN.test(input.RoleSessionName)).toBe(true)
    expect(input.RoleSessionName.startsWith('lab-')).toBe(true)
    expect(input.DurationSeconds).toBe(3600)
    expect(input.SourceIdentity).toBe('ai-workboard-bedrock-lab')
    expect(input.Tags).toEqual([
      { Key: 'lab', Value: 'bedrock-lab' },
      { Key: 'learner', Value: KEY },
    ])
    const policy = JSON.parse(input.Policy)
    expect(input.Policy.length).toBeLessThanOrEqual(1600)
    expect(policy.Statement[3].Condition.DateGreaterThan['aws:CurrentTime']).toBe('2026-11-03T13:00:00Z')
    expect(JSON.stringify(policy)).not.toMatch(/haiku/i)
  })

  it('uses the Haiku-aware session policy when the model set says so', async () => {
    const h = createHarness({ env: { LAB_MODEL_SET: 'nova-haiku' } })
    const { body } = await h.call()
    expect(body.modelSet).toBe('nova-haiku')
    expect(h.sts.calls[0].Policy).toContain('anthropic.claude-haiku-5-5')
  })

  it('sends one federation call with no SessionDuration', async () => {
    const h = createHarness()
    await h.call()
    expect(h.fetch.calls).toHaveLength(1)
    expect(h.fetch.calls[0].url).toBe('https://signin.aws.amazon.com/federation')
    expect(h.fetch.calls[0].init.body).not.toMatch(/SessionDuration/)
  })

  it('stores ACTIVE, both counters and one usage record, and nothing secret', async () => {
    const h = createHarness()
    await h.call()
    expect(h.ddb.get(PK, 'ACTIVE')).toMatchObject({ sessionId: SESSION_ID, mintCount: 1, expiresAt: h.clock.seconds() + 3600 })
    expect(h.ddb.get(PK, `DAY#${DAY}`).n).toBe(1)
    expect(h.ddb.get('G', `DAY#${DAY}`).n).toBe(1)
    const usage = h.ddb.all().filter((r) => r.sk.startsWith('S#'))
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({ learnerHash: KEY, sessionId: SESSION_ID, roleSessionName: ROLE_NAME, modelSet: 'nova', durationSeconds: 3600 })
    expect(h.ddb.all().some((r) => r.sk.startsWith('REQ#'))).toBe(true)
  })

  it('derives the learner from the sub only, not from email or name', async () => {
    const a = createHarness()
    await a.call({ claims: makeClaims({ email: 'one@example.org', name: 'One' }) })
    const b = createHarness()
    await b.call({ claims: makeClaims({ email: 'two@example.org', name: 'Two' }) })
    expect(a.sts.calls[0].RoleSessionName).toBe(b.sts.calls[0].RoleSessionName)

    const c = createHarness()
    await c.call({ claims: makeClaims({ sub: OTHER_SUB }) })
    expect(c.sts.calls[0].Tags[1].Value).toBe(OTHER_KEY)
    expect(OTHER_KEY).not.toBe(KEY)
  })

  it('ignores a hostile request body completely', async () => {
    const h = createHarness()
    const body = JSON.stringify({ model: 'x', roleArn: 'arn:aws:iam::1:role/admin', duration: 99999, tags: [], destination: 'https://evil.example/', region: 'us-east-1' })
    const { res } = await h.call({ body })
    expect(res.statusCode).toBe(200)
    expect(JSON.stringify(h.sts.calls)).not.toMatch(/evil|admin|99999|us-east-1/)
    expect(h.fetch.calls[0].url + h.fetch.calls[0].init.body).not.toMatch(/evil/)
  })

  it('reports the STS utilisation number in the log only', async () => {
    const h = createHarness()
    await h.call()
    expect(h.lastLog()).toMatchObject({ decision: 'issued', status: 200, mode: 'new', sessionId: SESSION_ID, learnerPrefix: KEY.slice(0, 8), tokenUtilization: 11, requestId: 'req-abc123=' })
  })
})

describe('idempotency', () => {
  it('answers a repeated key with 409 and no link, no STS, no federation', async () => {
    const h = createHarness()
    const key = randomUUID()
    expect((await h.call({ key })).res.statusCode).toBe(200)
    const again = await h.call({ key })
    expect(again.res.statusCode).toBe(409)
    expect(again.body.error).toBe('duplicate_request')
    expect(again.body.url).toBeUndefined()
    expect(h.sts.calls).toHaveLength(1)
    expect(h.fetch.calls).toHaveLength(1)
  })

  it('treats the same key from another learner as new', async () => {
    const h = createHarness()
    const key = randomUUID()
    await h.call({ key })
    const other = await h.call({ key, claims: makeClaims({ sub: OTHER_SUB }) })
    expect(other.res.statusCode).toBe(200)
  })

  it('keeps the marker after a failure, so the client must use a new key', async () => {
    const h = createHarness()
    h.sts.failNext()
    const key = randomUUID()
    expect((await h.call({ key })).res.statusCode).toBe(502)
    expect((await h.call({ key })).body.error).toBe('duplicate_request')
    expect((await h.call()).res.statusCode).toBe(200)
  })
})

describe('RE-MINT', () => {
  it('mints a fresh link for the live session without moving the expiry or counting a new session', async () => {
    const h = createHarness()
    const first = await h.call()
    h.clock.advanceSeconds(600)
    const second = await h.call()
    expect(second.res.statusCode).toBe(200)
    expect(second.body).toMatchObject({ reused: true, sessionId: first.body.sessionId, expiresAt: first.body.expiresAt, remainingSeconds: 3000 })
    expect(second.body.url).not.toBe('')
    expect(h.sts.calls).toHaveLength(2)
    expect(h.sts.calls[1].RoleSessionName).toBe(h.sts.calls[0].RoleSessionName)
    expect(h.sts.calls[1].Tags).toEqual(h.sts.calls[0].Tags)
    expect(h.sts.calls[1].DurationSeconds).toBe(3000)
    expect(JSON.parse(h.sts.calls[1].Policy).Statement[3].Condition.DateGreaterThan['aws:CurrentTime']).toBe(first.body.expiresAt)
    expect(h.ddb.get(PK, 'ACTIVE')).toMatchObject({ mintCount: 2, expiresAt: h.clock.seconds() - 600 + 3600 })
    expect(h.ddb.get(PK, `DAY#${DAY}`).n).toBe(1)
    expect(h.ddb.get('G', `DAY#${DAY}`).n).toBe(1)
    expect(h.ddb.all().filter((r) => r.sk.startsWith('S#'))).toHaveLength(1)
    expect(h.lastLog()).toMatchObject({ decision: 'issued', mode: 'remint', sessionId: SESSION_ID })
  })

  it('uses 900 s credentials with the logical expiry when 300 to 899 s are left', async () => {
    const h = createHarness()
    const first = await h.call()
    h.clock.advanceSeconds(3600 - 600)
    const second = await h.call()
    expect(second.res.statusCode).toBe(200)
    expect(h.sts.calls[1].DurationSeconds).toBe(900)
    expect(second.body.expiresAt).toBe(first.body.expiresAt)
    expect(second.body.remainingSeconds).toBe(600)
    expect(JSON.parse(h.sts.calls[1].Policy).Statement[3].Condition.DateGreaterThan['aws:CurrentTime']).toBe(first.body.expiresAt)
  })

  it('answers 409 session_ending below 300 s and makes no STS call', async () => {
    const h = createHarness()
    const first = await h.call()
    h.clock.advanceSeconds(3600 - 299)
    const second = await h.call()
    expect(second.res.statusCode).toBe(409)
    expect(second.body).toMatchObject({ error: 'session_ending', expiresAt: first.body.expiresAt, remainingSeconds: 299 })
    expect(second.body.url).toBeUndefined()
    expect(h.sts.calls).toHaveLength(1)
  })

  it('allows exactly 300 s left', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(3300)
    const res = await h.call()
    expect(res.res.statusCode).toBe(200)
    expect(h.sts.calls[1].DurationSeconds).toBe(900)
  })

  it('429 too_many_links inside the minimum gap, with a retry time', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(4)
    const res = await h.call()
    expect(res.res.statusCode).toBe(429)
    expect(res.body).toMatchObject({ error: 'too_many_links', retryAfterSeconds: 6 })
    expect(h.sts.calls).toHaveLength(1)
  })

  it('429 too_many_links once the per-session cap is reached', async () => {
    const h = createHarness({ env: { MAX_MINTS_PER_SESSION: '3' } })
    await h.call()
    for (let i = 0; i < 2; i++) {
      h.clock.advanceSeconds(11)
      expect((await h.call()).res.statusCode).toBe(200)
    }
    h.clock.advanceSeconds(11)
    const blocked = await h.call()
    expect(blocked.res.statusCode).toBe(429)
    expect(blocked.body.error).toBe('too_many_links')
    expect(blocked.body.retryAfterSeconds).toBe(3600 - 33)
    expect(h.sts.calls).toHaveLength(3)
  })

  it('takes the re-mint path when another request created the session between our read and write', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(60)
    h.ddb.stubNext('getItem', {}) // stale read: pretend there is no live session
    const res = await h.call()
    expect(res.res.statusCode).toBe(200)
    expect(res.body.reused).toBe(true)
    expect(h.ddb.get(PK, `DAY#${DAY}`).n).toBe(1)
    expect(h.ddb.get(PK, 'ACTIVE').mintCount).toBe(2)
  })
})

// Guard for the live report of 2026-11-21 (a Start after a session ran out opened the old, expired role session).
// The server was checked and never reuses an expired record: the ACTIVE item stays in DynamoDB until its TTL
// sweep (up to ~48 h after its ttl), so liveness has to come from expiresAt, not from the item existing.
describe('an expired session is never reused', () => {
  it.each([3600, 3601, 3900, 7300])('a Start %i s after the first one gets a fresh role session, not a re-mint', async (gap) => {
    const h = createHarness()
    const first = await h.call()
    const oldRecord = h.ddb.get(PK, 'ACTIVE')
    h.clock.advanceSeconds(gap)
    // TTL lag: the old ACTIVE item is still there.
    expect(h.ddb.get(PK, 'ACTIVE')).toEqual(oldRecord)
    const second = await h.call()
    expect(second.res.statusCode).toBe(200)
    expect(second.body.reused).toBe(false)
    expect(second.body.sessionId).not.toBe(first.body.sessionId)
    expect(second.body.remainingSeconds).toBe(3600)
    expect(second.body.expiresAt).not.toBe(first.body.expiresAt)
    // A new AssumeRole with a different role session name and a time Deny a full hour ahead of now.
    const [firstCall, secondCall] = h.sts.calls
    expect(secondCall.RoleSessionName).not.toBe(firstCall.RoleSessionName)
    expect(secondCall.DurationSeconds).toBe(3600)
    expect(JSON.parse(secondCall.Policy).Statement[3].Condition.DateGreaterThan['aws:CurrentTime']).toBe(second.body.expiresAt)
    expect(h.ddb.get(PK, 'ACTIVE')).toMatchObject({ sessionId: '00000002', mintCount: 1, expiresAt: h.clock.seconds() + 3600 })
  })

  it('the status call of a live lab returns the same learner code a start gives', async () => {
    const h = createHarness()
    const started = await h.call()
    const status = await h.call({ method: 'GET' })
    expect(status.body.active).toBe(true)
    expect(status.body.learnerCode).toBe(KEY)
    expect(status.body.learnerCode).toBe(started.body.learnerCode)
    expect(status.body.learnerCode).toMatch(/^[0-9a-f]{32}$/)
  })

  it('the status call reports no live lab once the session has run out, even though the item is still stored', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(3600)
    expect(h.ddb.get(PK, 'ACTIVE')).toBeDefined()
    const status = await h.call({ method: 'GET' })
    expect(status.body).toEqual({ active: false })
  })

  it('a re-mint is refused at the database when the stored session has expired (stale read race)', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(3600)
    const store = createStore({ ddb: h.ddb, tableName: 'ai-workboard-bedrock-labs-usage' })
    const bump = await store.remint({ learnerKey: KEY, sessionId: '00000001', now: h.clock.seconds(), maxMints: 10, minGapSeconds: 10 })
    expect(bump).toEqual({ ok: false })
  })

  it('ending the expired session, then starting, also gives a fresh role session', async () => {
    const h = createHarness()
    const first = await h.call()
    h.clock.advanceSeconds(4000)
    expect((await h.call({ method: 'DELETE' })).body).toEqual({ ended: true })
    const second = await h.call()
    expect(second.body.sessionId).not.toBe(first.body.sessionId)
    expect(second.body.reused).toBe(false)
  })
})

describe('caps', () => {
  it('429 daily_limit on the fourth new session of a UTC day, with seconds to midnight', async () => {
    const h = createHarness()
    for (let i = 0; i < 3; i++) {
      expect((await h.call()).res.statusCode).toBe(200)
      h.clock.advanceSeconds(3601)
    }
    const blocked = await h.call()
    expect(blocked.res.statusCode).toBe(429)
    expect(blocked.body.error).toBe('daily_limit')
    expect(blocked.body.retryAfterSeconds).toBe(Date.UTC(2026, 10, 4) / 1000 - h.clock.seconds())
    expect(h.sts.calls).toHaveLength(3)
    expect(h.lastLog().decision).toBe('daily_limit')
  })

  it('the cap resets on the next UTC day', async () => {
    const h = createHarness({ env: { MAX_NEW_SESSIONS_PER_DAY: '1' }, start: Date.UTC(2026, 10, 3, 22, 0, 0) })
    expect((await h.call()).res.statusCode).toBe(200)
    h.clock.advanceSeconds(3700)
    expect((await h.call()).body.error).toBe('daily_limit')
    h.clock.advanceSeconds(3600)
    expect((await h.call()).res.statusCode).toBe(200)
  })

  it('429 capacity when the global cap is reached, for another learner', async () => {
    const h = createHarness({ env: { GLOBAL_MAX_SESSIONS_PER_DAY: '1' } })
    expect((await h.call()).res.statusCode).toBe(200)
    const other = await h.call({ claims: makeClaims({ sub: OTHER_SUB }) })
    expect(other.res.statusCode).toBe(429)
    expect(other.body.error).toBe('capacity')
    expect(typeof other.body.retryAfterSeconds).toBe('number')
    expect(h.sts.calls).toHaveLength(1)
  })

  it('re-mints do not count against the global cap', async () => {
    const h = createHarness({ env: { GLOBAL_MAX_SESSIONS_PER_DAY: '1' } })
    await h.call()
    h.clock.advanceSeconds(20)
    expect((await h.call()).res.statusCode).toBe(200)
  })
})

describe('rollback and failing closed', () => {
  const expectClean = (h) => {
    expect(h.ddb.get(PK, 'ACTIVE')).toBeUndefined()
    expect(h.ddb.get(PK, `DAY#${DAY}`).n).toBe(0)
    expect(h.ddb.get('G', `DAY#${DAY}`).n).toBe(0)
    expect(h.ddb.all().filter((r) => r.sk.startsWith('S#'))).toHaveLength(0)
  }

  it('rolls back when STS fails and returns 502 with no link', async () => {
    const h = createHarness()
    h.sts.failNext()
    const { res, body } = await h.call()
    expect(res.statusCode).toBe(502)
    expect(body).toMatchObject({ error: 'lab_unavailable' })
    expect(body.url).toBeUndefined()
    expectClean(h)
    expect(h.ddb.all().some((r) => r.sk.startsWith('REQ#'))).toBe(true)
    expect(h.fetch.calls).toHaveLength(0)
  })

  it('rolls back when STS returns no credentials', async () => {
    const h = createHarness()
    h.sts.assumeRole = async () => ({})
    expect((await h.call()).res.statusCode).toBe(502)
    expectClean(h)
  })

  it('rolls back when federation answers with an error status', async () => {
    const h = createHarness()
    h.fetch.behave(async () => ({ ok: false, status: 400, json: async () => ({}) }))
    expect((await h.call()).res.statusCode).toBe(502)
    expectClean(h)
  })

  it('rolls back when federation throws or returns junk', async () => {
    for (const behave of [
      async () => {
        throw new Error('network down')
      },
      async () => ({ ok: true, status: 200, json: async () => ({ SigninToken: 7 }) }),
    ]) {
      const h = createHarness()
      h.fetch.behave(behave)
      const { res, body } = await h.call()
      expect(res.statusCode).toBe(502)
      expect(body.error).toBe('lab_unavailable')
      expectClean(h)
    }
  })

  it('rolls back when the usage record cannot be written', async () => {
    const h = createHarness()
    // putItem calls: 1 = REQ marker, 2 = usage log.
    const original = h.ddb.putItem
    let n = 0
    h.ddb.putItem = async (input) => {
      n += 1
      if (n === 2) throw new Error('write failed')
      return original(input)
    }
    const { res, body } = await h.call()
    expect(res.statusCode).toBe(502)
    expect(body.url).toBeUndefined()
    expectClean(h)
  })

  it('a failed rollback still returns 502 and the next request recovers through the re-mint path', async () => {
    const h = createHarness()
    h.sts.failNext()
    const original = h.ddb.transactWriteItems.bind(h.ddb)
    let n = 0
    h.ddb.transactWriteItems = async (input) => {
      n += 1
      if (n === 2) throw new Error('rollback failed')
      return original(input)
    }
    expect((await h.call()).res.statusCode).toBe(502)
    expect(h.ddb.get(PK, 'ACTIVE')).toBeDefined()
    // The leaked reservation is flagged in the log (metric filter RollbackFailed), not silent.
    expect(h.lastLog().rollbackFailed).toBe(true)
    h.clock.advanceSeconds(11)
    const next = await h.call()
    expect(next.res.statusCode).toBe(200)
    expect(next.body.reused).toBe(true)
  })

  it('retries a rollback that hits a transaction conflict on the hot global counter', async () => {
    const h = createHarness()
    h.sts.failNext()
    const conflict = h.ddb.awsError('TransactionCanceledException', {
      CancellationReasons: [{ Code: 'None' }, { Code: 'None' }, { Code: 'TransactionConflict' }],
    })
    const original = h.ddb.transactWriteItems.bind(h.ddb)
    let n = 0
    h.ddb.transactWriteItems = async (input) => {
      n += 1
      if (n === 2) throw conflict
      return original(input)
    }
    expect((await h.call()).res.statusCode).toBe(502)
    expectClean(h)
    expect(h.lastLog().rollbackFailed).toBeNull()
  })

  it('a NEW session survives a transaction conflict on the start', async () => {
    const h = createHarness()
    h.ddb.failNext(
      'transactWriteItems',
      h.ddb.awsError('TransactionCanceledException', {
        CancellationReasons: [{ Code: 'None' }, { Code: 'None' }, { Code: 'TransactionConflict' }],
      }),
    )
    const { res, body } = await h.call()
    expect(res.statusCode).toBe(200)
    expect(body.reused).toBe(false)
  })

  it('a failed re-mint STS call gives 502 and no link', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(20)
    h.sts.failNext()
    const { res, body } = await h.call()
    expect(res.statusCode).toBe(502)
    expect(body.url).toBeUndefined()
    expect(h.ddb.get(PK, 'ACTIVE')).toBeDefined()
  })

  it('a failed re-mint gives the mint back, so the retry is not blocked by the minimum gap', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(20)
    const before = h.ddb.get(PK, 'ACTIVE')
    h.sts.failNext()
    expect((await h.call()).res.statusCode).toBe(502)
    expect(h.ddb.get(PK, 'ACTIVE')).toMatchObject({ mintCount: before.mintCount, lastMintAt: before.lastMintAt })
    expect(h.lastLog().rollbackFailed).toBeNull()
    // Nothing was delivered, so an immediate retry is allowed (no 429 too_many_links).
    const retry = await h.call()
    expect(retry.res.statusCode).toBe(200)
    expect(retry.body.reused).toBe(true)
  })

  it('many failed re-mints never use up the per-session link allowance', async () => {
    const h = createHarness({ env: { MAX_MINTS_PER_SESSION: '3' } })
    await h.call()
    h.clock.advanceSeconds(20)
    for (let i = 0; i < 6; i += 1) {
      h.sts.failNext()
      expect((await h.call()).res.statusCode).toBe(502)
    }
    expect((await h.call()).res.statusCode).toBe(200)
  })

  it('flags rollbackFailed when the re-mint undo itself fails', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(20)
    h.sts.failNext()
    const original = h.ddb.updateItem.bind(h.ddb)
    let n = 0
    h.ddb.updateItem = async (input) => {
      n += 1
      if (n === 2) throw new Error('undo failed')
      return original(input)
    }
    expect((await h.call()).res.statusCode).toBe(502)
    expect(h.lastLog().rollbackFailed).toBe(true)
  })

  it('maps a DynamoDB outage on the first call to 502 lab_unavailable', async () => {
    const h = createHarness()
    h.ddb.failNext('putItem', new Error('ddb down'))
    const { res, body } = await h.call()
    expect(res.statusCode).toBe(502)
    expect(body.error).toBe('lab_unavailable')
    expect(h.sts.calls).toHaveLength(0)
  })

  it('maps an unexpected exception to 500 internal_error with a generic body', async () => {
    const h = createHarness()
    // A failure that is not a LabError (here the clock) must still end as a generic 500.
    const handler = createHandler({
      sts: h.sts,
      ddb: h.ddb,
      fetch: h.fetch,
      now: () => {
        throw new TypeError('clock exploded')
      },
      random: () => Buffer.alloc(4),
      config: configWith(),
      log: (line) => h.logs.push(line),
    })
    const res = await handler(makeEvent())
    expect(res.statusCode).toBe(500)
    expect(JSON.parse(res.body)).toEqual({ error: 'internal_error', message: 'Something went wrong. Please try again.' })
    expect(JSON.parse(h.logs.at(-1))).toMatchObject({ decision: 'internal_error', errorName: 'TypeError' })
  })

  it('maps a bad environment to 500 internal_error without crashing', async () => {
    const logs = []
    const handler = createHandler({
      sts: {},
      ddb: {},
      fetch: () => {},
      now: Date.now,
      random: () => Buffer.alloc(4),
      config: () => {
        throw new Error('ROLE_ARN is required')
      },
      log: (line) => logs.push(line),
    })
    const res = await handler(makeEvent())
    expect(res.statusCode).toBe(500)
    expect(JSON.parse(res.body).error).toBe('internal_error')
    expect(res.body).not.toContain('ROLE_ARN')
  })
})

describe('kill switch', () => {
  it('returns 503 labs_disabled before any AWS call', async () => {
    const h = createHarness({ env: { LABS_ENABLED: 'false' } })
    const { res, body } = await h.call()
    expect(res.statusCode).toBe(503)
    expect(body.error).toBe('labs_disabled')
    expect(h.ddb.calls).toHaveLength(0)
    expect(h.sts.calls).toHaveLength(0)
    expect(h.fetch.calls).toHaveLength(0)
  })

  it('is off unless LABS_ENABLED is exactly "true"', async () => {
    for (const value of [undefined, '', 'TRUE', '1', 'yes']) {
      const env = value === undefined ? { LABS_ENABLED: undefined } : { LABS_ENABLED: value }
      const h = createHarness({ env })
      expect((await h.call()).res.statusCode).toBe(503)
    }
  })

  it('wins even over bad claims', async () => {
    const h = createHarness({ env: { LABS_ENABLED: 'false' } })
    expect((await h.call({ claims: null })).res.statusCode).toBe(503)
  })
})

describe('request and claim validation', () => {
  const noAwsCalls = (h) => {
    expect(h.ddb.calls).toHaveLength(0)
    expect(h.sts.calls).toHaveLength(0)
    expect(h.fetch.calls).toHaveLength(0)
  }

  it('401 for a missing authorizer context, an access token or a bad sub', async () => {
    for (const claims of [null, makeClaims({ token_use: 'access' }), makeClaims({ sub: 'x' }), {}]) {
      const h = createHarness()
      const { res, body } = await h.call({ claims })
      expect(res.statusCode).toBe(401)
      expect(body.error).toBe('unauthorized')
      noAwsCalls(h)
    }
  })

  it('403 email_not_verified by default, allowed when the switch is off', async () => {
    const h = createHarness()
    const { res, body } = await h.call({ claims: makeClaims({ email_verified: 'false' }) })
    expect(res.statusCode).toBe(403)
    expect(body.error).toBe('email_not_verified')
    noAwsCalls(h)

    const open = createHarness({ env: { REQUIRE_EMAIL_VERIFIED: 'false' } })
    expect((await open.call({ claims: makeClaims({ email_verified: 'false' }) })).res.statusCode).toBe(200)
  })

  it('403 not_enrolled when the learner is not in the lab group, before any AWS call', async () => {
    for (const groups of [undefined, '[other]']) {
      const h = createHarness()
      const { res, body } = await h.call({ claims: makeClaims({ 'cognito:groups': groups }) })
      expect(res.statusCode).toBe(403)
      expect(body.error).toBe('not_enrolled')
      expect(h.lastLog().decision).toBe('not_enrolled')
      noAwsCalls(h)
    }
    const off = createHarness({ env: { REQUIRED_GROUP: '' } })
    expect((await off.call({ claims: makeClaims({ 'cognito:groups': undefined }) })).res.statusCode).toBe(200)
  })

  it('a Google learner without email_verified gets a link when enrolled', async () => {
    const h = createHarness()
    const claims = makeClaims({ email_verified: undefined, identities: '[{"providerName":"Google"}]', 'cognito:username': 'Google_1234' })
    expect((await h.call({ claims })).res.statusCode).toBe(200)
  })

  it('400 for a missing or malformed Idempotency-Key', async () => {
    for (const key of [undefined, '', 'abc', '3b241101-e2bb-1255-8caf-4136c566a962']) {
      const h = createHarness()
      const event = makeEvent({ key })
      if (key === undefined) delete event.headers['idempotency-key']
      const res = await h.handler(event)
      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body).error).toBe('bad_request')
      noAwsCalls(h)
    }
  })

  it('reads the header case-insensitively', async () => {
    const h = createHarness()
    const event = makeEvent({})
    event.headers = { 'Idempotency-Key': randomUUID() }
    expect((await h.handler(event)).statusCode).toBe(200)
  })

  it('400 for a body over 1 KB (plain or base64) and for a non-POST method', async () => {
    const h = createHarness()
    expect((await h.call({ body: 'x'.repeat(1025) })).res.statusCode).toBe(400)
    const b64 = makeEvent({ body: Buffer.from('y'.repeat(1025)).toString('base64') })
    b64.isBase64Encoded = true
    expect((await h.handler(b64)).statusCode).toBe(400)
    expect((await h.call({ method: 'PUT' })).res.statusCode).toBe(400)
    noAwsCalls(h)
    expect((await h.call({ body: 'x'.repeat(1024) })).res.statusCode).toBe(200)
  })

  it('every response carries the no-store headers', async () => {
    const h = createHarness({ env: { LABS_ENABLED: 'false' } })
    const res = await h.handler(makeEvent())
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.headers['Referrer-Policy']).toBe('no-referrer')
    expect(res.headers['Content-Type']).toBe('application/json')
  })
})

describe('error table', () => {
  it('uses the contract status for every code', async () => {
    const { ERRORS } = await import('../src/http.mjs')
    expect(Object.fromEntries(Object.entries(ERRORS).map(([k, v]) => [k, v.status]))).toEqual({
      bad_request: 400,
      unauthorized: 401,
      email_not_verified: 403,
      not_enrolled: 403,
      duplicate_request: 409,
      session_ending: 409,
      daily_limit: 429,
      capacity: 429,
      too_many_links: 429,
      internal_error: 500,
      lab_unavailable: 502,
      labs_disabled: 503,
    })
  })
})
