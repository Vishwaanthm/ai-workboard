// @vitest-environment node
// Cross-checks the three reviewed policy documents in infra/policies against each other and against the
// backend builders (read only). Nothing here talks to AWS: IAM policy simulation was done separately, and
// the trust policy can only be proven by a real AssumeRole.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  allowedInvokeArns,
  haikuBackingArns,
  haikuProfileArns,
  novaArns,
  sessionInvokeResources,
} from '../../backend/lab-session/src/models.mjs'
import {
  EXPIRES_AT_PLACEHOLDER,
  MAX_SESSION_POLICY_CHARS,
  buildSessionPolicy,
  buildSessionPolicyTemplate,
  formatExpiry,
  minifySessionPolicy,
} from '../../backend/lab-session/src/sessionPolicy.mjs'
import { globMatch } from './cfn-schema.mjs'
import {
  allowActions,
  allowStatements,
  minifiedLength,
  novaVariant,
  readJson,
  statementBySid,
  toArray,
} from './policy-utils.mjs'

const ACCOUNT = '679289940597'
// The one extra session policy statement for the Lambda lab (keep in step with the template file).
const LAB_SESSION_ACTIONS = [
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
// A sample of IAM write actions that must never be allowed to a learner, directly or by wildcard.
const IAM_WRITE_ACTIONS = [
  'iam:CreateRole',
  'iam:CreatePolicy',
  'iam:CreatePolicyVersion',
  'iam:CreateUser',
  'iam:CreateAccessKey',
  'iam:CreateInstanceProfile',
  'iam:PutRolePolicy',
  'iam:PutRolePermissionsBoundary',
  'iam:AttachRolePolicy',
  'iam:AttachUserPolicy',
  'iam:UpdateAssumeRolePolicy',
  'iam:UpdateRole',
  'iam:DeleteRole',
  'iam:DeleteRolePolicy',
  'iam:DetachRolePolicy',
  'iam:TagRole',
  'iam:UntagRole',
  'iam:AddRoleToInstanceProfile',
  'iam:RemoveRoleFromInstanceProfile',
  'iam:SetDefaultPolicyVersion',
]
const LAB_ROLE_ARN = `arn:aws:iam::${ACCOUNT}:role/ai-workboard-lab-lambda-exec`
// The deny on re-tagging a foreign function covers every bedrock-demo-* function.
const LAB_FN_ARN = `arn:aws:lambda:ap-southeast-2:${ACCOUNT}:function:bedrock-demo-*`
// What a learner may touch: only functions and log groups carrying their own learner code (the learner session tag).
const OWN = '${aws:PrincipalTag/learner}'
const LAB_OWN_FN_ARN = `arn:aws:lambda:ap-southeast-2:${ACCOUNT}:function:bedrock-demo-${OWN}-*`
const LAB_LOG_ARN = `arn:aws:logs:ap-southeast-2:${ACCOUNT}:log-group:/aws/lambda/bedrock-demo-${OWN}-*`
const rolePolicy = readJson('infra/policies/learner-lab-role-policy.json')
// The Lambda lab permissions are a separate managed policy attached to the same role (the inline policy alone would
// exceed IAM's 10,240 character limit with the Haiku statements). What a learner gets is the union of both.
const lambdaPolicy = readJson('infra/policies/learner-lab-lambda-policy.json')
const effective = { Version: '2012-10-17', Statement: [...rolePolicy.Statement, ...lambdaPolicy.Statement] }
const trustPolicy = readJson('infra/policies/learner-lab-trust-policy.json')
const sessionTemplate = readJson('infra/policies/learner-lab-session-policy.template.json')

describe('role policy document', () => {
  // IAM counts all inline policies of a role together: 10,240 characters without whitespace. This is a hard AWS
  // limit, so the bounds are not negotiable. The full set (ModelSet=nova-haiku) is the larger one.
  it('is too big for a managed policy but fits an inline role policy (full set, ModelSet=nova-haiku)', () => {
    const size = minifiedLength(rolePolicy)
    expect(size).toBeGreaterThan(6144)
    expect(size).toBeLessThan(10240)
  })

  it('the ModelSet=nova variant (the default, without the Haiku statements) fits an inline role policy', () => {
    expect(minifiedLength(novaVariant(rolePolicy))).toBeLessThan(10240)
  })

  // A managed policy is limited to 6,144 characters each (a role may have 10 attached by default).
  it('the Lambda lab managed policy fits the 6,144 character managed policy limit', () => {
    expect(minifiedLength(lambdaPolicy)).toBeLessThan(6144)
  })

  it('has unique Sids and is a Version 2012-10-17 policy', () => {
    expect(rolePolicy.Version).toBe('2012-10-17')
    const sids = rolePolicy.Statement.map((s) => s.Sid)
    expect(new Set(sids).size).toBe(sids.length)
  })

  it('invoke ARNs of the backend equal the DenyInvokeNotOnList allow list, for both model sets', () => {
    const full = statementBySid(rolePolicy, 'DenyInvokeNotOnList').NotResource
    expect(full).toEqual(allowedInvokeArns({ accountId: ACCOUNT, modelSet: 'nova-haiku' }))
    const nova = statementBySid(novaVariant(rolePolicy), 'DenyInvokeNotOnList').NotResource
    expect(nova).toEqual(allowedInvokeArns({ accountId: ACCOUNT, modelSet: 'nova' }))
  })

  it('allows invoke on exactly the backend ARNs and nothing else', () => {
    const invokeAllows = allowStatements(rolePolicy).filter((s) => toArray(s.Action).includes('bedrock:InvokeModel'))
    const arns = invokeAllows.flatMap((s) => toArray(s.Resource))
    expect(new Set(arns)).toEqual(new Set(allowedInvokeArns({ accountId: ACCOUNT, modelSet: 'nova-haiku' })))
  })

  it('lets Haiku backing models be used only through the named inference profiles', () => {
    const deny = statementBySid(rolePolicy, 'DenyHaikuBackingWithoutProfile')
    expect(deny.Resource).toEqual(haikuBackingArns())
    expect(deny.Condition.StringNotEquals['bedrock:InferenceProfileArn']).toEqual(haikuProfileArns(ACCOUNT))
    for (const sid of ['InvokeHaikuAuBacking', 'InvokeHaikuGlobalBackingHome', 'InvokeHaikuGlobalBackingAnyRegion']) {
      expect(statementBySid(rolePolicy, sid).Condition.StringEquals['bedrock:InferenceProfileArn'], sid).toBeTruthy()
    }
  })

  it('does not allow GetModelInvocationLoggingConfiguration or any Marketplace write', () => {
    const allowText = JSON.stringify(allowStatements(rolePolicy))
    expect(allowText).not.toMatch(/InvocationLogging/)
    expect(allowText).not.toMatch(/Subscribe"|Unsubscribe|PutUseCaseForModelAccess/)
  })

  // Simulation finding: TagResource on a guardrail is allowed with RequestTag lab=bedrock-lab, so without this
  // deny a learner could tag a guardrail with another lab value (an admin one) and take it over. Create-time
  // tags carry no existing tag, so they are unaffected.
  it('denies TagResource on a guardrail that already carries another lab tag value', () => {
    const deny = statementBySid(rolePolicy, 'DenyRetagForeignGuardrail')
    expect(deny).toMatchObject({ Effect: 'Deny', Action: 'bedrock:TagResource', Resource: `arn:aws:bedrock:ap-southeast-2:${ACCOUNT}:guardrail/*` })
    const cond = deny.Condition
    // evaluate: the tag key exists (Null=false) and its value is not bedrock-lab
    const denied = (existing) => {
      const nullMatches = (existing === undefined) === (cond.Null['aws:ResourceTag/lab'] === 'true')
      const valueDiffers = existing !== cond.StringNotEquals['aws:ResourceTag/lab']
      return nullMatches && valueDiffers
    }
    expect(denied('admin')).toBe(true)
    expect(denied('bedrock-lab')).toBe(false)
    // untagged guardrails cannot be protected by a policy; the README tells the owner to tag them
    expect(denied(undefined)).toBe(false)
    expect(statementBySid(rolePolicy, 'GuardrailTagOnCreate').Effect).toBe('Allow')
  })

  // Residual risk (a policy cannot close it): an UNTAGGED guardrail can be tagged lab=bedrock-lab by the learner and
  // then managed. So the only mitigations are that every other write/use action stays gated on the resource tag,
  // and that the owner runs the documented tag check. Both are pinned here so neither can be dropped silently.
  it('gates every action on an existing guardrail on the resource tag, and the README demands the tag check', () => {
    const guardrailArn = `arn:aws:bedrock:ap-southeast-2:${ACCOUNT}:guardrail/*`
    for (const st of allowStatements(rolePolicy)) {
      const actions = toArray(st.Action ?? [])
      const onExisting = toArray(st.Resource ?? []).includes(guardrailArn)
      if (!onExisting || actions.every((a) => a === 'bedrock:TagResource')) continue
      expect(st.Condition?.StringEquals?.['aws:ResourceTag/lab'], st.Sid).toBe('bedrock-lab')
    }
    const manage = statementBySid(rolePolicy, 'GuardrailUseTagged')
    expect(toArray(manage.Action)).toEqual(
      expect.arrayContaining(['bedrock:UpdateGuardrail', 'bedrock:DeleteGuardrail', 'bedrock:CreateGuardrailVersion', 'bedrock:ApplyGuardrail']),
    )
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
    expect(readme).toContain('Guardrail tag check (required')
    expect(readme).toContain('aws bedrock list-guardrails')
    expect(readme).toContain('aws bedrock tag-resource')
  })

  it('DenyEverythingElse.NotAction equals the union of Allow actions', () => {
    const deny = statementBySid(effective, 'DenyEverythingElse')
    expect([...toArray(deny.NotAction)].sort()).toEqual([...allowActions(effective)].sort())
  })
})

// The Bedrock-from-Lambda lab (episode 5). Learners get NO IAM write: one pre-made execution role, passable only to
// Lambda, and Lambda functions that are named bedrock-demo-* AND tagged lab=bedrock-lab.
describe('Lambda lab statements of the role policy', () => {
  const sid = (s) => statementBySid(effective, s)
  const sids = effective.Statement.map((s) => s.Sid)
  const LAB_ALLOW_SIDS = [
    'LambdaConsoleRead',
    'LambdaCreateTagged',
    'LambdaUseTagged',
    'PassLabLambdaRole',
    'ReadLabLambdaRole',
    'ListRolesForPicker',
    'LogsDescribeGroups',
    'LogsLabFunctions',
    'MetricsRead',
  ]
  const LAB_DENY_SIDS = ['DenyLambdaVpc', 'DenyLambdaLayers', 'DenyIamWrite', 'DenyPassRoleOtherThanLabExec']

  it('has every statement; the managed policy lists Allows then its Denies, the inline policy keeps DenyEverythingElse last', () => {
    for (const s of [...LAB_ALLOW_SIDS, ...LAB_DENY_SIDS]) expect(sids, s).toContain(s)
    for (const s of LAB_ALLOW_SIDS) expect(sid(s).Effect, s).toBe('Allow')
    for (const s of LAB_DENY_SIDS) expect(sid(s).Effect, s).toBe('Deny')
    // managed policy: exactly the Lambda lab statements, all Allows first
    const own = lambdaPolicy.Statement.map((s) => s.Sid)
    expect(own).toEqual([...LAB_ALLOW_SIDS, 'DenyLambdaVpc', 'DenyLambdaLayers', 'DenyRetagForeignLambda', 'DenyLambdaUntag'])
    expect(lambdaPolicy.Version).toBe('2012-10-17')
    expect(new Set(own).size).toBe(own.length)
    expect(own.every((s) => !(s in Object.fromEntries(rolePolicy.Statement.map((x) => [x.Sid, 1]))))).toBe(true)
    // inline policy: the two IAM guard denies come before the final catch-all
    const inline = rolePolicy.Statement.map((s) => s.Sid)
    expect(inline.at(-1)).toBe('DenyEverythingElse')
    for (const d of ['DenyIamWrite', 'DenyPassRoleOtherThanLabExec']) expect(inline.indexOf(d), d).toBeGreaterThan(-1)
    for (const d of ['DenyIamWrite', 'DenyPassRoleOtherThanLabExec']) expect(inline.indexOf(d), d).toBeLessThan(inline.indexOf('DenyEverythingElse'))
    // the inline policy holds no Lambda Allow any more
    expect(allowActions(rolePolicy).size).toBeGreaterThan(0)
    for (const a of allowActions(rolePolicy)) expect(a, a).toMatch(/^(bedrock:|sagemaker:|aws-marketplace:)/)
  })

  it('retags and untags: a foreign lab tag value is protected, and learners never remove tags', () => {
    const deny = sid('DenyRetagForeignLambda')
    expect(deny).toMatchObject({ Effect: 'Deny', Action: 'lambda:TagResource', Resource: LAB_FN_ARN })
    expect(deny.Condition).toEqual({
      Null: { 'aws:ResourceTag/lab': 'false' },
      StringNotEquals: { 'aws:ResourceTag/lab': 'bedrock-lab' },
    })
    // evaluate like the guardrail test: the key exists and its value is not bedrock-lab
    const denied = (existing) => (existing === undefined) === (deny.Condition.Null['aws:ResourceTag/lab'] === 'true') && existing !== 'bedrock-lab'
    expect(denied('admin')).toBe(true)
    expect(denied('bedrock-lab')).toBe(false)
    // Untagged functions cannot be protected: creation tags the function with TagResource while it carries no tag yet.
    // A Null=true deny would block creation, so this hole stays open (documented in the README).
    expect(denied(undefined)).toBe(false)
    expect(sid('DenyLambdaUntag')).toEqual({ Sid: 'DenyLambdaUntag', Effect: 'Deny', Action: 'lambda:UntagResource', Resource: '*' })
    for (const a of allowActions(effective)) expect(a, a).not.toMatch(/Untag/)
  })

  it('lists and describes with a Sydney condition (account-wide read, no resource-level scope exists)', () => {
    expect(sid('LambdaConsoleRead')).toMatchObject({
      Action: ['lambda:ListFunctions', 'lambda:GetAccountSettings'],
      Resource: '*',
      Condition: { StringEquals: { 'aws:RequestedRegion': 'ap-southeast-2' } },
    })
    expect(sid('LogsDescribeGroups')).toMatchObject({
      Action: 'logs:DescribeLogGroups',
      Resource: '*',
      Condition: { StringEquals: { 'aws:RequestedRegion': 'ap-southeast-2' } },
    })
    expect(sid('MetricsRead')).toMatchObject({
      Action: ['cloudwatch:GetMetricData', 'cloudwatch:GetMetricStatistics', 'cloudwatch:ListMetrics'],
      Resource: '*',
      Condition: { StringEquals: { 'aws:RequestedRegion': 'ap-southeast-2' } },
    })
  })

  it('creates only bedrock-demo-* functions in Sydney, and only with exactly the tag lab=bedrock-lab', () => {
    const create = sid('LambdaCreateTagged')
    expect(toArray(create.Action).sort()).toEqual(['lambda:CreateFunction', 'lambda:TagResource'])
    expect(create.Resource).toBe(LAB_OWN_FN_ARN)
    expect(create.Condition).toEqual({
      StringEquals: { 'aws:RequestedRegion': 'ap-southeast-2', 'aws:RequestTag/lab': 'bedrock-lab' },
      'ForAllValues:StringEquals': { 'aws:TagKeys': ['lab'] },
    })
  })

  it('manages and invokes only functions that are named bedrock-demo-* AND carry the lab tag', () => {
    const use = sid('LambdaUseTagged')
    expect(toArray(use.Action).sort()).toEqual(
      [
        'lambda:GetFunction',
        'lambda:GetFunctionConfiguration',
        'lambda:GetFunctionCodeSigningConfig',
        'lambda:UpdateFunctionCode',
        'lambda:UpdateFunctionConfiguration',
        'lambda:InvokeFunction',
        'lambda:DeleteFunction',
        'lambda:ListTags',
        'lambda:GetPolicy',
      ].sort(),
    )
    expect(use.Resource).toBe(LAB_OWN_FN_ARN)
    expect(use.Condition.StringEquals).toEqual({ 'aws:RequestedRegion': 'ap-southeast-2', 'aws:ResourceTag/lab': 'bedrock-lab' })
  })

  it('never allows a Lambda action that would widen access (permissions, URLs, layers, concurrency, wildcards)', () => {
    const lambdaActions = [...allowActions(effective)].filter((a) => a.startsWith('lambda:'))
    for (const a of lambdaActions) {
      expect(a, a).not.toMatch(/\*/)
      expect(a, a).not.toMatch(/AddPermission|RemovePermission|Url|Layer|Concurrency|EventSourceMapping|Alias|Version|PublishVersion|PutFunction|Untag/)
    }
    // GetPolicy is read-only (it shows who may invoke a function)
    expect(lambdaActions).toContain('lambda:GetPolicy')
    // every resource-level Lambda allow is pinned to the learner's own name prefix, bedrock-demo-<learner code>-
    for (const s of allowStatements(effective)) {
      if (!toArray(s.Action).some((a) => /^lambda:(Create|Tag|Get(Function|Policy)|Update|Invoke|Delete|ListTags)/.test(a))) continue
      expect(toArray(s.Resource), s.Sid).toEqual([LAB_OWN_FN_ARN])
    }
  })

  it('lets a learner pass exactly one role, only to the Lambda service', () => {
    const passes = allowStatements(effective).filter((s) => toArray(s.Action).some((a) => /^iam:Pass/.test(a)))
    expect(passes.map((s) => s.Sid)).toEqual(['PassLabLambdaRole'])
    expect(sid('PassLabLambdaRole')).toMatchObject({
      Action: 'iam:PassRole',
      Resource: LAB_ROLE_ARN,
      Condition: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } },
    })
    expect(Object.keys(sid('PassLabLambdaRole').Condition)).toEqual(['StringEquals'])
    // and every other role is refused explicitly, so an added Allow elsewhere cannot widen it
    expect(sid('DenyPassRoleOtherThanLabExec')).toEqual({
      Sid: 'DenyPassRoleOtherThanLabExec',
      Effect: 'Deny',
      Action: 'iam:PassRole',
      NotResource: LAB_ROLE_ARN,
    })
  })

  it('reads only the one lab role, plus a ListRoles for the Lambda console role picker', () => {
    expect(sid('ReadLabLambdaRole')).toMatchObject({ Resource: LAB_ROLE_ARN })
    expect(toArray(sid('ReadLabLambdaRole').Action).sort()).toEqual(
      ['iam:GetRole', 'iam:GetRolePolicy', 'iam:ListAttachedRolePolicies', 'iam:ListRolePolicies'].sort(),
    )
    expect(sid('ListRolesForPicker')).toMatchObject({ Action: 'iam:ListRoles', Resource: '*' })
    expect(sid('ListRolesForPicker').Condition).toBeUndefined()
  })

  it('never allows an IAM write: every allowed iam action is PassRole, a Get or a List', () => {
    const iamAllows = [...allowActions(effective)].filter((a) => a.startsWith('iam:'))
    expect(iamAllows.sort()).toEqual(
      [
        'iam:GetRole',
        'iam:GetRolePolicy',
        'iam:ListAttachedRolePolicies',
        'iam:ListRolePolicies',
        'iam:ListRoles',
        'iam:PassRole',
      ].sort(),
    )
    for (const a of iamAllows) expect(a, a).not.toMatch(/^iam:(Create|Put|Attach|Update|Delete|Detach|Tag|Untag|Add|Remove|Set)|\*/)
    // Any iam write is also an explicit deny. iam:Pass* is deliberately not on that list.
    const deny = toArray(sid('DenyIamWrite').Action)
    for (const verb of ['Create', 'Put', 'Attach', 'Update', 'Delete', 'Detach', 'Tag', 'Untag', 'Add', 'Remove', 'Set']) {
      expect(deny, verb).toContain(`iam:${verb}*`)
    }
    expect(deny.some((a) => /Pass/.test(a))).toBe(false)
    expect(sid('DenyIamWrite').Resource).toBe('*')
    expect(sid('DenyIamWrite').Condition).toBeUndefined()
    // Every write in the sample is matched by the deny
    for (const write of IAM_WRITE_ACTIONS) expect(deny.some((p) => globMatch(p, write)), write).toBe(true)
    // and no Allow of any service may name the IAM write verbs through a service wildcard
    for (const a of allowActions(effective)) expect(a, a).not.toMatch(/^(iam|sts):\*$|^\*$/)
  })

  it('denies VPC and layers with two independent Null checks (a single statement would AND them)', () => {
    for (const [name, key] of [
      ['DenyLambdaVpc', 'lambda:VpcIds'],
      ['DenyLambdaLayers', 'lambda:Layer'],
    ]) {
      const deny = sid(name)
      expect(toArray(deny.Action).sort(), name).toEqual(['lambda:CreateFunction', 'lambda:UpdateFunctionConfiguration'])
      expect(deny.Resource).toBe('*')
      // the key is present (Null=false) so the deny fires; exactly one key per statement keeps the two independent
      expect(deny.Condition, name).toEqual({ Null: { [key]: 'false' } })
    }
  })

  it('confines logs to the bedrock-demo-* log groups, with no write to a log stream', () => {
    const logs = sid('LogsLabFunctions')
    expect(toArray(logs.Action).sort()).toEqual(
      ['logs:DeleteLogGroup', 'logs:DescribeLogStreams', 'logs:FilterLogEvents', 'logs:GetLogEvents'].sort(),
    )
    expect(logs.Resource).toEqual([LAB_LOG_ARN, `${LAB_LOG_ARN}:*`])
    expect(logs.Condition).toEqual({ StringEquals: { 'aws:RequestedRegion': 'ap-southeast-2' } })
    const logActions = [...allowActions(effective)].filter((a) => a.startsWith('logs:'))
    for (const a of logActions) expect(a, a).not.toMatch(/Put|Create|Delete(?!LogGroup)|Subscription|Resource|Destination|Export|Query|\*/)
  })

  it('every new Allow action is excluded from DenyEverythingElse, and no new Allow carries a wildcard action', () => {
    const notAction = new Set(toArray(sid('DenyEverythingElse').NotAction))
    for (const s of LAB_ALLOW_SIDS) {
      for (const a of toArray(sid(s).Action)) {
        expect(notAction.has(a), a).toBe(true)
        expect(a, a).not.toMatch(/\*/)
      }
    }
  })

  it('keeps every Lambda lab Allow inside Sydney, except the three global IAM statements', () => {
    const iamOnly = ['PassLabLambdaRole', 'ReadLabLambdaRole', 'ListRolesForPicker']
    for (const s of LAB_ALLOW_SIDS) {
      const region = sid(s).Condition?.StringEquals?.['aws:RequestedRegion']
      if (iamOnly.includes(s)) expect(region, s).toBeUndefined()
      else expect(region, s).toBe('ap-southeast-2')
      for (const arn of toArray(sid(s).Resource)) {
        if (arn === '*') continue
        expect(['ap-southeast-2', ''], `${s} ${arn}`).toContain(arn.split(':')[3])
        expect(arn.split(':')[4], `${s} ${arn}`).toBe(ACCOUNT)
      }
    }
  })
})

describe('trust policy document', () => {
  it('names only the Lambda role as principal and demands the fixed SourceIdentity', () => {
    const principals = new Set(trustPolicy.Statement.map((s) => s.Principal.AWS))
    expect([...principals]).toEqual([`arn:aws:iam::${ACCOUNT}:role/ai-workboard-lab-session-fn`])
    const source = trustPolicy.Statement.find((s) => s.Sid === 'LabSessionFunctionSourceIdentity')
    expect(source.Action).toBe('sts:SetSourceIdentity')
    expect(source.Condition.StringEquals['sts:SourceIdentity']).toBe('ai-workboard-bedrock-lab')
    expect('ai-workboard-bedrock-lab').toHaveLength(24)
  })

  it('wants the two tag keys, lab=bedrock-lab and a 32 character learner tag', () => {
    const cond = trustPolicy.Statement.find((s) => s.Sid === 'LabSessionFunctionTags').Condition
    expect(cond.StringEquals).toEqual({ 'aws:RequestTag/lab': 'bedrock-lab' })
    expect(cond.StringLike['aws:RequestTag/learner']).toHaveLength(32)
    expect(cond.Null).toEqual({ 'aws:RequestTag/learner': 'false', 'aws:RequestTag/lab': 'false' })
  })
})

describe('session policy', () => {
  it('the reference template equals the backend template builder (both model sets differ only in Haiku ARNs)', () => {
    expect(buildSessionPolicyTemplate({ accountId: ACCOUNT, modelSet: 'nova-haiku' })).toEqual(sessionTemplate)
  })

  it('has the placeholder exactly once, in the expiry Deny', () => {
    const text = JSON.stringify(sessionTemplate)
    expect(text.split(EXPIRES_AT_PLACEHOLDER)).toHaveLength(2)
    const deny = sessionTemplate.Statement.find((s) => s.Effect === 'Deny')
    expect(deny).toEqual({
      Effect: 'Deny',
      Action: '*',
      Resource: '*',
      Condition: { DateGreaterThan: { 'aws:CurrentTime': EXPIRES_AT_PLACEHOLDER } },
    })
  })

  it('replaces only the placeholder, with a YYYY-MM-DDTHH:MM:SSZ date', () => {
    const epoch = 1793710800 // 2026-11-03T13:00:00Z
    expect(formatExpiry(epoch)).toBe('2026-11-03T13:00:00Z')
    const built = buildSessionPolicy({ accountId: ACCOUNT, modelSet: 'nova-haiku', expiresAtEpoch: epoch })
    const expected = JSON.parse(JSON.stringify(sessionTemplate).replace(EXPIRES_AT_PLACEHOLDER, '2026-11-03T13:00:00Z'))
    expect(built).toEqual(expected)
    const builtDeny = built.Statement.find((s) => s.Effect === 'Deny')
    expect(builtDeny.Condition.DateGreaterThan['aws:CurrentTime']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  })

  it('stays far below the 2048 character plaintext limit', () => {
    const built = buildSessionPolicy({ accountId: ACCOUNT, modelSet: 'nova-haiku', expiresAtEpoch: 1793710800 })
    const text = minifySessionPolicy(built)
    expect(text.length).toBeLessThanOrEqual(MAX_SESSION_POLICY_CHARS)
    expect(text.length).toBeLessThan(2048)
  })

  it('has no Haiku ARN with ModelSet=nova', () => {
    const built = buildSessionPolicy({ accountId: ACCOUNT, modelSet: 'nova', expiresAtEpoch: 1793710800 })
    expect(built.Statement[0].Resource).toEqual(novaArns())
    expect(JSON.stringify(built)).not.toMatch(/haiku/i)
  })

  for (const modelSet of ['nova', 'nova-haiku']) {
    it(`only references ARNs the role policy allows (${modelSet})`, () => {
      const role = modelSet === 'nova' ? novaVariant(rolePolicy) : rolePolicy
      const roleArns = allowStatements(role)
        .filter((s) => toArray(s.Action).includes('bedrock:InvokeModel'))
        .flatMap((s) => toArray(s.Resource))
      const notResource = statementBySid(role, 'DenyInvokeNotOnList').NotResource
      for (const arn of sessionInvokeResources({ accountId: ACCOUNT, modelSet })) {
        if (arn.includes('*')) {
          // A wildcard region still names exactly one model, and every role ARN it reaches is a Haiku backing ARN.
          const reached = roleArns.filter((r) => globMatch(arn, r))
          expect(reached.length, arn).toBeGreaterThan(0)
          expect(reached.every((r) => r.endsWith('foundation-model/anthropic.claude-haiku-5-5')), arn).toBe(true)
        } else {
          expect(roleArns, arn).toContain(arn)
        }
        // and the role's own deny-everything-else statement would not block it
        expect(notResource.some((allowed) => globMatch(allowed, arn) || globMatch(arn, allowed)), arn).toBe(true)
      }
    })
  }

  it('only names Bedrock, the SageMaker hub list, Marketplace view and the one Lambda lab statement', () => {
    const allows = sessionTemplate.Statement.filter((x) => x.Effect === 'Allow')
    expect(allows).toHaveLength(3)
    for (const s of allows.slice(0, 2)) {
      for (const a of toArray(s.Action)) expect(a, a).toMatch(/^(bedrock:|sagemaker:ListHubContents$|aws-marketplace:ViewSubscriptions$)/)
    }
    expect(allows[2]).toEqual({ Effect: 'Allow', Action: LAB_SESSION_ACTIONS, Resource: '*' })
    expect(JSON.stringify(sessionTemplate)).not.toMatch(/Condition":\{"String/)
  })

  it('the Lambda lab statement can never reach an IAM write, in the role policy or by wildcard', () => {
    const iamPatterns = LAB_SESSION_ACTIONS.filter((a) => a.startsWith('iam:'))
    expect(iamPatterns.sort()).toEqual(
      ['iam:GetRole', 'iam:GetRolePolicy', 'iam:ListAttachedRolePolicies', 'iam:ListRole*', 'iam:ListRoles', 'iam:PassRole'].sort(),
    )
    for (const pattern of iamPatterns) {
      for (const write of IAM_WRITE_ACTIONS) expect(globMatch(pattern, write), `${pattern} reaches ${write}`).toBe(false)
    }
    // No session action sits outside the services the role policy allows, and each pattern reaches at least one
    // action the role policy allows (the session policy only narrows; it must not name dead permissions).
    const roleActions = [...allowActions(effective)]
    for (const pattern of LAB_SESSION_ACTIONS) {
      expect(roleActions.some((a) => globMatch(pattern, a)), pattern).toBe(true)
    }
  })

  it('stays under the backend cap with the Lambda statement in place (and far under 2048)', () => {
    const text = JSON.stringify(sessionTemplate).replace(EXPIRES_AT_PLACEHOLDER, '2026-11-03T13:00:00Z')
    expect(text.length).toBeLessThanOrEqual(MAX_SESSION_POLICY_CHARS)
    expect(text.length).toBeLessThan(2048)
  })

  it('never lets a learner reach an action the role policy has no Allow for (service level)', () => {
    const roleServices = new Set([...allowActions(effective)].map((a) => a.split(':')[0]))
    for (const s of sessionTemplate.Statement.filter((x) => x.Effect === 'Allow')) {
      for (const a of toArray(s.Action)) expect(roleServices.has(a.split(':')[0]), a).toBe(true)
    }
  })
})
