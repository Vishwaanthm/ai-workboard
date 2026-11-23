// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ROLE_SESSION_NAME_PATTERN,
  checkClaims,
  isValidIdempotencyKey,
  learnerHash,
  learnerKeyFromHash,
  learnerPrefixFromKey,
  newSessionId,
  readClaims,
  roleSessionName,
  sessionTags,
} from '../src/identity.mjs'
import { OTHER_SUB, SUB, USER_POOL_ID, createRandom, makeClaims, makeEvent } from './helpers.mjs'

describe('learner hash', () => {
  it('is hex(SHA-256) of the documented string', () => {
    const expected = createHash('sha256').update(`ai-workboard:labs:v1:${USER_POOL_ID}:${SUB}`).digest('hex')
    expect(learnerHash(USER_POOL_ID, SUB)).toBe(expected)
    expect(learnerHash(USER_POOL_ID, SUB)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('changes with the sub and with the user pool', () => {
    expect(learnerHash(USER_POOL_ID, SUB)).not.toBe(learnerHash(USER_POOL_ID, OTHER_SUB))
    expect(learnerHash(USER_POOL_ID, SUB)).not.toBe(learnerHash('ap-southeast-2_Other', SUB))
  })

  it('derives a 32 char key and an 8 char log prefix', () => {
    const key = learnerKeyFromHash(learnerHash(USER_POOL_ID, SUB))
    expect(key).toHaveLength(32)
    expect(learnerPrefixFromKey(key)).toBe(key.slice(0, 8))
  })
})

describe('role session name', () => {
  const key = learnerKeyFromHash(learnerHash(USER_POOL_ID, SUB))

  it('is lab- + 16 hex + - + 8 hex, 29 chars, valid for IAM', () => {
    const name = roleSessionName(key, '9f8e7d6c')
    expect(name).toBe(`lab-${key.slice(0, 16)}-9f8e7d6c`)
    expect(name).toHaveLength(29)
    expect(name.startsWith('lab-')).toBe(true)
    expect(ROLE_SESSION_NAME_PATTERN.test(name)).toBe(true)
  })

  it('refuses malformed keys and ids', () => {
    expect(() => roleSessionName('short', '9f8e7d6c')).toThrow()
    expect(() => roleSessionName(key, 'nothex!!')).toThrow()
    expect(() => roleSessionName(key, '9f8e7d6')).toThrow()
  })

  it('makes a session id from 4 random bytes', () => {
    const random = createRandom()
    expect(newSessionId(random)).toBe('00000001')
    expect(newSessionId(random)).toBe('00000002')
    expect(() => newSessionId(() => Buffer.alloc(2))).toThrow()
  })
})

describe('session tags', () => {
  it('has exactly the lab and learner tags and nothing personal', () => {
    const key = learnerKeyFromHash(learnerHash(USER_POOL_ID, SUB))
    expect(sessionTags(key)).toEqual([
      { Key: 'lab', Value: 'bedrock-lab' },
      { Key: 'learner', Value: key },
    ])
    expect(JSON.stringify(sessionTags(key))).not.toContain(SUB)
  })

  it('refuses a malformed learner key', () => {
    expect(() => sessionTags('nope')).toThrow()
  })
})

describe('claims check', () => {
  const opts = { requireEmailVerified: true }

  it('accepts an id token with a verified email', () => {
    expect(checkClaims(makeClaims(), opts)).toEqual({ ok: true, sub: SUB })
  })

  it('rejects missing claims, access tokens and bad subs with 401', () => {
    for (const claims of [null, undefined, makeClaims({ token_use: 'access' }), makeClaims({ token_use: undefined })]) {
      expect(checkClaims(claims, opts)).toMatchObject({ ok: false, status: 401, code: 'unauthorized' })
    }
    for (const sub of [undefined, '', 'not-a-uuid', 'ZZZZ3c4d-1111-4222-8333-444455556666', 12345]) {
      expect(checkClaims(makeClaims({ sub }), opts)).toMatchObject({ ok: false, status: 401 })
    }
  })

  it('requires a verified email by default (403) and can be switched off', () => {
    for (const email_verified of ['false', undefined, '', 'TRUE', 1]) {
      expect(checkClaims(makeClaims({ email_verified }), opts)).toMatchObject({
        ok: false,
        status: 403,
        code: 'email_not_verified',
      })
    }
    expect(checkClaims(makeClaims({ email_verified: true }), opts).ok).toBe(true)
    expect(checkClaims(makeClaims({ email_verified: 'false' }), { requireEmailVerified: false }).ok).toBe(true)
  })

  it('accepts a Google-shaped token that has identities and no email_verified', () => {
    const google = makeClaims({
      email_verified: undefined,
      identities: '[{"userId":"1234","providerName":"Google","providerType":"Google","issuer":null,"primary":"true"}]',
      'cognito:username': 'Google_1234',
    })
    expect(checkClaims(google, opts)).toEqual({ ok: true, sub: SUB })
    expect(checkClaims({ ...google, email_verified: 'false' }, opts).ok).toBe(true)
    // A pool user cannot fake the claim: without identities the email check still applies.
    expect(checkClaims({ ...google, identities: undefined }, opts)).toMatchObject({ status: 403, code: 'email_not_verified' })
    expect(checkClaims({ ...google, identities: '[]' }, opts)).toMatchObject({ code: 'email_not_verified' })
  })

  it('requires the enrolment group when one is set (403 not_enrolled)', () => {
    const withGroup = { requireEmailVerified: true, requiredGroup: 'lab-learners' }
    expect(checkClaims(makeClaims(), withGroup).ok).toBe(true)
    for (const groups of ['[lab-learners other]', '[other lab-learners]', ['x', 'lab-learners'], '["lab-learners"]', 'lab-learners']) {
      expect(checkClaims(makeClaims({ 'cognito:groups': groups }), withGroup).ok, JSON.stringify(groups)).toBe(true)
    }
    for (const groups of [undefined, '', '[]', '[other]', '[lab-learners-extra]', '[xlab-learners]', 42, [], ['other']]) {
      expect(checkClaims(makeClaims({ 'cognito:groups': groups }), withGroup), JSON.stringify(groups)).toMatchObject({
        ok: false,
        status: 403,
        code: 'not_enrolled',
      })
    }
    // Federated users need the group too.
    const google = makeClaims({ email_verified: undefined, identities: '[{"providerName":"Google"}]', 'cognito:groups': undefined })
    expect(checkClaims(google, withGroup)).toMatchObject({ code: 'not_enrolled' })
    // An empty group switches the check off.
    expect(checkClaims(makeClaims({ 'cognito:groups': undefined }), { requireEmailVerified: true, requiredGroup: '' }).ok).toBe(true)
  })

  it('reads claims only from the authorizer context', () => {
    expect(readClaims(makeEvent())?.sub).toBe(SUB)
    expect(readClaims({ body: JSON.stringify({ sub: SUB }) })).toBeNull()
    expect(readClaims(makeEvent({ claims: null }))).toBeNull()
    expect(readClaims(undefined)).toBeNull()
  })
})

describe('idempotency key', () => {
  it('accepts UUID v4 only', () => {
    expect(isValidIdempotencyKey('3b241101-e2bb-4255-8caf-4136c566a962')).toBe(true)
    expect(isValidIdempotencyKey('3b241101-e2bb-1255-8caf-4136c566a962')).toBe(false)
    expect(isValidIdempotencyKey('not-a-uuid')).toBe(false)
    expect(isValidIdempotencyKey(undefined)).toBe(false)
    expect(isValidIdempotencyKey('')).toBe(false)
  })
})
