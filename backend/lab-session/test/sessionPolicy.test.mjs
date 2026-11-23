// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  EXPIRES_AT_PLACEHOLDER,
  MAX_SESSION_POLICY_CHARS,
  buildSessionPolicy,
  buildSessionPolicyTemplate,
  formatExpiry,
  minifySessionPolicy,
} from '../src/sessionPolicy.mjs'
import { allowedInvokeArns, sessionInvokeResources } from '../src/models.mjs'
import { ACCOUNT_ID } from './helpers.mjs'

// The reference document from the spec, verbatim (with the Lambda lab statement of episode 5).
const SPEC_SESSION_POLICY =
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["bedrock:InvokeModel","bedrock:InvokeModelWithResponseStream"],"Resource":["arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-micro-v1:0","arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-lite-v1:0","arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-pro-v1:0","arn:aws:bedrock:ap-southeast-2:679289940597:inference-profile/au.anthropic.claude-haiku-5-5","arn:aws:bedrock:ap-southeast-2:679289940597:inference-profile/global.anthropic.claude-haiku-5-5","arn:aws:bedrock:*::foundation-model/anthropic.claude-haiku-5-5"]},{"Effect":"Allow","Action":["bedrock:List*","bedrock:Get*","bedrock:*Guardrail*","bedrock:TagResource","sagemaker:ListHubContents","aws-marketplace:ViewSubscriptions"],"Resource":"*"},{"Effect":"Allow","Action":["lambda:*","iam:PassRole","iam:GetRole","iam:ListRole*","iam:ListRoles","iam:GetRolePolicy","iam:ListAttachedRolePolicies","logs:*","cloudwatch:GetMetric*","cloudwatch:ListMetrics"],"Resource":"*"},{"Effect":"Deny","Action":"*","Resource":"*","Condition":{"DateGreaterThan":{"aws:CurrentTime":"__EXPIRES_AT__"}}}]}'

const EXPIRES = Date.UTC(2026, 10, 3, 13, 0, 0) / 1000

// Does an IAM action pattern (with * wildcards) match an action?
function matches(pattern, action) {
  const re = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i')
  return re.test(action)
}

function allowedActions(policy) {
  return policy.Statement.filter((s) => s.Effect === 'Allow').flatMap((s) => [].concat(s.Action))
}

describe('session policy', () => {
  it('matches the spec document with the placeholder (nova-haiku)', () => {
    const template = buildSessionPolicyTemplate({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku' })
    expect(template).toEqual(JSON.parse(SPEC_SESSION_POLICY))
    expect(JSON.stringify(template)).toBe(SPEC_SESSION_POLICY)
  })

  it('is well under the 1600 character cap and the 2048 STS limit', () => {
    for (const modelSet of ['nova', 'nova-haiku']) {
      const text = minifySessionPolicy(buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet, expiresAtEpoch: EXPIRES }))
      expect(text.length).toBeLessThanOrEqual(MAX_SESSION_POLICY_CHARS)
      expect(text).not.toMatch(/\s{2,}|\n/)
    }
    expect(SPEC_SESSION_POLICY.length).toBeLessThan(MAX_SESSION_POLICY_CHARS)
  })

  it('refuses to minify an oversized policy', () => {
    const big = buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova', expiresAtEpoch: EXPIRES })
    big.Statement[1].Action = Array.from({ length: 200 }, (_, i) => `bedrock:Padding${i}`)
    expect(() => minifySessionPolicy(big)).toThrow(/limit/)
  })

  it('replaces only the placeholder, with the expiry formatted as YYYY-MM-DDTHH:MM:SSZ', () => {
    const policy = buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku', expiresAtEpoch: EXPIRES })
    const text = JSON.stringify(policy)
    expect(text).not.toContain(EXPIRES_AT_PLACEHOLDER)
    expect(text).toBe(SPEC_SESSION_POLICY.replace(EXPIRES_AT_PLACEHOLDER, '2026-11-03T13:00:00Z'))
    expect(policy.Statement[3].Condition.DateGreaterThan['aws:CurrentTime']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  })

  it('formats and validates the expiry', () => {
    expect(formatExpiry(0 + 1)).toBe('1970-01-01T00:00:01Z')
    expect(formatExpiry(EXPIRES)).toBe('2026-11-03T13:00:00Z')
    for (const bad of [0, -5, 1.5, NaN, '2026-11-03', undefined, null]) {
      expect(() => formatExpiry(bad)).toThrow()
    }
  })

  it('cannot take any value except the expiry (account and model set are validated)', () => {
    expect(() => buildSessionPolicy({ accountId: '12', modelSet: 'nova', expiresAtEpoch: EXPIRES })).toThrow()
    expect(() => buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'all', expiresAtEpoch: EXPIRES })).toThrow()
    expect(() => buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova', expiresAtEpoch: 'x" }' })).toThrow()
  })

  it('nova set lists only the three Nova ARNs and no Haiku', () => {
    const policy = buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova', expiresAtEpoch: EXPIRES })
    expect(policy.Statement[0].Resource).toEqual([
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-micro-v1:0',
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-lite-v1:0',
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-pro-v1:0',
    ])
    expect(JSON.stringify(policy)).not.toMatch(/haiku|anthropic/i)
  })

  it('has a time Deny on every action at the logical expiry', () => {
    const policy = buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova', expiresAtEpoch: EXPIRES })
    const deny = policy.Statement.filter((s) => s.Effect === 'Deny')
    expect(deny).toHaveLength(1)
    expect(deny[0]).toMatchObject({ Action: '*', Resource: '*' })
    expect(Object.keys(deny[0].Condition)).toEqual(['DateGreaterThan'])
  })

  it('does not allow any off-limits family', () => {
    const allow = allowedActions(buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku', expiresAtEpoch: EXPIRES }))
    const forbidden = [
      'bedrock:CreateAgent',
      'bedrock:InvokeAgent',
      'bedrock:CreateKnowledgeBase',
      'bedrock:Retrieve',
      'bedrock:RetrieveAndGenerate',
      'bedrock:CreateDataSource',
      'bedrock:CreateFlow',
      'bedrock:CreateProvisionedModelThroughput',
      'bedrock:CreateModelCustomizationJob',
      'bedrock:CreateModelImportJob',
      'bedrock:CreateModelCopyJob',
      'bedrock:CreateModelInvocationJob',
      'bedrock:CreateEvaluationJob',
      'bedrock:CreateInferenceProfile',
      'bedrock:PutModelInvocationLoggingConfiguration',
      'bedrock:PutUseCaseForModelAccess',
      'bedrock:CreateFoundationModelAgreement',
      'bedrock:StartAsyncInvoke',
      'bedrock:InvokeModelWithBidirectionalStream',
      'bedrock:UntagResource',
      'aws-marketplace:Subscribe',
      'aws-marketplace:Unsubscribe',
      'sagemaker:CreateEndpoint',
      's3:GetObject',
      'iam:CreateUser',
      'sts:AssumeRole',
      'kms:Decrypt',
      'ec2:RunInstances',
      's3:PutObject',
      'dynamodb:Scan',
      'secretsmanager:GetSecretValue',
    ]
    for (const action of forbidden) {
      expect(allow.filter((p) => matches(p, action)), `${action} must not be allowed`).toEqual([])
    }
  })

  it('does not reach any IAM write, whatever the role policy says (the Lambda statement names reads and PassRole only)', () => {
    const allow = allowedActions(buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku', expiresAtEpoch: EXPIRES }))
    for (const action of [
      'iam:CreateRole',
      'iam:CreatePolicy',
      'iam:CreateUser',
      'iam:CreateAccessKey',
      'iam:PutRolePolicy',
      'iam:AttachRolePolicy',
      'iam:UpdateAssumeRolePolicy',
      'iam:DeleteRole',
      'iam:TagRole',
      'sts:AssumeRole',
    ]) {
      expect(allow.filter((p) => matches(p, action)), `${action} must not be allowed`).toEqual([])
    }
    // lambda:* is deliberate here: the role policy decides which Lambda actions exist.
    expect(allow).toContain('lambda:*')
  })

  it('has the Lambda lab Allow before the expiry Deny, and the Deny last', () => {
    const policy = buildSessionPolicyTemplate({ accountId: ACCOUNT_ID, modelSet: 'nova' })
    expect(policy.Statement.map((s) => s.Effect)).toEqual(['Allow', 'Allow', 'Allow', 'Deny'])
    expect(policy.Statement[2]).toEqual({
      Effect: 'Allow',
      Action: [
        'lambda:*',
        'iam:PassRole',
        'iam:GetRole',
        'iam:ListRole*',
        'iam:ListRoles',
        'iam:GetRolePolicy',
        'iam:ListAttachedRolePolicies',
        'logs:*',
        'cloudwatch:GetMetric*',
        'cloudwatch:ListMetrics',
      ],
      Resource: '*',
    })
    expect(policy.Statement.at(-1)).toMatchObject({ Effect: 'Deny', Action: '*' })
  })

  it('allows no service other than bedrock, sagemaker hub list, marketplace view and the Lambda lab statement', () => {
    const allow = allowedActions(buildSessionPolicy({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku', expiresAtEpoch: EXPIRES }))
    for (const pattern of allow) {
      expect(pattern).toMatch(
        /^(bedrock:|sagemaker:ListHubContents$|aws-marketplace:ViewSubscriptions$|lambda:\*$|logs:\*$|cloudwatch:(GetMetric\*|ListMetrics)$|iam:(PassRole|GetRole|GetRolePolicy|ListRoles|ListRole\*|ListAttachedRolePolicies)$)/,
      )
    }
    expect(allow).not.toContain('*')
    // the only service wide wildcards are the two Lambda lab ones; the role policy narrows them
    expect(allow.filter((p) => p.endsWith(':*'))).toEqual(['lambda:*', 'logs:*'])
  })

  it('region lock: Nova only in ap-southeast-2, Haiku only via profiles or its model id', () => {
    for (const modelSet of ['nova', 'nova-haiku']) {
      for (const arn of sessionInvokeResources({ accountId: ACCOUNT_ID, modelSet })) {
        if (arn.includes('amazon.nova')) expect(arn.startsWith('arn:aws:bedrock:ap-southeast-2::foundation-model/')).toBe(true)
        else if (arn.includes('inference-profile')) {
          expect(arn).toMatch(new RegExp(`^arn:aws:bedrock:ap-southeast-2:${ACCOUNT_ID}:inference-profile/(au|global)\\.anthropic\\.claude-haiku-5-5$`))
        } else expect(arn).toBe('arn:aws:bedrock:*::foundation-model/anthropic.claude-haiku-5-5')
      }
    }
  })

  it('every invoke resource is covered by the role policy allow list (wildcard aware)', () => {
    const role = allowedInvokeArns({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku' })
    for (const arn of sessionInvokeResources({ accountId: ACCOUNT_ID, modelSet: 'nova-haiku' })) {
      // The Haiku wildcard stands for the three backing ARNs.
      const covered = arn.includes('*') ? role.filter((r) => matches(arn, r)).length === 3 : role.includes(arn)
      expect(covered, arn).toBe(true)
    }
  })
})
