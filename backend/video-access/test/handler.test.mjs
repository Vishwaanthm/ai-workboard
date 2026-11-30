import { createVerify, generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const HANDLER_FILE = resolve(process.cwd(), 'backend/video-access/index.cjs')
const require = createRequire(HANDLER_FILE)
const { makeHandler } = require(HANDLER_FILE)

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const NOW = Date.UTC(2026, 10, 25, 9, 0, 0)
const ENV = { SITE_HOST: 'www.fdeinaws.com', KEY_PAIR_ID: 'K2TESTKEYID', REQUIRED_GROUP: 'lab-learners', TTL_SECONDS: '7200' }
const run = (event, env = ENV) => makeHandler({ env, now: () => NOW, key: async () => privateKey })(event)
const eventWith = (claims) => ({ requestContext: { authorizer: { jwt: { claims } } } })
const learner = (extra = {}) => ({ token_use: 'id', sub: '11111111-2222-4333-8444-555555555555', ...extra })
const fromCf = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/'), 'base64')
const cookieValue = (cookies, name) => cookies.find((c) => c.startsWith(`${name}=`)).split(';')[0].slice(name.length + 1)

describe('video access pass', () => {
  it('refuses a request with no sign-in claims, or with an access token instead of an ID token', async () => {
    for (const event of [{}, eventWith(undefined), eventWith({ token_use: 'access', sub: 'x' }), eventWith({ token_use: 'id' })]) {
      const res = await run(event)
      expect(res.statusCode).toBe(401)
      expect(res.cookies).toBeUndefined()
    }
  })

  it('gives an enrolled learner a signed pass, in the group formats API Gateway uses', async () => {
    for (const groups of [['lab-learners'], '[lab-learners other]', 'lab-learners', '[other lab-learners]']) {
      const res = await run(eventWith(learner({ 'cognito:groups': groups })))
      expect(res.statusCode, String(groups)).toBe(200)
      expect(JSON.parse(res.body)).toEqual({ ok: true, expiresIn: 7200 })
      expect(res.cookies).toHaveLength(3)
    }
  })

  it('refuses a signed-in learner who is not enrolled, and sets no cookie', async () => {
    for (const groups of [undefined, [], '[other]', '[lab-learners-extra]']) {
      const res = await run(eventWith(learner(groups === undefined ? {} : { 'cognito:groups': groups })))
      // 200, not 403: CloudFront rewrites 403 and 404 to index.html for the single-page site.
      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.body)).toEqual({ ok: false, code: 'not_enrolled' })
      expect(res.cookies).toBeUndefined()
    }
  })

  it('lets any signed-in learner in when no group is required', async () => {
    const res = await run(eventWith(learner()), { ...ENV, REQUIRED_GROUP: '' })
    expect(JSON.parse(res.body).ok).toBe(true)
  })

  it('signs a policy for /videos/* that expires after the lifetime, and the signature verifies', async () => {
    const res = await run(eventWith(learner({ 'cognito:groups': ['lab-learners'] })))
    const policyText = fromCf(cookieValue(res.cookies, 'CloudFront-Policy')).toString('utf8')
    const policy = JSON.parse(policyText)
    expect(policy.Statement).toHaveLength(1)
    expect(policy.Statement[0].Resource).toBe('https://www.fdeinaws.com/videos/*')
    expect(policy.Statement[0].Condition.DateLessThan['AWS:EpochTime']).toBe(Math.floor(NOW / 1000) + 7200)
    const ok = createVerify('RSA-SHA1').update(policyText).verify(publicKey, fromCf(cookieValue(res.cookies, 'CloudFront-Signature')))
    expect(ok).toBe(true)
    expect(cookieValue(res.cookies, 'CloudFront-Key-Pair-Id')).toBe('K2TESTKEYID')
  })

  it('writes the cookie values in CloudFront-safe base64 and locks the cookies to /videos, HTTPS and HTTP only', async () => {
    const res = await run(eventWith(learner({ 'cognito:groups': ['lab-learners'] })))
    for (const cookie of res.cookies) {
      const value = cookie.split(';')[0].split('=').slice(1).join('=')
      expect(value, cookie).not.toMatch(/[+/ ]/)
      expect(cookie).toContain('; Path=/videos')
      expect(cookie).toContain('; Secure')
      expect(cookie).toContain('; HttpOnly')
      expect(cookie).toContain('; SameSite=Lax')
      expect(cookie).toContain('; Max-Age=7200')
      expect(cookie).not.toMatch(/Domain=/i)
    }
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('uses a one hour pass when no lifetime is set', async () => {
    const env = { ...ENV }
    delete env.TTL_SECONDS
    const res = await run(eventWith(learner({ 'cognito:groups': ['lab-learners'] })), env)
    expect(JSON.parse(res.body).expiresIn).toBe(3600)
  })
})

describe('clearing the pass (Log out)', () => {
  // The signing key must never be touched: clearing needs no sign-in and signs nothing.
  const clearRun = (event) =>
    makeHandler({ env: ENV, now: () => NOW, key: async () => { throw new Error('the key must not be read') } })(event)

  it('expires all three pass cookies without any sign-in claims', async () => {
    const res = await clearRun({ rawPath: '/video-access/clear' })
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual({ ok: true })
    expect(res.cookies.map((c) => c.split('=')[0]).sort()).toEqual(['CloudFront-Key-Pair-Id', 'CloudFront-Policy', 'CloudFront-Signature'])
    for (const cookie of res.cookies) {
      expect(cookie.split(';')[0].endsWith('=')).toBe(true) // empty value
      expect(cookie).toContain('; Path=/videos')
      expect(cookie).toContain('; Max-Age=0')
      expect(cookie).toContain('; Secure')
      expect(cookie).toContain('; HttpOnly')
      expect(cookie).not.toMatch(/Domain=/i)
    }
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('also works for a signed-in learner, and is not triggered by the pass path itself', async () => {
    const withClaims = { rawPath: '/video-access/clear', ...eventWith(learner({ 'cognito:groups': ['lab-learners'] })) }
    expect((await clearRun(withClaims)).cookies.every((c) => c.includes('Max-Age=0'))).toBe(true)
    const pass = await run({ rawPath: '/video-access', ...eventWith(learner({ 'cognito:groups': ['lab-learners'] })) })
    expect(pass.cookies.every((c) => c.includes('Max-Age=7200'))).toBe(true)
  })
})

describe('infra/video-access.yaml', () => {
  it('runs exactly the code in backend/video-access/index.cjs', () => {
    const template = readFileSync(resolve(process.cwd(), 'infra/video-access.yaml'), 'utf8').replace(/\r\n/g, '\n')
    const lines = template.split('\n')
    const start = lines.findIndex((l) => /^\s+ZipFile: \|\s*$/.test(l))
    expect(start, 'ZipFile block not found').toBeGreaterThan(-1)
    const indent = lines[start + 1].match(/^ */)[0].length
    const inline = []
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i]
      if (line.trim() !== '' && line.match(/^ */)[0].length < indent) break
      inline.push(line.slice(indent))
    }
    const source = readFileSync(HANDLER_FILE, 'utf8').replace(/\r\n/g, '\n')
    expect(inline.join('\n').trimEnd()).toBe(source.trimEnd())
  })

  it('stays inside the 4096 characters CloudFormation allows for inline code', () => {
    expect(readFileSync(HANDLER_FILE, 'utf8').length).toBeLessThan(4096)
  })
})
