// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ConfigError, DEFAULT_CONSOLE_DESTINATION, readConfig } from '../src/config.mjs'
import { ERRORS, LabError, errorResponse, jsonResponse } from '../src/http.mjs'
import { buildLogRecord, createLogger } from '../src/logger.mjs'
import { allowedInvokeArns, haikuBackingArns, isModelSet, novaArns, sessionInvokeResources } from '../src/models.mjs'
import { assumeLabRole, buildAssumeRoleInput, tokenUtilization } from '../src/sts.mjs'
import { ACCOUNT_ID, BASE_ENV, FAKE, configWith, envWith, createFakeSts } from './helpers.mjs'

describe('readConfig', () => {
  it('reads a valid environment and applies the documented defaults', () => {
    const c = readConfig(BASE_ENV)
    expect(c).toMatchObject({
      accountId: ACCOUNT_ID,
      modelSet: 'nova',
      labsEnabled: true,
      maxNewSessionsPerDay: 3,
      globalMaxSessionsPerDay: 150,
      maxMintsPerSession: 10,
      minSecondsBetweenMints: 10,
      requireEmailVerified: true,
      requiredGroup: 'lab-learners',
      federationMethod: 'POST',
      federationTimeoutMs: 5000,
      consoleDestination: DEFAULT_CONSOLE_DESTINATION,
      policyVersion: 'v1',
    })
    expect(Object.isFrozen(c)).toBe(true)
  })

  it('reads overrides', () => {
    const c = readConfig(envWith({ MAX_NEW_SESSIONS_PER_DAY: '5', GLOBAL_MAX_SESSIONS_PER_DAY: '20', FEDERATION_METHOD: 'get', LAB_MODEL_SET: 'nova-haiku', REQUIRE_EMAIL_VERIFIED: 'false' }))
    expect(c).toMatchObject({ maxNewSessionsPerDay: 5, globalMaxSessionsPerDay: 20, federationMethod: 'GET', modelSet: 'nova-haiku', requireEmailVerified: false })
  })

  it('reads the required group: default, override, empty and invalid', () => {
    expect(readConfig(envWith({ REQUIRED_GROUP: 'course-a' })).requiredGroup).toBe('course-a')
    expect(readConfig(envWith({ REQUIRED_GROUP: '' })).requiredGroup).toBe('')
    expect(() => readConfig(envWith({ REQUIRED_GROUP: 'bad group!' }))).toThrow(ConfigError)
  })

  it('fails closed on every missing or bad value', () => {
    const bad = [
      { ACCOUNT_ID: undefined },
      { ACCOUNT_ID: '123' },
      { ROLE_ARN: undefined },
      { ROLE_ARN: 'arn:aws:iam::111111111111:role/ai-workboard-lab-learner' },
      { ROLE_ARN: 'arn:aws:iam::679289940597:user/bob' },
      { USER_POOL_ID: 'us-east-1_abc' },
      { TABLE_NAME: '' },
      { SITE_URL: 'http://learn.example.org/' },
      { SITE_URL: 'https://learn.example.org' },
      { CONSOLE_DESTINATION: 'https://evil.example.com/bedrock' },
      { CONSOLE_DESTINATION: 'http://ap-southeast-2.console.aws.amazon.com/x' },
      { CONSOLE_DESTINATION: 'https://console.aws.amazon.com.evil.example/x' },
      { LAB_MODEL_SET: 'everything' },
      { FEDERATION_METHOD: 'PUT' },
      { MAX_NEW_SESSIONS_PER_DAY: '1001' },
      { MAX_NEW_SESSIONS_PER_DAY: 'many' },
      { GLOBAL_MAX_SESSIONS_PER_DAY: '-1' },
      { REQUIRE_EMAIL_VERIFIED: 'maybe' },
      { POLICY_VERSION: 'bad version!' },
    ]
    for (const override of bad) {
      expect(() => readConfig(envWith(override)), JSON.stringify(override)).toThrow(ConfigError)
    }
  })

  it('accepts a console destination in another console subdomain', () => {
    expect(readConfig(envWith({ CONSOLE_DESTINATION: 'https://ap-southeast-2.console.aws.amazon.com/bedrock/home#/playground' })).consoleDestination).toMatch(/playground$/)
  })
})

describe('models', () => {
  it('nova set is the three Nova ARNs in ap-southeast-2', () => {
    expect(allowedInvokeArns({ accountId: ACCOUNT_ID, modelSet: 'nova' })).toEqual(novaArns())
    expect(novaArns()).toHaveLength(3)
  })

  it('nova-haiku adds two profiles and three backing ARNs (the DenyInvokeNotOnList list)', () => {
    const arns = allowedInvokeArns({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku' })
    expect(arns).toEqual([
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-micro-v1:0',
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-lite-v1:0',
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-pro-v1:0',
      'arn:aws:bedrock:ap-southeast-2:679289940597:inference-profile/au.anthropic.claude-haiku-5-5',
      'arn:aws:bedrock:ap-southeast-2:679289940597:inference-profile/global.anthropic.claude-haiku-5-5',
      'arn:aws:bedrock:ap-southeast-2::foundation-model/anthropic.claude-haiku-5-5',
      'arn:aws:bedrock:ap-southeast-4::foundation-model/anthropic.claude-haiku-5-5',
      'arn:aws:bedrock:::foundation-model/anthropic.claude-haiku-5-5',
    ])
    expect(haikuBackingArns()).toHaveLength(3)
  })

  it('validates inputs', () => {
    expect(() => allowedInvokeArns({ accountId: 'x', modelSet: 'nova' })).toThrow()
    expect(() => sessionInvokeResources({ accountId: ACCOUNT_ID, modelSet: 'x' })).toThrow()
    expect(isModelSet('nova')).toBe(true)
    expect(isModelSet('x')).toBe(false)
  })
})

describe('sts helpers', () => {
  const config = configWith()
  const key = '0123456789abcdef0123456789abcdef'

  it('builds an input without SessionDuration, TransitiveTagKeys or PolicyArns', () => {
    const input = buildAssumeRoleInput({ config, learnerKey: key, sessionId: 'abcdef01', durationSeconds: 900, expiresAt: 1_800_000_000 })
    expect(Object.keys(input).sort()).toEqual(['DurationSeconds', 'Policy', 'RoleArn', 'RoleSessionName', 'SourceIdentity', 'Tags'])
  })

  it('refuses a duration outside 900..3600', () => {
    for (const durationSeconds of [899, 3601, 0, -1, 1000.5, NaN, undefined]) {
      expect(() => buildAssumeRoleInput({ config, learnerKey: key, sessionId: 'abcdef01', durationSeconds, expiresAt: 1_800_000_000 })).toThrow()
    }
  })

  it('reads utilisation as a number or null', () => {
    expect(tokenUtilization({ SessionTokenUtilization: 42 })).toBe(42)
    expect(tokenUtilization({ PackedPolicySize: 11 })).toBe(11)
    expect(tokenUtilization({ SessionTokenUtilization: 7, PackedPolicySize: 11 })).toBe(7)
    expect(tokenUtilization({})).toBeNull()
    expect(tokenUtilization({ PackedPolicySize: '11' })).toBeNull()
    expect(tokenUtilization(undefined)).toBeNull()
  })

  it('wraps credentials and hides failures behind lab_unavailable', async () => {
    const ok = await assumeLabRole(createFakeSts(), { RoleArn: 'x' })
    expect(ok.credentials).toEqual({ accessKeyId: FAKE.accessKeyId, secretAccessKey: FAKE.secretAccessKey, sessionToken: FAKE.sessionToken })
    expect(ok.tokenUtilization).toBe(11)
    const failing = { assumeRole: async () => { throw new Error(FAKE.secretAccessKey) } }
    const err = await assumeLabRole(failing, {}).catch((e) => e)
    expect(err).toBeInstanceOf(LabError)
    expect(err.message).not.toContain(FAKE.secretAccessKey)
    for (const reply of [{}, { Credentials: {} }, { Credentials: { AccessKeyId: 'a', SecretAccessKey: 'b' } }, { Credentials: { AccessKeyId: '', SecretAccessKey: 'b', SessionToken: 'c' } }]) {
      await expect(assumeLabRole({ assumeRole: async () => reply }, {})).rejects.toMatchObject({ code: 'lab_unavailable' })
    }
  })
})

describe('http helpers', () => {
  it('builds error bodies from the table and copies only the allowed extras', () => {
    const res = errorResponse('daily_limit', { retryAfterSeconds: 60, secret: 'nope', url: 'https://x' })
    expect(res.statusCode).toBe(429)
    expect(JSON.parse(res.body)).toEqual({ error: 'daily_limit', message: ERRORS.daily_limit.message, retryAfterSeconds: 60 })
  })

  it('falls back to internal_error for an unknown code', () => {
    expect(errorResponse('nonsense').statusCode).toBe(500)
    expect(JSON.parse(errorResponse('nonsense').body).error).toBe('internal_error')
  })

  it('error messages are short, English, and use no dash characters', () => {
    for (const { message } of Object.values(ERRORS)) {
      expect(message.length).toBeLessThan(100)
      expect(message).not.toMatch(/[–—]/)
    }
  })

  it('jsonResponse sets the no-store headers on a copy', () => {
    const a = jsonResponse(200, {})
    a.headers['X-Test'] = '1'
    expect(jsonResponse(200, {}).headers['X-Test']).toBeUndefined()
  })
})

describe('logger', () => {
  it('keeps only whitelisted fields with strict shapes', () => {
    const rec = buildLogRecord({
      decision: 'issued',
      status: 200,
      mode: 'new',
      requestId: 'abc=',
      learnerPrefix: '0123abcd',
      sessionId: 'abcdef01',
      tokenUtilization: 12,
      errorName: 'TypeError',
      email: FAKE.email,
      url: 'https://signin.aws.amazon.com/federation?x=1',
    })
    expect(Object.keys(rec).sort()).toEqual(['decision', 'errorName', 'learnerPrefix', 'mode', 'requestId', 'rollbackFailed', 'sessionId', 'status', 'tokenUtilization'])
    expect(JSON.stringify(rec)).not.toContain(FAKE.email)
  })

  it('nulls anything that does not match, so a careless caller cannot leak through a field', () => {
    const rec = buildLogRecord({
      decision: 'whatever',
      status: 'ok',
      mode: 'weird',
      requestId: `${FAKE.email} with spaces`,
      learnerPrefix: FAKE.sessionToken,
      sessionId: 'https://x',
      tokenUtilization: FAKE.secretAccessKey,
      errorName: `Error: ${FAKE.secretAccessKey}`,
    })
    expect(rec).toEqual({ decision: 'internal_error', status: null, mode: null, requestId: null, learnerPrefix: null, sessionId: null, tokenUtilization: null, errorName: null, rollbackFailed: null })
    expect(buildLogRecord({ rollbackFailed: 'true' }).rollbackFailed).toBeNull()
    expect(buildLogRecord({ rollbackFailed: true }).rollbackFailed).toBe(true)
  })

  it('never throws from the sink', () => {
    const log = createLogger(() => {
      throw new Error('disk full')
    })
    expect(() => log({ decision: 'issued', status: 200 })).not.toThrow()
  })
})
