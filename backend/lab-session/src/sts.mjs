// Builds the AssumeRole input and reads the result. The `sts` client is injected:
// `sts.assumeRole(input)` returns the SDK AssumeRole output.

import { MIN_DURATION, SESSION_SECONDS, SOURCE_IDENTITY } from './config.mjs'
import { LabError } from './http.mjs'
import { sessionTags, roleSessionName as makeRoleSessionName } from './identity.mjs'
import { buildSessionPolicy, minifySessionPolicy } from './sessionPolicy.mjs'

// Exactly the fields the spec allows. No SessionDuration anywhere, no TransitiveTagKeys, no PolicyArns.
export function buildAssumeRoleInput({ config, learnerKey, sessionId, durationSeconds, expiresAt }) {
  if (!Number.isInteger(durationSeconds) || durationSeconds < MIN_DURATION || durationSeconds > SESSION_SECONDS) {
    throw new Error('durationSeconds out of range')
  }
  return {
    RoleArn: config.roleArn,
    RoleSessionName: makeRoleSessionName(learnerKey, sessionId),
    DurationSeconds: durationSeconds,
    SourceIdentity: SOURCE_IDENTITY,
    Tags: sessionTags(learnerKey),
    Policy: minifySessionPolicy(
      buildSessionPolicy({ accountId: config.accountId, modelSet: config.modelSet, expiresAtEpoch: expiresAt }),
    ),
  }
}

// Numbers only, for the log and the CloudWatch metric filter.
export function tokenUtilization(res) {
  const value = res?.SessionTokenUtilization ?? res?.PackedPolicySize ?? null
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Calls STS and validates the credential shape. Any failure becomes a generic lab_unavailable (the
// cause is dropped on purpose; SDK errors can carry request details).
export async function assumeLabRole(sts, input) {
  let res
  try {
    res = await sts.assumeRole(input)
  } catch {
    throw new LabError('lab_unavailable')
  }
  const c = res?.Credentials
  if (
    !c ||
    typeof c.AccessKeyId !== 'string' ||
    typeof c.SecretAccessKey !== 'string' ||
    typeof c.SessionToken !== 'string' ||
    !c.AccessKeyId ||
    !c.SecretAccessKey ||
    !c.SessionToken
  ) {
    throw new LabError('lab_unavailable')
  }
  return {
    credentials: {
      accessKeyId: c.AccessKeyId,
      secretAccessKey: c.SecretAccessKey,
      sessionToken: c.SessionToken,
    },
    tokenUtilization: tokenUtilization(res),
  }
}
