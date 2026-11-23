// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildLoginUrl, getSigninToken } from '../src/federation.mjs'
import { LabError } from '../src/http.mjs'
import { FAKE, SITE_URL, createFakeFetch } from './helpers.mjs'

const credentials = {
  accessKeyId: FAKE.accessKeyId,
  secretAccessKey: FAKE.secretAccessKey,
  sessionToken: FAKE.sessionToken,
}

function sessionFrom(query) {
  const params = new URLSearchParams(query)
  expect(params.get('Action')).toBe('getSigninToken')
  return JSON.parse(params.get('Session'))
}

describe('getSigninToken', () => {
  it('POSTs a form body to the fixed sign-in host and returns the token', async () => {
    const fetch = createFakeFetch()
    const token = await getSigninToken({ fetch, credentials, method: 'POST' })
    expect(token).toBe(FAKE.signinToken)
    const [call] = fetch.calls
    expect(call.url).toBe('https://signin.aws.amazon.com/federation')
    expect(call.init.method).toBe('POST')
    expect(call.init.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(call.init.redirect).toBe('error')
    expect(call.init.hasSignal).toBe(true)
    expect(sessionFrom(call.init.body)).toEqual({
      sessionId: FAKE.accessKeyId,
      sessionKey: FAKE.secretAccessKey,
      sessionToken: FAKE.sessionToken,
    })
  })

  it('defaults to POST', async () => {
    const fetch = createFakeFetch()
    await getSigninToken({ fetch, credentials })
    expect(fetch.calls[0].init.method).toBe('POST')
  })

  it('GET fallback puts the query on the same fixed host', async () => {
    const fetch = createFakeFetch()
    await getSigninToken({ fetch, credentials, method: 'GET' })
    const [call] = fetch.calls
    expect(call.init.method).toBe('GET')
    expect(call.init.body).toBeUndefined()
    const url = new URL(call.url)
    expect(url.origin + url.pathname).toBe('https://signin.aws.amazon.com/federation')
    expect(sessionFrom(url.search)).toMatchObject({ sessionId: FAKE.accessKeyId })
  })

  it('never sends SessionDuration', async () => {
    for (const method of ['POST', 'GET']) {
      const fetch = createFakeFetch()
      await getSigninToken({ fetch, credentials, method })
      const sent = fetch.calls[0].url + (fetch.calls[0].init.body ?? '')
      expect(sent).not.toMatch(/SessionDuration/i)
    }
  })

  it('times out and fails closed', async () => {
    const fetch = createFakeFetch()
    fetch.behave(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error(`aborted ${FAKE.secretAccessKey}`)))
        }),
    )
    await expect(getSigninToken({ fetch, credentials, timeoutMs: 20 })).rejects.toMatchObject({ code: 'lab_unavailable' })
  })

  it('fails closed on a non-200, a non-JSON body and a malformed reply', async () => {
    const cases = [
      { ok: false, status: 500, json: async () => ({ SigninToken: FAKE.signinToken }) },
      { ok: true, status: 200, json: async () => { throw new SyntaxError('not json') } },
      { ok: true, status: 200, json: async () => ({}) },
      { ok: true, status: 200, json: async () => ({ SigninToken: 42 }) },
      { ok: true, status: 200, json: async () => ({ SigninToken: '' }) },
      { ok: true, status: 200, json: async () => null },
      undefined,
    ]
    for (const reply of cases) {
      const fetch = createFakeFetch()
      fetch.behave(async () => reply)
      await expect(getSigninToken({ fetch, credentials })).rejects.toBeInstanceOf(LabError)
    }
  })

  it('never lets credentials into the thrown error', async () => {
    for (const method of ['POST', 'GET']) {
      const fetch = createFakeFetch()
      fetch.behave(async (url, init) => {
        throw new Error(`boom ${url} ${init.body ?? ''} ${FAKE.secretAccessKey} ${FAKE.sessionToken}`)
      })
      const err = await getSigninToken({ fetch, credentials, method }).catch((e) => e)
      const dump = `${err.message} ${err.stack} ${JSON.stringify(err)} ${err.cause ?? ''}`
      for (const secret of [FAKE.secretAccessKey, FAKE.sessionToken, FAKE.accessKeyId]) {
        expect(dump).not.toContain(secret)
        expect(dump).not.toContain(encodeURIComponent(secret))
      }
    }
  })
})

describe('buildLoginUrl', () => {
  const destination = 'https://ap-southeast-2.console.aws.amazon.com/bedrock/home?region=ap-southeast-2#/'

  it('builds the login URL on the fixed host with encoded parameters', () => {
    const url = buildLoginUrl({ signinToken: FAKE.signinToken, issuer: SITE_URL, destination })
    expect(url.startsWith('https://signin.aws.amazon.com/federation?Action=login&Issuer=')).toBe(true)
    const parsed = new URL(url)
    expect(parsed.host).toBe('signin.aws.amazon.com')
    expect(parsed.searchParams.get('Action')).toBe('login')
    expect(parsed.searchParams.get('Issuer')).toBe(SITE_URL)
    expect(parsed.searchParams.get('Destination')).toBe(destination)
    expect(parsed.searchParams.get('SigninToken')).toBe(FAKE.signinToken)
  })

  it('encodes odd characters so nothing can inject another parameter', () => {
    const url = buildLoginUrl({ signinToken: 'a&Destination=https://evil.example/#b', issuer: 'https://x.example/?q=1&r=2', destination })
    const parsed = new URL(url)
    expect(parsed.searchParams.getAll('Destination')).toEqual([destination])
    expect(parsed.searchParams.get('SigninToken')).toBe('a&Destination=https://evil.example/#b')
    expect(parsed.searchParams.get('Issuer')).toBe('https://x.example/?q=1&r=2')
  })
})
