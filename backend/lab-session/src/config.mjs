// Constants and the environment reader. Nothing in the environment is secret.

import { isModelSet } from './models.mjs'

export const SOURCE_IDENTITY = 'ai-workboard-bedrock-lab'
export const SESSION_SECONDS = 3600
export const MIN_DURATION = 900
export const MIN_REMINT_REMAINING = 300
export const LINK_VALID_SECONDS = 900
export const IDEMPOTENCY_TTL_SECONDS = 900
export const USAGE_LOG_TTL_SECONDS = 90 * 24 * 3600
export const MAX_BODY_BYTES = 1024
export const FEDERATION_ENDPOINT = 'https://signin.aws.amazon.com/federation'
export const FEDERATION_TIMEOUT_MS = 5000
export const DEFAULT_REQUIRED_GROUP = 'lab-learners'
export const LAB_TAG_KEY = 'lab'
export const LAB_TAG_VALUE = 'bedrock-lab'
export const LEARNER_TAG_KEY = 'learner'

export const CONSOLE_DESTINATION_PATTERN = /^https:\/\/[a-z0-9-]+\.console\.aws\.amazon\.com\//
export const DEFAULT_CONSOLE_DESTINATION =
  'https://ap-southeast-2.console.aws.amazon.com/bedrock/home?region=ap-southeast-2#/'

const DEFAULTS = Object.freeze({
  MAX_NEW_SESSIONS_PER_DAY: 3, // the stack sets it explicitly; 0 there means no per-learner limit
  GLOBAL_MAX_SESSIONS_PER_DAY: 150,
  MAX_MINTS_PER_SESSION: 10,
  MIN_SECONDS_BETWEEN_MINTS: 10,
})

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

function required(env, name) {
  const value = env[name]
  if (typeof value !== 'string' || value.trim() === '') throw new ConfigError(`${name} is required`)
  return value.trim()
}

function intVar(env, name, min, max) {
  const raw = env[name]
  if (raw === undefined || raw === '') return DEFAULTS[name]
  if (!/^\d{1,6}$/.test(String(raw).trim())) throw new ConfigError(`${name} must be a whole number`)
  const value = Number(raw)
  if (value < min || value > max) throw new ConfigError(`${name} must be between ${min} and ${max}`)
  return value
}

function boolVar(env, name, fallback) {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const text = String(raw).trim().toLowerCase()
  if (text === 'true') return true
  if (text === 'false') return false
  throw new ConfigError(`${name} must be "true" or "false"`)
}

// Reads and validates the Lambda environment. Throws ConfigError on anything unusable, so a bad
// deployment fails closed instead of minting links with a half-valid setup.
export function readConfig(env) {
  const accountId = required(env, 'ACCOUNT_ID')
  if (!/^\d{12}$/.test(accountId)) throw new ConfigError('ACCOUNT_ID must be 12 digits')

  const roleArn = required(env, 'ROLE_ARN')
  const roleMatch = /^arn:aws:iam::(\d{12}):role\/([\w+=,.@-]{1,64})$/.exec(roleArn)
  if (!roleMatch) throw new ConfigError('ROLE_ARN is not a role ARN')
  if (roleMatch[1] !== accountId) throw new ConfigError('ROLE_ARN is in a different account')

  const userPoolId = required(env, 'USER_POOL_ID')
  if (!/^ap-southeast-2_[A-Za-z0-9]+$/.test(userPoolId)) throw new ConfigError('USER_POOL_ID is not valid')

  const tableName = required(env, 'TABLE_NAME')
  if (!/^[A-Za-z0-9_.-]{3,255}$/.test(tableName)) throw new ConfigError('TABLE_NAME is not valid')

  const siteUrl = required(env, 'SITE_URL')
  if (!/^https:\/\/[^\s]+\/$/.test(siteUrl)) throw new ConfigError('SITE_URL must be an https URL ending in /')

  const consoleDestination = (env.CONSOLE_DESTINATION ?? '').trim() || DEFAULT_CONSOLE_DESTINATION
  if (!CONSOLE_DESTINATION_PATTERN.test(consoleDestination)) {
    throw new ConfigError('CONSOLE_DESTINATION must be an https AWS console URL')
  }

  const modelSet = (env.LAB_MODEL_SET ?? 'nova').trim() || 'nova'
  if (!isModelSet(modelSet)) throw new ConfigError('LAB_MODEL_SET must be "nova" or "nova-haiku"')

  const federationMethod = ((env.FEDERATION_METHOD ?? 'POST').trim() || 'POST').toUpperCase()
  if (federationMethod !== 'POST' && federationMethod !== 'GET') {
    throw new ConfigError('FEDERATION_METHOD must be POST or GET')
  }

  const policyVersion = ((env.POLICY_VERSION ?? 'v1').trim() || 'v1')
  if (!/^[\w.-]{1,32}$/.test(policyVersion)) throw new ConfigError('POLICY_VERSION is not valid')

  // Cognito group a learner must belong to. Unset means the default group; an explicit empty value turns
  // the check off (open sign-up then decides who can start a lab).
  const requiredGroup = env.REQUIRED_GROUP === undefined ? DEFAULT_REQUIRED_GROUP : String(env.REQUIRED_GROUP).trim()
  if (requiredGroup !== '' && !/^[\w+=,.@-]{1,128}$/.test(requiredGroup)) {
    throw new ConfigError('REQUIRED_GROUP is not a valid Cognito group name')
  }

  return Object.freeze({
    accountId,
    roleArn,
    userPoolId,
    tableName,
    siteUrl,
    consoleDestination,
    modelSet,
    // Only the exact text "true" switches labs on. A missing value means off (fail closed).
    labsEnabled: String(env.LABS_ENABLED ?? '').trim() === 'true',
    // 0 means no per-learner daily limit (the global limit below still applies).
    maxNewSessionsPerDay: intVar(env, 'MAX_NEW_SESSIONS_PER_DAY', 0, 1000),
    globalMaxSessionsPerDay: intVar(env, 'GLOBAL_MAX_SESSIONS_PER_DAY', 1, 100000),
    maxMintsPerSession: intVar(env, 'MAX_MINTS_PER_SESSION', 1, 100),
    minSecondsBetweenMints: intVar(env, 'MIN_SECONDS_BETWEEN_MINTS', 0, 3600),
    requireEmailVerified: boolVar(env, 'REQUIRE_EMAIL_VERIFIED', true),
    requiredGroup,
    federationMethod,
    federationTimeoutMs: FEDERATION_TIMEOUT_MS,
    policyVersion,
  })
}
