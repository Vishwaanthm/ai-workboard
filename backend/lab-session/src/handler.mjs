// POST /lab/session. createHandler takes every outside dependency as an argument, so tests run with fakes
// and never touch AWS:
//   sts     { assumeRole(input) }       SDK AssumeRole call
//   ddb     low-level DynamoDB client   see store.mjs
//   fetch   global fetch shape          federation endpoint
//   now     () => epoch milliseconds
//   random  (n) => n random bytes
//   config  validated config object, or a function returning one (read lazily so a bad environment
//           fails closed with a generic 500 instead of crashing the cold start)
//   log     (line: string) => void      receives one JSON line per request
//
// Every failure fails closed: a generic body, no link. Nothing secret is ever logged or stored.

import { LINK_VALID_SECONDS, MAX_BODY_BYTES } from './config.mjs'
import { assumeLabRole, buildAssumeRoleInput } from './sts.mjs'
import { buildLoginUrl, getSigninToken } from './federation.mjs'
import { LabError, errorResponse, jsonResponse } from './http.mjs'
import {
  checkClaims,
  isValidIdempotencyKey,
  learnerHash,
  learnerKeyFromHash,
  learnerPrefixFromKey,
  newSessionId,
  readClaims,
  roleSessionName,
} from './identity.mjs'
import { createLogger } from './logger.mjs'
import { decideSession, isLive, secondsToNextUtcMidnight, toIso } from './sessionRules.mjs'
import { createStore } from './store.mjs'

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) return headers[key]
  }
  return undefined
}

function bodyBytes(event) {
  if (typeof event?.body !== 'string') return 0
  return event.isBase64Encoded ? Buffer.from(event.body, 'base64').length : Buffer.byteLength(event.body, 'utf8')
}

export function createHandler(deps) {
  const { sts, ddb, fetch, random } = deps
  const clock = deps.now ?? Date.now
  const logLine = createLogger(deps.log ?? (() => {}))
  const getConfig = typeof deps.config === 'function' ? deps.config : () => deps.config
  const nowSeconds = () => Math.floor(clock() / 1000)

  // Mints the credentials and the one-time console URL. Throws LabError('lab_unavailable') on any failure.
  async function issue(ctx, config, input) {
    const { credentials, tokenUtilization } = await assumeLabRole(sts, input)
    ctx.tokenUtilization = tokenUtilization
    const signinToken = await getSigninToken({
      fetch,
      credentials,
      method: config.federationMethod,
      timeoutMs: config.federationTimeoutMs,
    })
    return buildLoginUrl({
      signinToken,
      issuer: config.siteUrl,
      destination: config.consoleDestination,
    })
  }

  function success(ctx, config, { url, expiresAt, name, reused, learnerKey }) {
    ctx.decision = 'issued'
    return jsonResponse(200, {
      url,
      // The learner's own code: it is their session tag, and the lab policy only lets them create and use Lambda
      // functions named bedrock-demo-<this code>-<anything>, so the panel shows it and the lab steps use it.
      learnerCode: learnerKey,
      expiresAt: toIso(expiresAt),
      remainingSeconds: Math.max(0, expiresAt - nowSeconds()),
      linkValidSeconds: LINK_VALID_SECONDS,
      sessionId: name,
      reused,
      modelSet: config.modelSet,
      region: 'ap-southeast-2',
    })
  }

  async function remintPath(ctx, { config, store, learnerKey, nowSec, active, decision }) {
    ctx.mode = 'remint'
    ctx.sessionId = active.sessionId
    const bump = await store.remint({
      learnerKey,
      sessionId: active.sessionId,
      now: nowSec,
      maxMints: config.maxMintsPerSession,
      minGapSeconds: config.minSecondsBetweenMints,
    })
    if (!bump.ok) {
      const gap = config.minSecondsBetweenMints
      const capHit = active.mintCount >= config.maxMintsPerSession
      const wait = active.lastMintAt + gap - nowSec
      const retryAfterSeconds = capHit
        ? Math.max(1, decision.remainingSeconds)
        : wait > 0
          ? wait
          : Math.max(1, gap)
      throw new LabError('too_many_links', { retryAfterSeconds })
    }
    const input = buildAssumeRoleInput({
      config,
      learnerKey,
      sessionId: active.sessionId,
      durationSeconds: decision.durationSeconds,
      expiresAt: active.expiresAt,
    })
    let url
    try {
      url = await issue(ctx, config, input)
    } catch {
      // No link was delivered, so give the mint back. Otherwise a flaky STS or federation call would
      // trigger the minimum gap on the immediate retry and, after enough failures, lock the learner out.
      const undone = await store.undoRemint({
        learnerKey,
        sessionId: active.sessionId,
        now: nowSec,
        previousLastMintAt: active.lastMintAt,
      })
      if (!undone) ctx.rollbackFailed = true
      throw new LabError('lab_unavailable')
    }
    return success(ctx, config, {
      url,
      expiresAt: active.expiresAt,
      name: roleSessionName(learnerKey, active.sessionId),
      reused: true,
      learnerKey,
    })
  }

  async function newPath(ctx, { config, store, learnerKey, nowSec, decision }) {
    ctx.mode = 'new'
    const sessionId = newSessionId(random)
    ctx.sessionId = sessionId
    const reservation = await store.beginNewSession({
      learnerKey,
      sessionId,
      now: nowSec,
      expiresAt: decision.expiresAt,
      perLearnerCap: config.maxNewSessionsPerDay,
      globalCap: config.globalMaxSessionsPerDay,
    })
    if (!reservation.ok) {
      const retryAfterSeconds = secondsToNextUtcMidnight(nowSec)
      if (reservation.reason === 'daily_limit') throw new LabError('daily_limit', { retryAfterSeconds })
      if (reservation.reason === 'capacity') throw new LabError('capacity', { retryAfterSeconds })
      // Someone else created the live session between our read and our write: take the re-mint path.
      const active = await store.getActive({ learnerKey })
      const again = decideSession({ active, now: nowSec })
      if (again.path === 'remint') return remintPath(ctx, { config, store, learnerKey, nowSec, active, decision: again })
      if (again.path === 'session_ending') {
        throw new LabError('session_ending', {
          expiresAt: toIso(again.expiresAt),
          remainingSeconds: again.remainingSeconds,
        })
      }
      throw new LabError('lab_unavailable')
    }

    const name = roleSessionName(learnerKey, sessionId)
    try {
      const input = buildAssumeRoleInput({
        config,
        learnerKey,
        sessionId,
        durationSeconds: decision.durationSeconds,
        expiresAt: decision.expiresAt,
      })
      const url = await issue(ctx, config, input)
      await store.putUsageLog({
        learnerKey,
        sessionId,
        roleSessionName: name,
        startedAt: decision.startedAt,
        expiresAt: decision.expiresAt,
        durationSeconds: decision.durationSeconds,
        modelSet: config.modelSet,
        policyVersion: config.policyVersion,
      })
      return success(ctx, config, { url, expiresAt: decision.expiresAt, name, reused: false, learnerKey })
    } catch {
      // No link leaves this function on a failure. Undo the reservation; the REQ marker stays.
      // If even the retried rollback fails, the counters stay charged: flag it in the log so an alarm can fire.
      const undone = await store.rollbackNew({
        learnerKey,
        sessionId,
        now: nowSec,
        perLearnerCounted: config.maxNewSessionsPerDay > 0,
      })
      if (!undone) ctx.rollbackFailed = true
      throw new LabError('lab_unavailable')
    }
  }

  // DELETE /lab/session: the learner ends their own live lab. Same sign-in and group checks as starting one; no
  // idempotency key is needed because ending twice is harmless. Credentials already issued cannot be recalled:
  // they stop at their own expiry (at most one hour). What ends here is the lab slot, so a new one can start.
  async function endPath(event, ctx, config) {
    const verdict = checkClaims(readClaims(event), {
      requireEmailVerified: config.requireEmailVerified,
      requiredGroup: config.requiredGroup,
    })
    if (!verdict.ok) throw new LabError(verdict.code)
    const learnerKey = learnerKeyFromHash(learnerHash(config.userPoolId, verdict.sub))
    ctx.learnerPrefix = learnerPrefixFromKey(learnerKey)
    ctx.mode = 'end'
    const store = createStore({ ddb, tableName: config.tableName, ...(deps.sleep ? { sleep: deps.sleep } : {}) })
    const { ended } = await store.endActive({ learnerKey })
    ctx.decision = 'ended'
    return jsonResponse(200, { ended })
  }

  // Tells a signed-in learner whether they have a live lab, so a page that does not remember one (another browser,
  // cleared storage) can still offer End lab. Read only: no link, no STS call, nothing is written.
  async function statusPath(event, ctx, config) {
    const verdict = checkClaims(readClaims(event), {
      requireEmailVerified: config.requireEmailVerified,
      requiredGroup: config.requiredGroup,
    })
    if (!verdict.ok) throw new LabError(verdict.code)
    const learnerKey = learnerKeyFromHash(learnerHash(config.userPoolId, verdict.sub))
    ctx.learnerPrefix = learnerPrefixFromKey(learnerKey)
    ctx.mode = 'status'
    const store = createStore({ ddb, tableName: config.tableName, ...(deps.sleep ? { sleep: deps.sleep } : {}) })
    const active = await store.getActive({ learnerKey })
    const now = nowSeconds()
    ctx.decision = 'status'
    if (!isLive(active, now)) return jsonResponse(200, { active: false })
    return jsonResponse(200, {
      active: true,
      learnerCode: learnerKey,
      // The same public id a start gives: the role session name that shows in the audit trail.
      sessionId: roleSessionName(learnerKey, active.sessionId),
      expiresAt: toIso(active.expiresAt),
      remainingSeconds: Math.max(0, active.expiresAt - now),
    })
  }

  async function run(event, ctx) {
    const config = getConfig()

    // 1. Kill switch, before any AWS call.
    if (!config.labsEnabled) throw new LabError('labs_disabled')

    // 2. Request shape. The body is ignored; no client value is ever used.
    const method = event?.requestContext?.http?.method
    if (method !== undefined && method !== 'POST' && method !== 'DELETE' && method !== 'GET') {
      throw new LabError('bad_request')
    }
    if (method === 'DELETE') return endPath(event, ctx, config)
    if (method === 'GET') return statusPath(event, ctx, config)
    const key = headerValue(event?.headers, 'idempotency-key')
    if (!isValidIdempotencyKey(key)) throw new LabError('bad_request')
    if (bodyBytes(event) > MAX_BODY_BYTES) throw new LabError('bad_request')

    // 3. Claims. The learner is the Cognito sub from the verified token, nothing else.
    const verdict = checkClaims(readClaims(event), {
      requireEmailVerified: config.requireEmailVerified,
      requiredGroup: config.requiredGroup,
    })
    if (!verdict.ok) throw new LabError(verdict.code)
    const learnerKey = learnerKeyFromHash(learnerHash(config.userPoolId, verdict.sub))
    ctx.learnerPrefix = learnerPrefixFromKey(learnerKey)

    const store = createStore({ ddb, tableName: config.tableName, ...(deps.sleep ? { sleep: deps.sleep } : {}) })

    // 4. Idempotency. A replay never gets a link.
    const nowSec = nowSeconds()
    if (!(await store.putRequest({ learnerKey, key, now: nowSec }))) throw new LabError('duplicate_request')

    // 5 and 6. Read the live session and decide the path.
    const active = await store.getActive({ learnerKey })
    const decision = decideSession({ active, now: nowSec })
    if (decision.path === 'session_ending') {
      throw new LabError('session_ending', {
        expiresAt: toIso(decision.expiresAt),
        remainingSeconds: decision.remainingSeconds,
      })
    }
    // 7. Mint.
    if (decision.path === 'remint') return remintPath(ctx, { config, store, learnerKey, nowSec, active, decision })
    return newPath(ctx, { config, store, learnerKey, nowSec, decision })
  }

  return async function handler(event) {
    const requestId = event?.requestContext?.requestId
    const ctx = { requestId, decision: 'internal_error' }
    let response
    try {
      response = await run(event, ctx)
    } catch (err) {
      if (err instanceof LabError) {
        ctx.decision = err.code
        response = errorResponse(err.code, err.extra)
      } else {
        ctx.decision = 'internal_error'
        ctx.errorName = typeof err?.name === 'string' ? err.name : undefined
        response = errorResponse('internal_error')
      }
    }
    logLine({ ...ctx, status: response.statusCode })
    return response
  }
}
