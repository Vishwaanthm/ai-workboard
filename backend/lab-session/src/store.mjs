// All DynamoDB operations. `ddb` is injected and uses the low-level @aws-sdk/client-dynamodb shapes
// ({ S: "x" }, { N: "1" }): ddb.getItem, putItem, updateItem, deleteItem, transactWriteItems, each
// taking the SDK input object and returning the SDK output.
//
// Items (see backend/lab-session/README.md):
//   L#<learnerKey> / ACTIVE            live session
//   L#<learnerKey> / DAY#yyyymmdd      per-learner new-session counter
//   G              / DAY#yyyymmdd      global new-session counter
//   L#<learnerKey> / REQ#<uuid>        idempotency marker
//   L#<learnerKey> / S#<iso>#<id>      usage log
// NEVER stored: credentials, sign-in token, console URL, ID token, email, name, sub, prompts.
//
// Every attribute name used in an expression goes through an alias, because words such as ttl are
// reserved in DynamoDB.

import { IDEMPOTENCY_TTL_SECONDS, USAGE_LOG_TTL_SECONDS } from './config.mjs'
import { LabError } from './http.mjs'
import { isSessionId } from './identity.mjs'
import { counterTtl, toIso, utcDayKey } from './sessionRules.mjs'

export const EXPR = Object.freeze({
  putRequest: 'attribute_not_exists(#pk)',
  putActive: 'attribute_not_exists(#pk) OR #expiresAt <= :now',
  incCounter: 'SET #ttl = :ttl ADD #n :one',
  counterBelowCap: 'attribute_not_exists(#n) OR #n < :cap',
  decCounter: 'ADD #n :negOne',
  remintUpdate: 'SET #mintCount = #mintCount + :one, #lastMintAt = :now',
  remintCondition: '#sessionId = :sid AND #expiresAt > :now AND #mintCount < :max AND #lastMintAt <= :cutoff',
  remintUndoUpdate: 'SET #mintCount = #mintCount + :negOne, #lastMintAt = :prev',
  remintUndoCondition: '#sessionId = :sid AND #lastMintAt = :now AND #mintCount > :one',
  deleteMine: '#sessionId = :mine',
})

const S = (value) => ({ S: String(value) })
const N = (value) => ({ N: String(value) })

function isConditionFailure(err) {
  return err?.name === 'ConditionalCheckFailedException'
}

function num(attr) {
  const value = Number(attr?.N)
  return Number.isFinite(value) ? value : null
}

export const learnerPk = (learnerKey) => `L#${learnerKey}`

// Transient DynamoDB conditions where nothing was written and a retry is safe: a transaction that
// collided with another one on the same item (every NEW session touches the hot pk=G counter), and
// throttling. They are NOT condition failures, which are real answers.
const TRANSIENT_REASON_CODES = new Set(['TransactionConflict', 'ThrottlingError', 'ProvisionedThroughputExceeded'])
const TRANSIENT_ERROR_NAMES = new Set([
  'TransactionConflictException',
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
])

export const RETRY_ATTEMPTS = 3
const RETRY_BASE_MS = 40

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function reasonsOf(err) {
  return Array.isArray(err?.CancellationReasons) ? err.CancellationReasons : []
}

function isTransient(err) {
  if (TRANSIENT_ERROR_NAMES.has(err?.name)) return true
  if (err?.name !== 'TransactionCanceledException') return false
  const reasons = reasonsOf(err)
  return !reasons.some((r) => r?.Code === 'ConditionalCheckFailed') && reasons.some((r) => TRANSIENT_REASON_CODES.has(r?.Code))
}

export function createStore({ ddb, tableName, sleep = defaultSleep, jitter = Math.random }) {
  if (!ddb || !tableName) throw new Error('createStore needs ddb and tableName')

  // Runs fn; on a transient error waits a short jittered, growing delay and tries again, up to
  // RETRY_ATTEMPTS retries. Any other error, and the last transient one, is rethrown.
  async function withRetry(fn) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await fn()
      } catch (err) {
        if (attempt >= RETRY_ATTEMPTS || !isTransient(err)) throw err
        await sleep(Math.round(RETRY_BASE_MS * (attempt + 1) * (1 + jitter())))
      }
    }
  }

  // Any unexpected SDK error becomes a generic lab_unavailable. The cause is dropped on purpose.
  async function guarded(fn) {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof LabError) throw err
      throw new LabError('lab_unavailable')
    }
  }

  const counterUpdate = (pk, day, now, cap) => ({
    Update: {
      TableName: tableName,
      Key: { pk: S(pk), sk: S(`DAY#${day}`) },
      UpdateExpression: EXPR.incCounter,
      ConditionExpression: EXPR.counterBelowCap,
      ExpressionAttributeNames: { '#n': 'n', '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':one': N(1), ':ttl': N(counterTtl(now)), ':cap': N(cap) },
    },
  })

  const counterRollback = (pk, day) => ({
    Update: {
      TableName: tableName,
      Key: { pk: S(pk), sk: S(`DAY#${day}`) },
      UpdateExpression: EXPR.decCounter,
      ExpressionAttributeNames: { '#n': 'n' },
      ExpressionAttributeValues: { ':negOne': N(-1) },
    },
  })

  return {
    // True when the key is new, false when it was already seen. Throws lab_unavailable on any other error.
    async putRequest({ learnerKey, key, now }) {
      return guarded(async () => {
        try {
          await ddb.putItem({
            TableName: tableName,
            Item: {
              pk: S(learnerPk(learnerKey)),
              sk: S(`REQ#${key.toLowerCase()}`),
              ttl: N(now + IDEMPOTENCY_TTL_SECONDS),
            },
            ConditionExpression: EXPR.putRequest,
            ExpressionAttributeNames: { '#pk': 'pk' },
          })
          return true
        } catch (err) {
          if (isConditionFailure(err)) return false
          throw err
        }
      })
    },

    // Strongly consistent read of the ACTIVE item. Liveness is decided by the caller from expiresAt,
    // never from DynamoDB TTL.
    async getActive({ learnerKey }) {
      return guarded(async () => {
        const out = await ddb.getItem({
          TableName: tableName,
          Key: { pk: S(learnerPk(learnerKey)), sk: S('ACTIVE') },
          ConsistentRead: true,
        })
        const item = out?.Item
        if (!item) return null
        const active = {
          sessionId: item.sessionId?.S,
          startedAt: num(item.startedAt),
          expiresAt: num(item.expiresAt),
          mintCount: num(item.mintCount),
          lastMintAt: num(item.lastMintAt),
        }
        if (
          !isSessionId(active.sessionId) ||
          active.startedAt === null ||
          active.expiresAt === null ||
          active.mintCount === null ||
          active.lastMintAt === null
        ) {
          throw new LabError('lab_unavailable')
        }
        return active
      })
    },

    // One transaction: reserve ACTIVE, bump the learner counter, bump the global counter. Returns
    // { ok: true } or { ok: false, reason: "active" | "daily_limit" | "capacity" }. The first failing item
    // wins, in that order.
    // perLearnerCap 0 means no per-learner limit: that counter is left out (and so is its undo in rollbackNew).
    async beginNewSession({ learnerKey, sessionId, now, expiresAt, perLearnerCap, globalCap }) {
      const pk = learnerPk(learnerKey)
      const day = utcDayKey(now)
      return guarded(async () => {
        try {
          await withRetry(() => ddb.transactWriteItems({
            TransactItems: [
              {
                Put: {
                  TableName: tableName,
                  Item: {
                    pk: S(pk),
                    sk: S('ACTIVE'),
                    sessionId: S(sessionId),
                    startedAt: N(now),
                    expiresAt: N(expiresAt),
                    mintCount: N(1),
                    lastMintAt: N(now),
                    ttl: N(expiresAt + 3600),
                  },
                  ConditionExpression: EXPR.putActive,
                  ExpressionAttributeNames: { '#pk': 'pk', '#expiresAt': 'expiresAt' },
                  ExpressionAttributeValues: { ':now': N(now) },
                },
              },
              ...(perLearnerCap > 0 ? [counterUpdate(pk, day, now, perLearnerCap)] : []),
              counterUpdate('G', day, now, globalCap),
            ],
          }))
          return { ok: true }
        } catch (err) {
          if (err?.name !== 'TransactionCanceledException') throw err
          const reasons = reasonsOf(err)
          const failed = (i) => reasons[i]?.Code === 'ConditionalCheckFailed'
          if (failed(0)) return { ok: false, reason: 'active' }
          if (perLearnerCap > 0 && failed(1)) return { ok: false, reason: 'daily_limit' }
          if (failed(perLearnerCap > 0 ? 2 : 1)) return { ok: false, reason: 'capacity' }
          throw err
        }
      })
    },

    // Conditional bump of mintCount and lastMintAt. { ok: false } when the session changed, the cap is
    // reached or the minimum gap has not passed.
    async remint({ learnerKey, sessionId, now, maxMints, minGapSeconds }) {
      return guarded(async () => {
        try {
          await withRetry(() =>
            ddb.updateItem({
              TableName: tableName,
              Key: { pk: S(learnerPk(learnerKey)), sk: S('ACTIVE') },
              UpdateExpression: EXPR.remintUpdate,
              ConditionExpression: EXPR.remintCondition,
              ExpressionAttributeNames: {
                '#mintCount': 'mintCount',
                '#lastMintAt': 'lastMintAt',
                '#sessionId': 'sessionId',
                '#expiresAt': 'expiresAt',
              },
              ExpressionAttributeValues: {
                ':one': N(1),
                ':now': N(now),
                ':sid': S(sessionId),
                ':max': N(maxMints),
                ':cutoff': N(now - minGapSeconds),
              },
            }),
          )
          return { ok: true }
        } catch (err) {
          if (isConditionFailure(err)) return { ok: false }
          throw err
        }
      })
    },

    // Best effort undo of a re-mint bump when no link was delivered: gives the mint back and restores
    // the previous lastMintAt, so a failed STS or federation call does not eat the learner's link
    // allowance or trigger the minimum gap. Only applies if nobody bumped after us. Never throws;
    // returns whether it worked.
    async undoRemint({ learnerKey, sessionId, now, previousLastMintAt }) {
      try {
        await withRetry(() =>
          ddb.updateItem({
            TableName: tableName,
            Key: { pk: S(learnerPk(learnerKey)), sk: S('ACTIVE') },
            UpdateExpression: EXPR.remintUndoUpdate,
            ConditionExpression: EXPR.remintUndoCondition,
            ExpressionAttributeNames: {
              '#mintCount': 'mintCount',
              '#lastMintAt': 'lastMintAt',
              '#sessionId': 'sessionId',
            },
            ExpressionAttributeValues: {
              ':negOne': N(-1),
              ':one': N(1),
              ':now': N(now),
              ':prev': N(previousLastMintAt),
              ':sid': S(sessionId),
            },
          }),
        )
        return true
      } catch {
        return false
      }
    },

    // Best effort undo of a NEW reservation. Retries transient conflicts (the pk=G counter is hot).
    // Never throws; returns whether it worked. The REQ item stays.
    async rollbackNew({ learnerKey, sessionId, now, perLearnerCounted = true }) {
      const pk = learnerPk(learnerKey)
      const day = utcDayKey(now)
      try {
        await withRetry(() =>
          ddb.transactWriteItems({
            TransactItems: [
              {
                Delete: {
                  TableName: tableName,
                  Key: { pk: S(pk), sk: S('ACTIVE') },
                  ConditionExpression: EXPR.deleteMine,
                  ExpressionAttributeNames: { '#sessionId': 'sessionId' },
                  ExpressionAttributeValues: { ':mine': S(sessionId) },
                },
              },
              ...(perLearnerCounted ? [counterRollback(pk, day)] : []),
              counterRollback('G', day),
            ],
          }),
        )
        return true
      } catch {
        return false
      }
    },

    // The learner ends their own live lab: the ACTIVE record is removed, so a new lab can start at once. The
    // usage log and the global counter stay. Safe to repeat: { ended: false } when there was nothing to end.
    // The delete only goes through while the record still belongs to the session that was just read: an expired
    // record can be replaced by a new lab (putActive), and that new lab must not be ended by a stale click.
    async endActive({ learnerKey }) {
      return guarded(async () => {
        const key = { pk: S(learnerPk(learnerKey)), sk: S('ACTIVE') }
        const had = await ddb.getItem({ TableName: tableName, Key: key, ConsistentRead: true })
        if (!had?.Item) return { ended: false }
        const sessionId = had.Item.sessionId?.S
        // A record with no session id cannot be matched, so leave it for its own expiry and ttl.
        if (!sessionId) return { ended: false }
        try {
          await ddb.deleteItem({
            TableName: tableName,
            Key: key,
            ConditionExpression: EXPR.deleteMine,
            ExpressionAttributeNames: { '#sessionId': 'sessionId' },
            ExpressionAttributeValues: { ':mine': S(sessionId) },
          })
        } catch (err) {
          // Gone already, or replaced by a newer lab since the read: nothing of ours to end.
          if (isConditionFailure(err)) return { ended: false }
          throw err
        }
        return { ended: true }
      })
    },

    // One usage record per NEW session. Fields are the ones in the spec and nothing else.
    async putUsageLog({ learnerKey, sessionId, roleSessionName, startedAt, expiresAt, durationSeconds, modelSet, policyVersion }) {
      const startIso = toIso(startedAt)
      return guarded(async () => {
        await ddb.putItem({
          TableName: tableName,
          Item: {
            pk: S(learnerPk(learnerKey)),
            sk: S(`S#${startIso}#${sessionId}`),
            learnerHash: S(learnerKey),
            startTime: S(startIso),
            sessionId: S(sessionId),
            roleSessionName: S(roleSessionName),
            expiresAt: N(expiresAt),
            durationSeconds: N(durationSeconds),
            modelSet: S(modelSet),
            policyVersion: S(policyVersion),
            ttl: N(expiresAt + USAGE_LOG_TTL_SECONDS),
          },
        })
      })
    },
  }
}
