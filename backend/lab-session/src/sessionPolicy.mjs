// The inline session policy passed as `Policy` on every AssumeRole. It only narrows the role policy
// (effective permissions are the intersection). It is a pure whitelist plus a time Deny at the logical
// session end, so credentials minted for a re-mint stop working when the session ends even though STS
// cannot issue them for less than 900 seconds.

import { sessionInvokeResources } from './models.mjs'

export const EXPIRES_AT_PLACEHOLDER = '__EXPIRES_AT__'
export const MAX_SESSION_POLICY_CHARS = 1600

// Formats epoch seconds as YYYY-MM-DDTHH:MM:SSZ (no milliseconds), the form IAM date conditions accept.
export function formatExpiry(epochSeconds) {
  if (!Number.isInteger(epochSeconds) || epochSeconds <= 0) {
    throw new Error('expiresAtEpoch must be a positive whole number of seconds')
  }
  return new Date(epochSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

// Actions of the Lambda lab statement. Keep in step with infra/policies/learner-lab-session-policy.template.json.
const LAB_ACTIONS = [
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
]

// Template with the placeholder still in place. Used by the infra tests to compare with the reference
// copy in infra/policies.
export function buildSessionPolicyTemplate({ accountId, modelSet }) {
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        Resource: sessionInvokeResources({ accountId, modelSet }),
      },
      {
        Effect: 'Allow',
        Action: [
          'bedrock:List*',
          'bedrock:Get*',
          'bedrock:*Guardrail*',
          'bedrock:TagResource',
          'sagemaker:ListHubContents',
          'aws-marketplace:ViewSubscriptions',
        ],
        Resource: '*',
      },
      // Lambda lab (episode 5). Only narrows the role policy: the role policy (inline plus the managed Lambda policy)
      // is the real boundary, so these wildcards grant nothing it does not.
      {
        Effect: 'Allow',
        Action: LAB_ACTIONS,
        Resource: '*',
      },
      {
        Effect: 'Deny',
        Action: '*',
        Resource: '*',
        Condition: { DateGreaterThan: { 'aws:CurrentTime': EXPIRES_AT_PLACEHOLDER } },
      },
    ],
  }
}

// The only value ever substituted is the expiry, and only after it has been formatted from a number.
export function buildSessionPolicy({ accountId, modelSet, expiresAtEpoch }) {
  const policy = buildSessionPolicyTemplate({ accountId, modelSet })
  // The expiry Deny is always the last statement. Fail loudly if the layout is not what this code expects, so a
  // change to the template can never silently leave the placeholder in (or overwrite another statement).
  const deny = policy.Statement.at(-1)
  if (
    policy.Statement.length !== 4 ||
    deny?.Effect !== 'Deny' ||
    deny.Condition?.DateGreaterThan?.['aws:CurrentTime'] !== EXPIRES_AT_PLACEHOLDER
  ) {
    throw new Error('session policy layout changed: expected three Allow statements and the expiry Deny last')
  }
  deny.Condition.DateGreaterThan['aws:CurrentTime'] = formatExpiry(expiresAtEpoch)
  return policy
}

// Minified JSON string for the AssumeRole `Policy` field. STS allows 2048 plain characters; we stay
// well below that so the assembled token has room.
export function minifySessionPolicy(policy) {
  const text = JSON.stringify(policy)
  if (text.length > MAX_SESSION_POLICY_CHARS) {
    throw new Error(`session policy is ${text.length} characters, limit ${MAX_SESSION_POLICY_CHARS}`)
  }
  return text
}
