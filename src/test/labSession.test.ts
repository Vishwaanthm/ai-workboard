import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { storageKeys } from '@/lib/storage'
import {
  LEARNER_CODE_PATTERN,
  UUID_V4_PATTERN,
  clearStoredSession,
  functionNamePrefix,
  mapError,
  newIdempotencyKey,
  readLabApiUrl,
  readStoredSession,
  startLabSession,
  storeSession,
} from '@/lib/labSession'
import { clearIdToken, readIdToken, saveIdToken } from '@/lib/labToken'

const BASE = 'https://abc123.execute-api.ap-southeast-2.amazonaws.com'
const SECRET_URL =
  'https://signin.aws.amazon.com/federation?Action=login&Issuer=https%3A%2F%2Fsite.example%2F&Destination=x&SigninToken=SECRET-SIGNIN-TOKEN'

const okBody = (extra: Record<string, unknown> = {}) => ({
  url: SECRET_URL,
  expiresAt: '2026-11-03T13:00:00Z',
  remainingSeconds: 3599,
  linkValidSeconds: 900,
  sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c',
  reused: false,
  modelSet: 'nova',
  region: 'ap-southeast-2',
  ...extra,
})

function reply(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => reply(status, body))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('readLabApiUrl', () => {
  it('is off when the setting is empty or missing', () => {
    vi.stubEnv('VITE_LAB_API_URL', '')
    expect(readLabApiUrl()).toBeNull()
    vi.stubEnv('VITE_LAB_API_URL', '   ')
    expect(readLabApiUrl()).toBeNull()
  })

  it('trims spaces and trailing slashes', () => {
    vi.stubEnv('VITE_LAB_API_URL', `  ${BASE}//  `)
    expect(readLabApiUrl()).toBe(BASE)
  })

  it('refuses plain http, except for a local development API', () => {
    // The learner's ID token is sent to this address, so it must not travel in the clear.
    vi.stubEnv('VITE_LAB_API_URL', 'http://abc123.execute-api.ap-southeast-2.amazonaws.com')
    expect(readLabApiUrl()).toBeNull()
    vi.stubEnv('VITE_LAB_API_URL', 'http://localhost.evil.example')
    expect(readLabApiUrl()).toBeNull()
    vi.stubEnv('VITE_LAB_API_URL', 'http://localhost:8787/')
    expect(readLabApiUrl()).toBe('http://localhost:8787')
    vi.stubEnv('VITE_LAB_API_URL', 'http://127.0.0.1:3000')
    expect(readLabApiUrl()).toBe('http://127.0.0.1:3000')
  })

  it('refuses something that is not an address', () => {
    vi.stubEnv('VITE_LAB_API_URL', 'abc123.execute-api.example')
    expect(readLabApiUrl()).toBeNull()
  })
})

describe('newIdempotencyKey', () => {
  it('is a version 4 UUID, different every time', () => {
    const keys = new Set(Array.from({ length: 20 }, () => newIdempotencyKey()))
    expect(keys.size).toBe(20)
    for (const key of keys) expect(key).toMatch(UUID_V4_PATTERN)
  })

  it('still makes one when randomUUID is missing', () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a) })
    expect(newIdempotencyKey()).toMatch(UUID_V4_PATTERN)
  })
})

describe('startLabSession request', () => {
  it('posts to /lab/session with the token and a key, an empty body, and no cookies', async () => {
    const fetchMock = stubFetch(200, okBody())
    const result = await startLabSession('id.token.value', BASE)
    expect(result.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE}/lab/session`)
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{}')
    expect(init.credentials).toBe('omit')
    expect(init.referrerPolicy).toBe('no-referrer')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer id.token.value')
    expect(headers['Content-Type']).toBe('application/json')
    expect(headers['Idempotency-Key']).toMatch(UUID_V4_PATTERN)
  })

  it('uses a new Idempotency-Key for every call', async () => {
    const fetchMock = stubFetch(200, okBody())
    await startLabSession('t', BASE)
    await startLabSession('t', BASE)
    const keys = fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)['Idempotency-Key'])
    expect(keys[0]).not.toBe(keys[1])
  })

  it('sends nothing the browser could choose (no model, role, region or duration)', async () => {
    const fetchMock = stubFetch(200, okBody())
    await startLabSession('t', BASE)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).not.toContain('?')
    expect(JSON.stringify(init)).not.toMatch(/model|role|region|duration/i)
  })

  it('makes no request at all when the lab API is not set', async () => {
    const fetchMock = stubFetch(200, okBody())
    expect(await startLabSession('t', null)).toEqual({ ok: false, error: { code: 'internal_error' } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads the address from the build setting by default', async () => {
    vi.stubEnv('VITE_LAB_API_URL', `${BASE}/`)
    const fetchMock = stubFetch(200, okBody())
    await startLabSession('t')
    expect(fetchMock.mock.calls[0]![0]).toBe(`${BASE}/lab/session`)
  })
})

describe('startLabSession success', () => {
  it('returns the link, the end time and the model set', async () => {
    stubFetch(200, okBody({ reused: true, modelSet: 'nova-haiku' }))
    const result = await startLabSession('t', BASE)
    expect(result).toEqual({
      ok: true,
      session: {
        url: SECRET_URL,
        expiresAt: '2026-11-03T13:00:00Z',
        remainingSeconds: 3599,
        linkValidSeconds: 900,
        sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c',
        reused: true,
        modelSet: 'nova-haiku',
        region: 'ap-southeast-2',
      },
    })
  })

  it('treats an unknown model set as the safe one, and a missing link time as 15 minutes', async () => {
    stubFetch(200, okBody({ modelSet: 'something-new', linkValidSeconds: undefined }))
    const result = await startLabSession('t', BASE)
    expect(result.ok && result.session.modelSet).toBe('nova')
    expect(result.ok && result.session.linkValidSeconds).toBe(900)
  })

  it.each([
    ['a link to another host', okBody({ url: 'https://evil.example/federation?x=1' })],
    ['a plain http link', okBody({ url: 'http://signin.aws.amazon.com/federation' })],
    ['a link that is not an address', okBody({ url: 'not a url' })],
    ['no link', okBody({ url: undefined })],
    ['a bad end time', okBody({ expiresAt: 'tomorrow-ish' })],
    ['no remaining time', okBody({ remainingSeconds: undefined })],
    ['a negative remaining time', okBody({ remainingSeconds: -5 })],
    ['no session id', okBody({ sessionId: undefined })],
    ['a body that is not an object', 'ok'],
  ])('refuses a reply with %s and never opens it', async (_label, body) => {
    stubFetch(200, body)
    expect(await startLabSession('t', BASE)).toEqual({ ok: false, error: { code: 'lab_unavailable' } })
  })

  it('refuses a 200 reply that is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => Promise.reject(new Error('x')) })))
    expect(await startLabSession('t', BASE)).toEqual({ ok: false, error: { code: 'lab_unavailable' } })
  })
})

describe('error mapping', () => {
  it.each([
    [400, 'bad_request'],
    [401, 'unauthorized'],
    [403, 'email_not_verified'],
    [403, 'not_enrolled'],
    [409, 'duplicate_request'],
    [409, 'session_ending'],
    [429, 'daily_limit'],
    [429, 'capacity'],
    [429, 'too_many_links'],
    [500, 'internal_error'],
    [502, 'lab_unavailable'],
    [503, 'labs_disabled'],
  ])('uses the API code for %i %s', async (status, code) => {
    stubFetch(status, { error: code, message: 'text' })
    expect(await startLabSession('t', BASE)).toEqual({ ok: false, error: { code } })
  })

  it('keeps the retry and session-end details', () => {
    expect(
      mapError(429, { error: 'daily_limit', retryAfterSeconds: 3600, message: 'x' }),
    ).toEqual({ code: 'daily_limit', retryAfterSeconds: 3600 })
    expect(
      mapError(409, { error: 'session_ending', expiresAt: '2026-11-03T13:00:00Z', remainingSeconds: 120 }),
    ).toEqual({ code: 'session_ending', expiresAt: '2026-11-03T13:00:00Z', remainingSeconds: 120 })
    expect(mapError(429, { error: 'too_many_links', retryAfterSeconds: -1 })).toEqual({ code: 'too_many_links' })
  })

  it.each([
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [429, 'throttled'],
    [500, 'lab_unavailable'],
    [502, 'lab_unavailable'],
    [504, 'lab_unavailable'],
    [400, 'internal_error'],
    [404, 'internal_error'],
  ])('maps a gateway answer with no code by status %i to %s', (status, code) => {
    expect(mapError(status, { message: 'Too Many Requests' }).code).toBe(code)
    expect(mapError(status, null).code).toBe(code)
  })

  it('ignores a code it does not know and falls back to the status', () => {
    expect(mapError(503, { error: 'brand_new_code' }).code).toBe('lab_unavailable')
  })

  it('does not let a server claim the browser-only network code', () => {
    expect(mapError(200, { error: 'network' }).code).toBe('internal_error')
  })

  it('maps an unreadable error body by its status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429, json: async () => Promise.reject(new Error('x')) })))
    expect(await startLabSession('t', BASE)).toEqual({ ok: false, error: { code: 'throttled' } })
  })
})

describe('network failure', () => {
  it('maps a thrown fetch (offline, CORS) to network', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    expect(await startLabSession('t', BASE)).toEqual({ ok: false, error: { code: 'network' } })
  })

  it('gives up after the time limit and reports network', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          }),
      ),
    )
    const pending = startLabSession('t', BASE)
    await vi.advanceTimersByTimeAsync(26_000)
    expect(await pending).toEqual({ ok: false, error: { code: 'network' } })
  })
})

describe("the learner's code", () => {
  const CODE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

  it('is read from a start reply when it is 32 lower-case hex characters, and ignored otherwise', async () => {
    stubFetch(200, okBody({ learnerCode: CODE }))
    const ok = await startLabSession('t', BASE)
    expect(ok.ok && ok.session.learnerCode).toBe(CODE)
    for (const bad of ['short', CODE.toUpperCase(), `${CODE}0`, 42, null, '../../etc/passwd']) {
      stubFetch(200, okBody({ learnerCode: bad }))
      const result = await startLabSession('t', BASE)
      expect(result.ok && 'learnerCode' in result.session, String(bad)).toBe(false)
    }
  })

  it('builds the function name prefix the lab policy expects', () => {
    expect(LEARNER_CODE_PATTERN.test(CODE)).toBe(true)
    expect(functionNamePrefix(CODE)).toBe(`bedrock-demo-${CODE}-`)
    // Lambda function names are at most 64 characters: the prefix leaves room for a short name after it.
    expect(64 - functionNamePrefix(CODE).length).toBeGreaterThanOrEqual(16)
  })

  it('is remembered with the saved session, and a bad stored value is dropped', () => {
    storeSession('asha@example.com', { sessionId: 'lab-abc-1234', expiresAt: '2026-11-03T13:00:00Z', learnerCode: CODE })
    expect(readStoredSession('asha@example.com')).toEqual({
      sessionId: 'lab-abc-1234',
      expiresAt: '2026-11-03T13:00:00Z',
      learnerCode: CODE,
    })
    window.localStorage.setItem(
      storageKeys.labSession('asha@example.com'),
      JSON.stringify({ sessionId: 'lab-abc-1234', expiresAt: '2026-11-03T13:00:00Z', learnerCode: '<script>' }),
    )
    expect(readStoredSession('asha@example.com')).toEqual({ sessionId: 'lab-abc-1234', expiresAt: '2026-11-03T13:00:00Z' })
  })
})

describe('what is remembered', () => {
  const email = 'Asha@Example.com'

  it('keeps only the session id and its end time, per learner', () => {
    storeSession(email, { sessionId: 'lab-abc-1234', expiresAt: '2026-11-03T13:00:00Z' })
    expect(readStoredSession('asha@example.com')).toEqual({ sessionId: 'lab-abc-1234', expiresAt: '2026-11-03T13:00:00Z' })
    expect(readStoredSession('other@example.com')).toBeNull()
    const raw = Object.keys(window.localStorage).map((k) => window.localStorage.getItem(k)).join('|')
    expect(JSON.parse(window.localStorage.getItem(window.localStorage.key(0)!)!)).toEqual({
      sessionId: 'lab-abc-1234',
      expiresAt: '2026-11-03T13:00:00Z',
    })
    expect(raw).not.toMatch(/signin|token|url|credential/i)
  })

  it('never writes the link or the sign-in token to either storage after a full start', async () => {
    saveIdToken('id.token.value', Math.floor(Date.now() / 1000) + 3600, email)
    stubFetch(200, okBody())
    const result = await startLabSession(readIdToken()!.token, BASE)
    if (!result.ok) throw new Error('expected success')
    storeSession(email, result.session)
    const dump = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage })
    expect(dump).not.toContain('SECRET-SIGNIN-TOKEN')
    expect(dump).not.toContain('signin.aws.amazon.com')
    expect(dump).not.toContain(result.session.url)
  })

  it('ignores a damaged or hand-edited value', () => {
    const key = (storeSession(email, { sessionId: 'lab-abc-1234', expiresAt: '2026-11-03T13:00:00Z' }), window.localStorage.key(0)!)
    for (const bad of ['not json', '{"sessionId":"has space","expiresAt":"2026-11-03T13:00:00Z"}', '{"sessionId":"lab-1","expiresAt":"nope"}', '[]', 'null']) {
      window.localStorage.setItem(key, bad)
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      expect(readStoredSession(email)).toBeNull()
    }
  })

  it('clears the saved session', () => {
    storeSession(email, { sessionId: 'lab-abc-1234', expiresAt: '2026-11-03T13:00:00Z' })
    clearStoredSession(email)
    expect(readStoredSession(email)).toBeNull()
  })
})

describe('the saved ID token', () => {
  const future = () => Math.floor(Date.now() / 1000) + 3600

  it('is read back with a lower-case email', () => {
    expect(saveIdToken('a.b.c', future(), ' Asha@Example.com ')).toBe(true)
    expect(readIdToken()).toMatchObject({ token: 'a.b.c', email: 'asha@example.com' })
  })

  it('is ignored once expired, malformed, or cleared', () => {
    saveIdToken('a.b.c', Math.floor(Date.now() / 1000) - 1, 'a@b.co')
    expect(readIdToken()).toBeNull()
    window.sessionStorage.setItem('awb:oauth:idToken', '{"token":1}')
    expect(readIdToken()).toBeNull()
    window.sessionStorage.setItem('awb:oauth:idToken', 'nope')
    expect(readIdToken()).toBeNull()
    saveIdToken('a.b.c', future(), 'a@b.co')
    clearIdToken()
    expect(readIdToken()).toBeNull()
  })

  it('lives in sessionStorage only', () => {
    saveIdToken('a.b.c', future(), 'a@b.co')
    expect(window.localStorage.length).toBe(0)
  })

  it('reports a blocked storage instead of throwing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(saveIdToken('a.b.c', future(), 'a@b.co')).toBe(false)
  })
})
