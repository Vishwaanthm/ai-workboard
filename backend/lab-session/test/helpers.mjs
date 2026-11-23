// Shared test fixtures: config, events, fake STS, fake fetch, clock, random. Not shipped in the zip.

import { randomUUID } from 'node:crypto'
import { readConfig } from '../src/config.mjs'
import { createHandler } from '../src/handler.mjs'
import { createFakeDdb } from './fake-ddb.mjs'

export const ACCOUNT_ID = '679289940597'
export const USER_POOL_ID = 'ap-southeast-2_AbCdEf123'
export const SITE_URL = 'https://learn.example.org/'
export const SUB = '1a2b3c4d-1111-4222-8333-444455556666'
export const OTHER_SUB = '9f8e7d6c-1111-4222-8333-444455556666'

// Deliberately recognisable fakes, so leak scans can search for them.
export const FAKE = Object.freeze({
  accessKeyId: 'ASIAFAKEACCESSKEYID000',
  secretAccessKey: 'FAKE/Secret+Access/Key/ABCDEFGHIJKLMNOPQRSTUV',
  sessionToken: 'FAKE-SESSION-TOKEN-lots-of-characters-1234567890',
  signinToken: 'FAKE-SIGNIN-TOKEN-abcdefghijklmnop',
  idToken: 'eyJFAKE.IDTOKEN.signature',
  email: 'learner.person@example.org',
  name: 'Learner Person',
  prompt: 'tell me a secret prompt about unicorns',
})

export const BASE_ENV = Object.freeze({
  ACCOUNT_ID,
  ROLE_ARN: `arn:aws:iam::${ACCOUNT_ID}:role/ai-workboard-lab-learner`,
  USER_POOL_ID,
  TABLE_NAME: 'ai-workboard-bedrock-labs-usage',
  SITE_URL,
  LABS_ENABLED: 'true',
  LAB_MODEL_SET: 'nova',
  POLICY_VERSION: 'v1',
})

export const envWith = (overrides = {}) => ({ ...BASE_ENV, ...overrides })
export const configWith = (overrides = {}) => readConfig(envWith(overrides))

// 2026-11-03 12:00:00 UTC.
export const T0 = Date.UTC(2026, 10, 3, 12, 0, 0)

export function createClock(start = T0) {
  let ms = start
  return {
    now: () => ms,
    seconds: () => Math.floor(ms / 1000),
    advanceSeconds(s) {
      ms += s * 1000
    },
    set(value) {
      ms = value
    },
  }
}

export function createRandom() {
  let counter = 0
  // Deterministic and distinct per call: 00000001, 00000002 ...
  return (n) => {
    counter += 1
    const out = Buffer.alloc(n)
    out.writeUInt32BE(counter, n - 4)
    return out
  }
}

export function createFakeSts({ tokenUtilization } = {}) {
  const calls = []
  const failures = []
  return {
    calls,
    failNext(error = new Error(`STS exploded with ${FAKE.secretAccessKey}`)) {
      failures.push(error)
    },
    async assumeRole(input) {
      calls.push(JSON.parse(JSON.stringify(input)))
      if (failures.length) throw failures.shift()
      return {
        Credentials: {
          AccessKeyId: FAKE.accessKeyId,
          SecretAccessKey: FAKE.secretAccessKey,
          SessionToken: FAKE.sessionToken,
          Expiration: new Date(T0 + 3600_000),
        },
        ...(tokenUtilization === undefined ? { PackedPolicySize: 11 } : { SessionTokenUtilization: tokenUtilization }),
      }
    },
  }
}

export function createFakeFetch() {
  const calls = []
  let behavior = null
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init: { ...init, signal: undefined, hasSignal: Boolean(init.signal) } })
    if (behavior) return behavior(url, init)
    return { ok: true, status: 200, json: async () => ({ SigninToken: FAKE.signinToken }) }
  }
  fn.calls = calls
  fn.behave = (b) => {
    behavior = b
  }
  return fn
}

export function makeClaims(overrides = {}) {
  return {
    sub: SUB,
    token_use: 'id',
    email_verified: 'true',
    // API Gateway HTTP APIs pass an array claim as text like this.
    'cognito:groups': '[lab-learners]',
    email: FAKE.email,
    name: FAKE.name,
    aud: 'clientid123',
    ...overrides,
  }
}

export function makeEvent({ claims, headers, body, method = 'POST', key = randomUUID(), requestId = 'req-abc123=' } = {}) {
  const event = {
    version: '2.0',
    routeKey: 'POST /lab/session',
    headers: { 'idempotency-key': key, 'content-type': 'application/json', ...headers },
    requestContext: {
      requestId,
      http: { method, path: '/lab/session' },
      authorizer: { jwt: { claims: claims === undefined ? makeClaims() : claims, scopes: null } },
    },
  }
  if (body !== undefined) event.body = body
  if (claims === null) delete event.requestContext.authorizer
  return event
}

// A complete handler wired to fakes.
export function createHarness({ env = {}, config, start = T0 } = {}) {
  const clock = createClock(start)
  const ddb = createFakeDdb()
  const sts = createFakeSts()
  const fetch = createFakeFetch()
  const logs = []
  const handler = createHandler({
    sts,
    ddb,
    fetch,
    now: clock.now,
    random: createRandom(),
    config: config ?? configWith(env),
    log: (line) => logs.push(line),
  })
  return {
    clock,
    ddb,
    sts,
    fetch,
    logs,
    handler,
    async call(eventOptions) {
      const res = await handler(makeEvent(eventOptions))
      return { res, body: JSON.parse(res.body) }
    },
    lastLog: () => JSON.parse(logs[logs.length - 1]),
  }
}
