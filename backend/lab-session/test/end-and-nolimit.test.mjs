// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readConfig } from '../src/config.mjs'
import { learnerHash, learnerKeyFromHash } from '../src/identity.mjs'
import { OTHER_SUB, SUB, USER_POOL_ID, createHarness, envWith, makeClaims } from './helpers.mjs'

const KEY = learnerKeyFromHash(learnerHash(USER_POOL_ID, SUB))
const OTHER_KEY = learnerKeyFromHash(learnerHash(USER_POOL_ID, OTHER_SUB))
const PK = `L#${KEY}`
const DAY = '20261103'

describe('no per-learner daily limit (MAX_NEW_SESSIONS_PER_DAY=0)', () => {
  it('is accepted by the config, and an explicit number still works', () => {
    expect(readConfig(envWith({ MAX_NEW_SESSIONS_PER_DAY: '0' })).maxNewSessionsPerDay).toBe(0)
    expect(readConfig(envWith({ MAX_NEW_SESSIONS_PER_DAY: '7' })).maxNewSessionsPerDay).toBe(7)
    expect(() => readConfig(envWith({ MAX_NEW_SESSIONS_PER_DAY: '1001' }))).toThrow()
    expect(() => readConfig(envWith({ MAX_NEW_SESSIONS_PER_DAY: '-1' }))).toThrow()
  })

  it('lets one learner start many labs in a day, and writes no per-learner counter', async () => {
    const h = createHarness({ env: { MAX_NEW_SESSIONS_PER_DAY: '0' } })
    for (let i = 0; i < 6; i += 1) {
      const start = await h.call()
      expect(start.res.statusCode).toBe(200)
      expect(start.body.reused).toBe(false)
      const end = await h.call({ method: 'DELETE' })
      expect(end.res.statusCode).toBe(200)
    }
    expect(h.ddb.get(PK, `DAY#${DAY}`)).toBeUndefined()
    expect(h.ddb.get('G', `DAY#${DAY}`).n).toBe(6)
  })

  it('still applies the global limit, with its own 429 and no per-learner counter involved', async () => {
    const h = createHarness({ env: { MAX_NEW_SESSIONS_PER_DAY: '0', GLOBAL_MAX_SESSIONS_PER_DAY: '2' } })
    expect((await h.call()).res.statusCode).toBe(200)
    await h.call({ method: 'DELETE' })
    expect((await h.call()).res.statusCode).toBe(200)
    await h.call({ method: 'DELETE' })
    const third = await h.call()
    expect(third.res.statusCode).toBe(429)
    expect(third.body.error).toBe('capacity')
  })

  it('a failed start gives back the global slot only, so no counter ever goes negative', async () => {
    const h = createHarness({ env: { MAX_NEW_SESSIONS_PER_DAY: '0' } })
    h.sts.failNext()
    const failed = await h.call()
    expect(failed.res.statusCode).toBe(502)
    expect(h.ddb.get('G', `DAY#${DAY}`).n).toBe(0)
    expect(h.ddb.get(PK, `DAY#${DAY}`)).toBeUndefined()
    expect(h.ddb.get(PK, 'ACTIVE')).toBeUndefined()
  })

  it('a limit above 0 still behaves as before: the fourth start of the day is refused', async () => {
    const h = createHarness({ env: { MAX_NEW_SESSIONS_PER_DAY: '3' } })
    for (let i = 0; i < 3; i += 1) {
      expect((await h.call()).res.statusCode).toBe(200)
      await h.call({ method: 'DELETE' })
    }
    const fourth = await h.call()
    expect(fourth.res.statusCode).toBe(429)
    expect(fourth.body.error).toBe('daily_limit')
  })
})

describe('ending a lab (DELETE /lab/session)', () => {
  it('removes the live session, keeps the usage log and the global count, and says so', async () => {
    const h = createHarness()
    await h.call()
    expect(h.ddb.get(PK, 'ACTIVE')).toBeDefined()
    const { res, body } = await h.call({ method: 'DELETE' })
    expect(res.statusCode).toBe(200)
    expect(body).toEqual({ ended: true })
    expect(h.ddb.get(PK, 'ACTIVE')).toBeUndefined()
    expect(h.ddb.all().filter((r) => r.sk.startsWith('S#'))).toHaveLength(1)
    expect(h.ddb.get('G', `DAY#${DAY}`).n).toBe(1)
    expect(h.lastLog()).toMatchObject({ decision: 'ended', mode: 'end', status: 200 })
  })

  it('is safe to repeat: with nothing to end it answers ended:false', async () => {
    const h = createHarness()
    const none = await h.call({ method: 'DELETE' })
    expect(none.res.statusCode).toBe(200)
    expect(none.body).toEqual({ ended: false })
    await h.call()
    expect((await h.call({ method: 'DELETE' })).body).toEqual({ ended: true })
    expect((await h.call({ method: 'DELETE' })).body).toEqual({ ended: false })
  })

  it('lets a new lab start at once afterwards, as a new session and not a re-mint', async () => {
    const h = createHarness()
    const first = await h.call()
    await h.call({ method: 'DELETE' })
    const second = await h.call()
    expect(second.res.statusCode).toBe(200)
    expect(second.body.reused).toBe(false)
    expect(second.body.sessionId).not.toBe(first.body.sessionId)
  })

  it('never touches STS or the sign-in endpoint', async () => {
    const h = createHarness()
    await h.call()
    const stsBefore = h.sts.calls.length
    const fetchBefore = h.fetch.calls.length
    await h.call({ method: 'DELETE' })
    expect(h.sts.calls.length).toBe(stsBefore)
    expect(h.fetch.calls.length).toBe(fetchBefore)
  })

  it('needs the same sign-in as starting one', async () => {
    const h = createHarness()
    await h.call()
    const noLogin = await h.call({ method: 'DELETE', claims: null })
    expect(noLogin.res.statusCode).toBe(401)
    const notEnrolled = await h.call({ method: 'DELETE', claims: makeClaims({ 'cognito:groups': '[other]' }) })
    expect(notEnrolled.res.statusCode).toBe(403)
    expect(h.ddb.get(PK, 'ACTIVE')).toBeDefined()
  })

  it("only ever ends the caller's own lab", async () => {
    const h = createHarness()
    await h.call()
    const other = await h.call({ method: 'DELETE', claims: makeClaims({ sub: OTHER_SUB }) })
    expect(other.body).toEqual({ ended: false })
    expect(h.ddb.get(PK, 'ACTIVE')).toBeDefined()
    expect(h.ddb.get(`L#${OTHER_KEY}`, 'ACTIVE')).toBeUndefined()
  })

  it('other methods are still refused', async () => {
    const h = createHarness()
    const put = await h.call({ method: 'PUT' })
    expect(put.res.statusCode).toBe(400)
  })
})

describe('asking whether a lab is running (GET /lab/session)', () => {
  it('says no when nothing is running, and writes nothing', async () => {
    const h = createHarness()
    const before = h.ddb.all().length
    const { res, body } = await h.call({ method: 'GET' })
    expect(res.statusCode).toBe(200)
    expect(body).toEqual({ active: false })
    expect(h.ddb.all().length).toBe(before)
    expect(h.lastLog()).toMatchObject({ decision: 'status', mode: 'status', status: 200 })
  })

  it('describes a live lab with its id and time left, and never returns a link', async () => {
    const h = createHarness()
    const start = await h.call()
    h.clock.advanceSeconds(600)
    const { res, body } = await h.call({ method: 'GET' })
    expect(res.statusCode).toBe(200)
    expect(body.active).toBe(true)
    expect(body.sessionId).toBe(start.body.sessionId)
    expect(body.expiresAt).toBe(start.body.expiresAt)
    expect(body.remainingSeconds).toBe(start.body.remainingSeconds - 600)
    expect(JSON.stringify(body)).not.toMatch(/url|signin|token/i)
  })

  it('says no once the lab has run out, and after it is ended', async () => {
    const h = createHarness()
    await h.call()
    h.clock.advanceSeconds(3601)
    expect((await h.call({ method: 'GET' })).body).toEqual({ active: false })
    const h2 = createHarness()
    await h2.call()
    await h2.call({ method: 'DELETE' })
    expect((await h2.call({ method: 'GET' })).body).toEqual({ active: false })
  })

  it('needs the same sign-in as starting one, and only shows the caller their own lab', async () => {
    const h = createHarness()
    await h.call()
    expect((await h.call({ method: 'GET', claims: null })).res.statusCode).toBe(401)
    expect((await h.call({ method: 'GET', claims: makeClaims({ 'cognito:groups': '[other]' }) })).res.statusCode).toBe(403)
    expect((await h.call({ method: 'GET', claims: makeClaims({ sub: OTHER_SUB }) })).body).toEqual({ active: false })
  })

  it('never calls STS or the sign-in endpoint', async () => {
    const h = createHarness()
    await h.call()
    const sts = h.sts.calls.length
    const fetched = h.fetch.calls.length
    await h.call({ method: 'GET' })
    expect(h.sts.calls.length).toBe(sts)
    expect(h.fetch.calls.length).toBe(fetched)
  })
})
