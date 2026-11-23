// Learner identity: claims check, pseudonymous hash, role session name and session tags.
// The only identity input is the Cognito `sub`, read from the authorizer claims. Never email, name or
// request body.

import { createHash } from 'node:crypto'
import { LAB_TAG_KEY, LAB_TAG_VALUE, LEARNER_TAG_KEY } from './config.mjs'

const SUB_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SESSION_ID_PATTERN = /^[0-9a-f]{8}$/
const LEARNER_KEY_PATTERN = /^[0-9a-f]{32}$/
// IAM: RoleSessionName must match [\w+=,.@-]{2,64}.
export const ROLE_SESSION_NAME_PATTERN = /^[\w+=,.@-]{2,64}$/

export function readClaims(event) {
  const claims = event?.requestContext?.authorizer?.jwt?.claims
  return claims && typeof claims === 'object' ? claims : null
}

export function isValidIdempotencyKey(value) {
  return typeof value === 'string' && UUID_V4_PATTERN.test(value)
}

// A federated (Google, Microsoft) token carries an `identities` claim that only Cognito sets. Those users
// sign in at the identity provider, and the pool does not map `email_verified` for them, so the claim is
// missing or "false" even though the provider vouched for the account. The email check is for pool users.
function isFederated(claims) {
  const identities = claims.identities
  if (Array.isArray(identities)) return identities.length > 0
  return typeof identities === 'string' && identities.trim() !== '' && identities.trim() !== '[]'
}

// API Gateway HTTP APIs pass array claims as text such as "[lab-learners other]" (or as JSON); accept a
// real array as well.
function groupsOf(claims) {
  const raw = claims['cognito:groups']
  if (Array.isArray(raw)) return raw.filter((g) => typeof g === 'string')
  if (typeof raw !== 'string') return []
  const text = raw.trim()
  if (text.startsWith('[') && text.endsWith(']')) {
    try {
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed.filter((g) => typeof g === 'string')
    } catch {
      // Not JSON: fall through to the plain "[a b]" form.
    }
    return text.slice(1, -1).split(/[\s,]+/).filter(Boolean)
  }
  return text.split(/[\s,]+/).filter(Boolean)
}

// Returns { ok: true, sub } or { ok: false, status, code }.
// `requiredGroup` (empty means no group is required) is the Cognito group an admin adds enrolled learners
// to. Open self sign-up cannot grant it, so it is what keeps strangers out of the shared daily caps.
export function checkClaims(claims, { requireEmailVerified, requiredGroup = '' }) {
  if (!claims || claims.token_use !== 'id') return { ok: false, status: 401, code: 'unauthorized' }
  const sub = claims.sub
  if (typeof sub !== 'string' || !SUB_PATTERN.test(sub)) return { ok: false, status: 401, code: 'unauthorized' }
  if (requireEmailVerified && !isFederated(claims)) {
    // API Gateway passes JWT claims as strings; accept a real boolean too.
    const verified = claims.email_verified
    if (verified !== 'true' && verified !== true) return { ok: false, status: 403, code: 'email_not_verified' }
  }
  if (requiredGroup && !groupsOf(claims).includes(requiredGroup)) {
    return { ok: false, status: 403, code: 'not_enrolled' }
  }
  return { ok: true, sub }
}

// hex(SHA-256("ai-workboard:labs:v1:" + userPoolId + ":" + sub)), 64 hex chars. No secret, so an
// admin can recompute it from the Cognito user list during an audit. Still personal data.
export function learnerHash(userPoolId, sub) {
  return createHash('sha256').update(`ai-workboard:labs:v1:${userPoolId}:${sub}`).digest('hex')
}

export function learnerKeyFromHash(hash) {
  return hash.slice(0, 32)
}

export function learnerPrefixFromKey(learnerKey) {
  return learnerKey.slice(0, 8)
}

export function isLearnerKey(value) {
  return typeof value === 'string' && LEARNER_KEY_PATTERN.test(value)
}

export function isSessionId(value) {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value)
}

// 8 random hex chars. `random(n)` returns n random bytes (injected so tests are deterministic).
export function newSessionId(random) {
  const bytes = random(4)
  if (!bytes || bytes.length !== 4) throw new Error('random(4) must return 4 bytes')
  return Buffer.from(bytes).toString('hex')
}

// "lab-" + first 16 hex of the learner key + "-" + 8 hex session id = 29 chars. Starts with "lab-" as
// the trust policy requires.
export function roleSessionName(learnerKey, sessionId) {
  if (!isLearnerKey(learnerKey)) throw new Error('learnerKey must be 32 hex chars')
  if (!isSessionId(sessionId)) throw new Error('sessionId must be 8 hex chars')
  const name = `lab-${learnerKey.slice(0, 16)}-${sessionId}`
  if (!ROLE_SESSION_NAME_PATTERN.test(name)) throw new Error('invalid role session name')
  return name
}

// Exactly two tags. Never transitive.
export function sessionTags(learnerKey) {
  if (!isLearnerKey(learnerKey)) throw new Error('learnerKey must be 32 hex chars')
  return [
    { Key: LAB_TAG_KEY, Value: LAB_TAG_VALUE },
    { Key: LEARNER_TAG_KEY, Value: learnerKey },
  ]
}
