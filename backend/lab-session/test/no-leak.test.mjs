// @vitest-environment node
// Nothing secret may reach a log line, a DynamoDB write or an error body. The console URL may appear in
// exactly one place: the body of a successful response.
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { FAKE, OTHER_SUB, SUB, createHarness, makeClaims } from './helpers.mjs'

const SECRETS = [
  FAKE.accessKeyId,
  FAKE.secretAccessKey,
  FAKE.sessionToken,
  FAKE.signinToken,
  FAKE.idToken,
  FAKE.email,
  FAKE.name,
  FAKE.prompt,
  SUB,
  OTHER_SUB,
]

const variants = (secret) => [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]

function expectNoSecret(label, text, extra = []) {
  for (const secret of [...SECRETS, ...extra]) {
    for (const v of variants(secret)) expect(text, `${label} leaks ${secret}`).not.toContain(v)
  }
}

// Runs every path (success, remint, each failure) and returns everything an attacker could read.
async function runScenarios() {
  const out = { logs: [], ddb: [], bodies: [], successUrls: [] }
  const collect = (h, results) => {
    out.logs.push(...h.logs)
    out.ddb.push(h.ddb.allCallsJson(), JSON.stringify(h.ddb.all()))
    for (const { res, body } of results) {
      if (res.statusCode === 200) out.successUrls.push(body.url)
      else out.bodies.push(res.body)
    }
  }
  const claims = makeClaims({ email: FAKE.email, name: FAKE.name, 'custom:note': FAKE.idToken })
  const event = (extra = {}) => ({ claims, body: JSON.stringify({ prompt: FAKE.prompt, token: FAKE.idToken }), ...extra })

  // 1. new + remint + too_many_links + duplicate + session_ending
  {
    const h = createHarness()
    const key = randomUUID()
    const r = [await h.call(event({ key }))]
    r.push(await h.call(event({ key })))
    r.push(await h.call(event()))
    h.clock.advanceSeconds(20)
    r.push(await h.call(event()))
    h.clock.advanceSeconds(3500)
    r.push(await h.call(event()))
    collect(h, r)
  }
  // 2. STS failure whose error message contains the secret
  {
    const h = createHarness()
    h.sts.failNext(new Error(`AccessDenied for ${FAKE.accessKeyId} ${FAKE.secretAccessKey} ${FAKE.sessionToken}`))
    collect(h, [await h.call(event())])
  }
  // 3. federation failures whose messages contain the credentials and the sign-in token
  for (const behave of [
    async (url, init) => {
      throw new Error(`fetch failed: ${url} ${init.body ?? ''} ${FAKE.signinToken}`)
    },
    async () => ({ ok: false, status: 500, json: async () => ({ SigninToken: FAKE.signinToken, error: FAKE.secretAccessKey }) }),
    async () => ({ ok: true, status: 200, json: async () => { throw new Error(`bad json ${FAKE.sessionToken}`) } }),
  ]) {
    const h = createHarness()
    h.fetch.behave(behave)
    collect(h, [await h.call(event())])
  }
  // 4. GET federation method (credentials travel in the URL)
  {
    const h = createHarness({ env: { FEDERATION_METHOD: 'GET' } })
    h.fetch.behave(async (url) => {
      throw new Error(`GET ${url}`)
    })
    collect(h, [await h.call(event())])
  }
  // 5. DynamoDB failures with secret-looking messages
  {
    const h = createHarness()
    h.ddb.failNext('putItem', new Error(`ddb ${FAKE.idToken} ${FAKE.email}`))
    collect(h, [await h.call(event())])
  }
  {
    const h = createHarness()
    h.ddb.failNext('transactWriteItems', new Error(`txn ${SUB}`))
    collect(h, [await h.call(event())])
  }
  // 6. claims and request problems, kill switch, bad config
  {
    const h = createHarness()
    const r = [
      await h.call(event({ claims: makeClaims({ token_use: 'access', email: FAKE.email }) })),
      await h.call(event({ claims: makeClaims({ email_verified: 'false', email: FAKE.email }) })),
      await h.call(event({ claims: null })),
      await h.call(event({ key: 'nope' })),
    ]
    collect(h, r)
  }
  {
    const h = createHarness({ env: { LABS_ENABLED: 'false' } })
    collect(h, [await h.call(event())])
  }
  return out
}

describe('no secret leaves the Lambda except the one success URL', () => {
  it('log lines contain no credentials, tokens, URLs, email, name, sub or prompt', async () => {
    const { logs, successUrls } = await runScenarios()
    expect(logs.length).toBeGreaterThan(10)
    const all = logs.join('\n')
    expectNoSecret('logs', all, successUrls)
    expect(all).not.toMatch(/signin\.aws\.amazon\.com|https?:\/\//)
  })

  it('every log line is one JSON object with only the allowed fields', async () => {
    const { logs } = await runScenarios()
    const allowed = ['decision', 'status', 'mode', 'requestId', 'learnerPrefix', 'sessionId', 'tokenUtilization', 'errorName', 'rollbackFailed'].sort()
    for (const line of logs) {
      expect(line).not.toContain('\n')
      const record = JSON.parse(line)
      expect(Object.keys(record).sort()).toEqual(allowed)
    }
  })

  it('DynamoDB receives no credentials, tokens, URLs, email, name, sub or prompt', async () => {
    const { ddb, successUrls } = await runScenarios()
    const all = ddb.join('\n')
    expectNoSecret('ddb', all, successUrls)
    expect(all).not.toMatch(/signin\.aws\.amazon\.com|console\.aws\.amazon\.com/)
  })

  it('error bodies are generic and contain no secret', async () => {
    const { bodies, successUrls } = await runScenarios()
    expect(bodies.length).toBeGreaterThan(10)
    const all = bodies.join('\n')
    expectNoSecret('error bodies', all, successUrls)
    for (const body of bodies) {
      const parsed = JSON.parse(body)
      expect(Object.keys(parsed).every((k) => ['error', 'message', 'retryAfterSeconds', 'expiresAt', 'remainingSeconds'].includes(k))).toBe(true)
      expect(parsed.url).toBeUndefined()
    }
  })

  it('the success URL carries the sign-in token and nothing else secret', async () => {
    const { successUrls } = await runScenarios()
    expect(successUrls.length).toBeGreaterThan(1)
    for (const url of successUrls) {
      expect(url).toContain(encodeURIComponent(FAKE.signinToken))
      for (const secret of [FAKE.accessKeyId, FAKE.secretAccessKey, FAKE.sessionToken, FAKE.idToken, FAKE.email, SUB]) {
        for (const v of variants(secret)) expect(url).not.toContain(v)
      }
    }
  })

  it('the stored usage and session items hold only the documented attributes', async () => {
    const h = createHarness()
    await h.call({ claims: makeClaims({ email: FAKE.email, name: FAKE.name }) })
    const allowedAttrs = new Set([
      'pk', 'sk', 'ttl', 'sessionId', 'startedAt', 'expiresAt', 'mintCount', 'lastMintAt', 'n',
      'learnerHash', 'startTime', 'roleSessionName', 'durationSeconds', 'modelSet', 'policyVersion',
    ])
    for (const item of h.ddb.all()) {
      for (const attr of Object.keys(item)) expect(allowedAttrs.has(attr), `unexpected attribute ${attr}`).toBe(true)
    }
  })
})
