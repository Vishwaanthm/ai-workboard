// @vitest-environment node
// Offline checks of infra/bedrock-labs.yaml. They never call AWS: the template is parsed, its intrinsic
// functions are evaluated with sample parameters, and the results are compared with the reviewed documents
// in infra/policies. Run with: npx vitest run infra
import { readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LOG_FIELDS, buildLogRecord } from '../../backend/lab-session/src/logger.mjs'
import { PSEUDO, collectRefs, defaultParams, loadTemplate, resolve } from './cfn-schema.mjs'
import {
  HAIKU_SIDS,
  allowActions,
  allowStatements,
  novaVariant,
  readJson,
  statementBySid,
  toArray,
} from './policy-utils.mjs'

const TEMPLATE_PATH = new URL('../bedrock-labs.yaml', import.meta.url)
const template = loadTemplate(TEMPLATE_PATH)
const R = template.Resources

const REQUIRED = {
  UserPoolId: 'ap-southeast-2_AbCdEf123',
  UserPoolClientId: 'abcdefghij0123456789abcdef',
  SiteUrl: 'https://d2bc5nqm701msc.cloudfront.net/',
  AlertEmail: 'owner@example.com',
  AuditorPrincipalArn: 'arn:aws:iam::679289940597:user/owner',
  LambdaCodeBucket: 'ai-workboard-artifacts-679289940597',
  LambdaCodeKey: 'lab-session/lab-session.zip',
  MonthlyBudgetUsd: '50',
}
const paramsFor = (extra = {}) => ({ ...defaultParams(template), ...REQUIRED, ...extra })
const resolveWith = (node, extra) => resolve(template, node, paramsFor(extra))

const fullRolePolicy = readJson('infra/policies/learner-lab-role-policy.json')
const trustPolicy = readJson('infra/policies/learner-lab-trust-policy.json')
const learnerPolicyNode = R.LearnerLabRole.Properties.Policies[0].PolicyDocument
// The Lambda lab permissions are a separate managed policy attached to the learner role (inline size limit).
const lambdaPolicyNode = R.LearnerLambdaPolicy.Properties.PolicyDocument
const lambdaPolicyJson = readJson('infra/policies/learner-lab-lambda-policy.json')
const mergedPolicy = (inline) => ({ Version: '2012-10-17', Statement: [...inline.Statement, ...resolveWith(lambdaPolicyNode).Statement] })

const TAGS = { Project: 'ai-workboard', Component: 'bedrock-labs', ManagedBy: 'cloudformation' }

describe('template basics', () => {
  it('stays under the 1,048,576 byte CloudFormation limit for a template deployed from S3', () => {
    // Above 51,200 bytes the template must be deployed from S3 (TemplateURL or --s3-bucket), never passed inline.
    expect(statSync(TEMPLATE_PATH).size).toBeLessThan(1048576)
  })

  it('refuses any Region other than ap-southeast-2 with a Rule', () => {
    const assertion = template.Rules.RegionCheck.Assertions[0].Assert
    expect(assertion).toEqual({ 'Fn::Equals': [{ Ref: 'AWS::Region' }, 'ap-southeast-2'] })
  })

  it('has a folded Description and no Export blocks', () => {
    expect(template.Description).toMatch(/Bedrock console lab/)
    for (const out of Object.values(template.Outputs)) expect(out).not.toHaveProperty('Export')
  })

  it('declares exactly the outputs in the spec and none of them is a secret', () => {
    expect(Object.keys(template.Outputs).sort()).toEqual(
      [
        'AlertTopicArn',
        'ApiUrl',
        'ApiDomainTarget',
        'AuditorRoleArn',
        'LabLambdaExecRoleArn',
        'LearnerLabRoleArn',
        'SessionFunctionName',
        'UsageTableName',
      ].sort(),
    )
    // Values only: the descriptions may say "no credentials".
    const outputValues = JSON.stringify(Object.values(template.Outputs).map((o) => o.Value))
    expect(outputValues).not.toMatch(/secret|password|credential|token|SigninToken/i)
    expect(outputValues).not.toMatch(/Parameters|NoEcho/)
  })

  it('contains no access key, private key or password-like literal', () => {
    const text = readFileSync(TEMPLATE_PATH, 'utf8')
    expect(text).not.toMatch(/AKIA[0-9A-Z]{16}/)
    expect(text).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/)
    for (const def of Object.values(template.Parameters)) expect(def).not.toHaveProperty('NoEcho')
  })

  it('never configures Bedrock model invocation logging', () => {
    expect(Object.values(R).some((r) => /Bedrock/.test(r.Type))).toBe(false)
    const learner = resolveWith(learnerPolicyNode, { ModelSet: 'nova-haiku' })
    for (const s of allowStatements(learner)) {
      for (const a of toArray(s.Action)) expect(a).not.toMatch(/InvocationLogging/)
    }
  })

  it('uses no WAF resource (WAF cannot attach to an HTTP API)', () => {
    expect(Object.values(R).filter((r) => /WAF/i.test(r.Type))).toEqual([])
  })

  it('tags every taggable resource with Project, Component and ManagedBy', () => {
    const taggable = [
      'AWS::IAM::Role',
      'AWS::Lambda::Function',
      'AWS::DynamoDB::Table',
      'AWS::Logs::LogGroup',
      'AWS::SNS::Topic',
      'AWS::ApiGatewayV2::Api',
      'AWS::ApiGatewayV2::Stage',
      'AWS::CloudWatch::Alarm',
      'AWS::S3::Bucket',
      'AWS::CloudTrail::Trail',
    ]
    const checked = []
    for (const [name, res] of Object.entries(R)) {
      if (!taggable.includes(res.Type)) continue
      const tags = res.Properties.Tags
      const asMap = Array.isArray(tags) ? Object.fromEntries(tags.map((t) => [t.Key, t.Value])) : tags
      expect(asMap, name).toEqual(TAGS)
      checked.push(name)
    }
    expect(checked.length).toBeGreaterThanOrEqual(19)
  })
})

describe('parameters', () => {
  const required = Object.keys(REQUIRED)

  it('gives no default to the values that must be chosen', () => {
    for (const name of [...required, 'AlertEmail', 'AuditorPrincipalArn']) {
      expect(template.Parameters[name], name).not.toHaveProperty('Default')
    }
  })

  it('has every parameter in the spec', () => {
    expect(Object.keys(template.Parameters).sort()).toEqual(
      [
        'UserPoolId',
        'UserPoolClientId',
        'SiteUrl',
        'DevUrl',
        'ExtraSiteUrl',
        'AlertEmail',
        'AuditorPrincipalArn',
        'LambdaCodeBucket',
        'LambdaCodeKey',
        'MonthlyBudgetUsd',
        'ModelSet',
        'LabsEnabled',
        'MaxNewSessionsPerDay',
        'GlobalMaxSessionsPerDay',
        'MaxMintsPerSession',
        'MinSecondsBetweenMints',
        'RequireEmailVerified',
        'RequiredLearnerGroup',
        'ConsoleDestination',
        'FederationMethod',
        'AlertEventSources',
        'CreateTrail',
        'CreateBudget',
        'StopLabsAtBudget',
        'BudgetService',
        'CleanupEndedLabs',
        'LimitLabFunctions',
        'ApiDomainName',
        'ApiCertificateArn',
        'DisableDefaultApiEndpoint',
        'LabFunctionMaxMemoryMb',
        'LabFunctionMaxTimeoutSec',
        'LabFunctionMaxConcurrency',
        'LambdaReservedConcurrency',
        'LogRetentionDays',
      ].sort(),
    )
  })

  it('uses the documented defaults', () => {
    const d = defaultParams(template)
    expect(d).toMatchObject({
      ModelSet: 'nova',
      LabsEnabled: 'true',
      MaxNewSessionsPerDay: '5', // a per-learner limit, so one account cannot use up the shared daily capacity
      DevUrl: '', // localhost is not a trusted browser origin unless someone asks for it
      GlobalMaxSessionsPerDay: '150',
      MaxMintsPerSession: '10',
      MinSecondsBetweenMints: '10',
      RequireEmailVerified: 'true',
      RequiredLearnerGroup: 'lab-learners',
      CreateTrail: 'false',
      CreateBudget: 'true',
      LambdaReservedConcurrency: '-1',
      LogRetentionDays: '90',
      FederationMethod: 'POST',
      ConsoleDestination: 'https://ap-southeast-2.console.aws.amazon.com/bedrock/home?region=ap-southeast-2#/',
    })
    expect(d.AlertEventSources.split(',')).toEqual(
      [
        'bedrock',
        'iam',
        'sts',
        's3',
        'kms',
        'ec2',
        'lambda',
        'dynamodb',
        'cloudformation',
        'organizations',
        'secretsmanager',
        'ssm',
      ].map((s) => `${s}.amazonaws.com`),
    )
  })

  const PATTERN_CASES = {
    UserPoolId: [['ap-southeast-2_AbC123'], ['us-east-1_AbC123', 'ap-southeast-2_', 'ap-southeast-2_a-b']],
    UserPoolClientId: [['abcdefghij0123456789abcdef'], ['ABCDEFGHIJ0123456789ABCDEF', 'short', 'abc def']],
    SiteUrl: [['https://example.com/', 'https://x.github.io/ai-workboard/'], ['http://example.com/', 'https://example.com']],
    DevUrl: [['', 'http://localhost:5173/'], ['https://localhost:5173/', 'http://localhost:5173', 'http://example.com/']],
    ExtraSiteUrl: [['', 'https://x.github.io/ai-workboard/'], ['http://x.io/', 'https://x.io']],
    AlertEmail: [['a@b.co'], ['a@b', 'a b@c.co', 'plain']],
    AuditorPrincipalArn: [
      ['arn:aws:iam::679289940597:user/owner', 'arn:aws:iam::679289940597:role/ops/auditor'],
      ['arn:aws:iam::679289940597:root', 'arn:aws:s3:::bucket', '*'],
    ],
    LambdaCodeBucket: [['my-bucket-1'], ['A_bucket', 'x', '-bad-', 'bad..name!']],
    LambdaCodeKey: [['lab-session/lab-session.zip'], ['lab-session.tar', 'with space.zip', '']],
    ConsoleDestination: [
      ['https://ap-southeast-2.console.aws.amazon.com/bedrock/home?region=ap-southeast-2#/'],
      ['https://evil.example.com/', 'http://ap-southeast-2.console.aws.amazon.com/', 'https://console.aws.amazon.com.evil.com/'],
    ],
    AlertEventSources: [
      ['bedrock.amazonaws.com', 'bedrock.amazonaws.com,iam.amazonaws.com'],
      ['bedrock', 'bedrock.amazonaws.com, iam.amazonaws.com', 'bedrock.amazonaws.com,', 'evil.example.com'],
    ],
  }
  for (const [name, [good, bad]] of Object.entries(PATTERN_CASES)) {
    it(`pattern of ${name} accepts good and rejects bad values`, () => {
      const re = new RegExp(template.Parameters[name].AllowedPattern)
      for (const v of good) expect(re.test(v), `good ${v}`).toBe(true)
      for (const v of bad) expect(re.test(v), `bad ${v}`).toBe(false)
    })
  }

  it('limits numbers and choices', () => {
    expect(template.Parameters.ModelSet.AllowedValues).toEqual(['nova', 'nova-haiku'])
    expect(template.Parameters.LabsEnabled.AllowedValues).toEqual(['true', 'false'])
    expect(template.Parameters.MonthlyBudgetUsd.MinValue).toBeGreaterThanOrEqual(1)
    expect(template.Parameters.LambdaReservedConcurrency.MinValue).toBe(-1)
    expect(template.Parameters.FederationMethod.AllowedValues).toEqual(['POST', 'GET'])
  })

  it('every reference points at something that exists, and nothing is circular', () => {
    const names = new Set([...Object.keys(R), ...Object.keys(template.Parameters), ...Object.keys(PSEUDO), 'AWS::NoValue'])
    const graph = {}
    for (const [name, res] of Object.entries(R)) {
      const refs = [...collectRefs(res.Properties)].filter((r) => !r.startsWith('condition:'))
      const deps = new Set(refs)
      for (const d of toArray(res.DependsOn)) deps.add(d)
      for (const d of deps) expect(names.has(d), `${name} -> ${d}`).toBe(true)
      for (const c of [...collectRefs(res.Properties)].filter((r) => r.startsWith('condition:'))) {
        expect(template.Conditions, `${name} ${c}`).toHaveProperty(c.slice('condition:'.length))
      }
      graph[name] = [...deps].filter((d) => d in R)
    }
    const state = {}
    const visit = (n, path) => {
      if (state[n] === 2) return
      expect(state[n], `cycle ${[...path, n].join(' -> ')}`).not.toBe(1)
      state[n] = 1
      for (const d of graph[n]) visit(d, [...path, n])
      state[n] = 2
    }
    for (const n of Object.keys(graph)) visit(n, [])
  })
})

describe('LearnerLab role', () => {
  const role = R.LearnerLabRole.Properties

  it('has a fixed name, one-hour sessions and no managed policies', () => {
    expect(role.RoleName).toBe('ai-workboard-lab-learner')
    expect(role.MaxSessionDuration).toBe(3600)
    // exactly one managed policy: the Lambda lab one. Nothing AWS managed.
    expect(role.ManagedPolicyArns).toEqual([{ Ref: 'LearnerLambdaPolicy' }])
    expect(role.Policies).toHaveLength(1)
  })

  it('is created after the Lambda role so the trust principal exists', () => {
    expect(toArray(R.LearnerLabRole.DependsOn)).toContain('SessionFnRole')
  })

  it('trusts only the Lambda role, with the reviewed trust policy', () => {
    const resolved = resolveWith(role.AssumeRolePolicyDocument)
    expect(resolved).toEqual(trustPolicy)
    const fnRoleName = R.SessionFnRole.Properties.RoleName
    for (const s of resolved.Statement) {
      expect(s.Principal).toEqual({ AWS: `arn:aws:iam::${PSEUDO['AWS::AccountId']}:role/${fnRoleName}` })
    }
  })

  it('requires the fixed SourceIdentity and tag rules on AssumeRole', () => {
    const [assume, source, tags] = trustPolicy.Statement
    // AssumeRole and SetSourceIdentity are separate statements: AWS gives SetSourceIdentity no session name, so a
    // shared statement with a RoleSessionName condition never matches (AccessDenied on the first real run).
    expect(toArray(assume.Action)).toEqual(['sts:AssumeRole'])
    expect(assume.Condition.StringLike['sts:RoleSessionName']).toBe('lab-*')
    expect(JSON.stringify(assume.Condition)).not.toMatch(/SourceIdentity/)
    expect(toArray(source.Action)).toEqual(['sts:SetSourceIdentity'])
    expect(source.Condition.StringEquals['sts:SourceIdentity']).toBe('ai-workboard-bedrock-lab')
    expect(JSON.stringify(source.Condition)).not.toMatch(/RoleSessionName/)
    // The TagSession statement deliberately has no SourceIdentity condition (spec section 6.3).
    expect(JSON.stringify(tags)).not.toMatch(/SourceIdentity/)
    expect(tags.Condition['ForAllValues:StringEquals']['aws:TagKeys']).toEqual(['lab', 'learner'])
    expect(tags.Condition.StringLike['aws:RequestTag/learner']).toBe('?'.repeat(32))
  })

  it('ModelSet=nova-haiku resolves to exactly the reviewed role policy', () => {
    const resolved = resolveWith(learnerPolicyNode, { ModelSet: 'nova-haiku' })
    expect(resolved).toEqual(fullRolePolicy)
  })

  it('ModelSet=nova drops the Haiku statements and shrinks the invoke deny list', () => {
    const resolved = resolveWith(learnerPolicyNode, { ModelSet: 'nova' })
    expect(resolved).toEqual(novaVariant(fullRolePolicy))
    const sids = resolved.Statement.map((s) => s.Sid)
    for (const sid of HAIKU_SIDS) expect(sids).not.toContain(sid)
    expect(statementBySid(resolved, 'DenyInvokeNotOnList').NotResource).toEqual([
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-micro-v1:0',
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-lite-v1:0',
      'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-pro-v1:0',
    ])
    expect(JSON.stringify(resolved)).not.toMatch(/haiku/i)
  })

  it('a ModelSet switch drives the Lambda too, from the same parameter', () => {
    expect(template.Conditions.HasHaiku).toEqual({ 'Fn::Equals': [{ Ref: 'ModelSet' }, 'nova-haiku'] })
    expect(R.SessionFunction.Properties.Environment.Variables.LAB_MODEL_SET).toEqual({ Ref: 'ModelSet' })
  })

  for (const modelSet of ['nova', 'nova-haiku']) {
    describe(`policy with ModelSet=${modelSet}`, () => {
      const policy = resolveWith(learnerPolicyNode, { ModelSet: modelSet })
      const effective = mergedPolicy(policy)

      it('is small enough for an inline role policy (10,240 characters)', () => {
        expect(JSON.stringify(policy).length).toBeLessThan(10240)
      })

      it('has unique Sids and a final deny for every other action', () => {
        const sids = effective.Statement.map((s) => s.Sid)
        expect(new Set(sids).size).toBe(sids.length)
        expect(policy.Statement.at(-1).Sid).toBe('DenyEverythingElse')
      })

      it('DenyEverythingElse.NotAction equals the union of Allow actions', () => {
        const deny = statementBySid(policy, 'DenyEverythingElse')
        expect(deny.Effect).toBe('Deny')
        expect(deny.Resource).toBe('*')
        expect([...toArray(deny.NotAction)].sort()).toEqual([...allowActions(effective)].sort())
      })

      it('allows only Bedrock, the SageMaker hub list, Marketplace view and the Lambda lab services', () => {
        const services = new Set([...allowActions(effective)].map((a) => a.split(':')[0]))
        expect([...services].sort()).toEqual(['aws-marketplace', 'bedrock', 'cloudwatch', 'iam', 'lambda', 'logs', 'sagemaker'])
        for (const a of allowActions(effective)) expect(a).not.toMatch(/\*/)
        expect(allowActions(effective).has('sagemaker:ListHubContents')).toBe(true)
        expect(allowActions(effective).has('aws-marketplace:ViewSubscriptions')).toBe(true)
        const marketplace = [...allowActions(effective)].filter((a) => a.startsWith('aws-marketplace:'))
        expect(marketplace).toEqual(['aws-marketplace:ViewSubscriptions'])
      })

      it('allows none of the forbidden Bedrock features', () => {
        const forbidden =
          /Agent|KnowledgeBase|DataSource|Flow|Retrieve|ProvisionedModelThroughput$|Customization|ModelImportJob|CreateImportedModel|CopyJob|InvocationJob|Evaluation|CreateInferenceProfile|DeleteInferenceProfile|InvocationLogging|MarketplaceModelEndpoint$|CreateFoundationModelAgreement|PutUseCase|EnforcedGuardrail|AsyncInvoke|Bidirectional|CallWithBearerToken|UntagResource/
        for (const a of allowActions(effective)) {
          if (!a.startsWith('bedrock:')) continue
          if (/^bedrock:(List|Get)/.test(a)) {
            // read-only list actions kept for the console, but never creates, updates or deletes
            expect(a, a).not.toMatch(/Create|Update|Delete|Put|Start|Stop|Invoke/)
            expect(a, a).not.toMatch(/InvocationLogging/)
            continue
          }
          expect(a, a).not.toMatch(forbidden)
        }
        const allowText = JSON.stringify(allowStatements(effective))
        expect(allowText).not.toMatch(/GetModelInvocationLoggingConfiguration/)
      })

      it('denies the off-limits Bedrock features and Marketplace subscribe', () => {
        const deny = new Set(toArray(statementBySid(policy, 'DenyBedrockOffLimits').Action))
        for (const must of [
          'bedrock:*Agent*',
          'bedrock:*KnowledgeBase*',
          'bedrock:CreateProvisionedModelThroughput',
          'bedrock:CreateModelCustomizationJob',
          'bedrock:CreateModelImportJob',
          'bedrock:PutModelInvocationLoggingConfiguration',
          'bedrock:PutUseCaseForModelAccess',
          'bedrock:UntagResource',
          'aws-marketplace:Subscribe',
          'aws-marketplace:Unsubscribe',
        ]) {
          expect(deny.has(must), must).toBe(true)
        }
      })

      it('keeps every Allow inside ap-southeast-2', () => {
        // Statements without their own Region condition rely on a named Deny, listed here on purpose.
        // IAM is global, so the three IAM statements of the Lambda lab have no Region condition either; they are
        // limited by their resource (one role) and by the named Denies.
        const relyOnDeny = {
          ConsoleReadSageMakerHub: 'DenyOutsideSydney',
          MarketplaceViewOnly: 'DenyEverythingElse',
          PassLabLambdaRole: 'DenyPassRoleOtherThanLabExec',
          ReadLabLambdaRole: 'DenyIamWrite',
          ListRolesForPicker: 'DenyIamWrite',
        }
        for (const s of allowStatements(effective)) {
          const cond = s.Condition ?? {}
          const region = cond.StringEquals?.['aws:RequestedRegion']
          const viaProfile = cond.StringEquals?.['bedrock:InferenceProfileArn']
          const ok =
            region === 'ap-southeast-2' ||
            (region === 'unspecified' && typeof viaProfile === 'string') ||
            (region === undefined && typeof viaProfile === 'string') ||
            s.Sid in relyOnDeny
          expect(ok, s.Sid).toBe(true)
          for (const arn of toArray(s.Resource)) {
            if (arn === '*') continue
            const arnRegion = arn.split(':')[3]
            if (s.Sid === 'ConsoleReadSageMakerHub') continue
            expect(['ap-southeast-2', 'ap-southeast-4', ''], `${s.Sid} ${arn}`).toContain(arnRegion)
          }
        }
        for (const sid of Object.keys(relyOnDeny)) {
          expect(statementBySid(effective, sid), sid).toBeTruthy()
          expect(statementBySid(effective, relyOnDeny[sid]), relyOnDeny[sid]).toBeTruthy()
        }
        const outside = statementBySid(policy, 'DenyOutsideSydney')
        expect(outside.Condition.StringNotEquals['aws:RequestedRegion']).toEqual(['ap-southeast-2', 'unspecified'])
        // calls made through an approved inference profile are exempt, or the Melbourne leg of au.* would fail
        expect(outside.Condition.Null).toEqual({ 'bedrock:InferenceProfileArn': 'true' })
      })

      it("lets a learner create and use only guardrails tagged lab=bedrock-lab AND learner=<their own code>", () => {
        const OWN = '${aws:PrincipalTag/learner}'
        for (const sid of ['GuardrailCreateTagged', 'GuardrailTagOnCreate']) {
          const create = statementBySid(policy, sid)
          expect(create.Condition.StringEquals['aws:RequestTag/lab'], sid).toBe('bedrock-lab')
          expect(create.Condition.StringEquals['aws:RequestTag/learner'], sid).toBe(OWN)
          expect(create.Condition['ForAllValues:StringEquals']['aws:TagKeys'], sid).toEqual(['lab', 'learner'])
        }
        const use = statementBySid(policy, 'GuardrailUseTagged')
        expect(use.Condition.StringEquals['aws:ResourceTag/lab']).toBe('bedrock-lab')
        expect(use.Condition.StringEquals['aws:ResourceTag/learner']).toBe(OWN)
      })

      it("refuses to put a learner's own code on a guardrail that already carries another learner's code", () => {
        const deny = statementBySid(policy, 'DenyRetagOtherLearnersGuardrail')
        expect(deny).toMatchObject({ Effect: 'Deny', Action: 'bedrock:TagResource' })
        expect(deny.Condition).toEqual({
          Null: { 'aws:ResourceTag/learner': 'false' },
          StringNotEquals: { 'aws:ResourceTag/learner': '${aws:PrincipalTag/learner}' },
        })
      })

      it('refuses to retag a guardrail that carries another lab tag value', () => {
        const deny = statementBySid(policy, 'DenyRetagForeignGuardrail')
        expect(deny.Effect).toBe('Deny')
        expect(deny.Action).toBe('bedrock:TagResource')
        expect(deny.Condition).toEqual({
          Null: { 'aws:ResourceTag/lab': 'false' },
          StringNotEquals: { 'aws:ResourceTag/lab': 'bedrock-lab' },
        })
      })
    })
  }
})

describe('Lambda execution role', () => {
  const fn = R.SessionFnRole.Properties
  const statements = fn.Policies[0].PolicyDocument.Statement

  it('has the fixed name the trust policy names', () => {
    expect(fn.RoleName).toBe('ai-workboard-lab-session-fn')
    expect(fn.AssumeRolePolicyDocument.Statement[0].Principal).toEqual({ Service: 'lambda.amazonaws.com' })
  })

  it('is least privilege: no wildcard action, no managed policy, three scoped statements', () => {
    expect(fn).not.toHaveProperty('ManagedPolicyArns')
    expect(fn.Policies).toHaveLength(1)
    for (const s of statements) {
      expect(s.Effect).toBe('Allow')
      for (const a of toArray(s.Action)) expect(a).not.toMatch(/\*/)
      for (const r of toArray(s.Resource)) expect(r).not.toBe('*')
    }
    expect(statements).toHaveLength(3)
  })

  it('may assume only the LearnerLab role', () => {
    const resolved = resolveWith(statements[0])
    expect(resolved.Action.sort()).toEqual(['sts:AssumeRole', 'sts:SetSourceIdentity', 'sts:TagSession'])
    expect(resolved.Resource).toBe('arn:aws:iam::679289940597:role/ai-workboard-lab-learner')
  })

  it('may use only the usage table and its own log group', () => {
    const table = resolveWith(statements[1])
    expect(table.Action.sort()).toEqual([
      'dynamodb:DeleteItem',
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
    ])
    expect(table.Resource).toBe('GETATT:UsageTable.Arn')
    const logs = resolveWith(statements[2])
    expect(logs.Action.sort()).toEqual(['logs:CreateLogStream', 'logs:PutLogEvents'])
    expect(logs.Resource).toBe('GETATT:SessionFnLogGroup.Arn')
  })
})

describe('LearnerLambdaPolicy (managed policy of the Lambda lab)', () => {
  const props = R.LearnerLambdaPolicy.Properties

  it('is a customer managed policy with a fixed name, attached only to the learner role, no Roles property', () => {
    expect(R.LearnerLambdaPolicy.Type).toBe('AWS::IAM::ManagedPolicy')
    expect(props.ManagedPolicyName).toBe('ai-workboard-lab-learner-lambda')
    // attached from the role side (ManagedPolicyArns), so there is no second attachment to review
    expect(props).not.toHaveProperty('Roles')
    expect(props).not.toHaveProperty('Users')
    expect(props).not.toHaveProperty('Groups')
    expect(toArray(R.LearnerLabRole.Properties.ManagedPolicyArns)).toEqual([{ Ref: 'LearnerLambdaPolicy' }])
  })

  it('resolves to exactly the reviewed JSON document, whatever the ModelSet', () => {
    for (const modelSet of ['nova', 'nova-haiku']) {
      expect(resolveWith(lambdaPolicyNode, { ModelSet: modelSet })).toEqual(lambdaPolicyJson)
    }
  })

  it('fits the 6,144 character managed policy limit', () => {
    expect(JSON.stringify(resolveWith(lambdaPolicyNode)).length).toBeLessThan(6144)
  })

  it('has no Haiku or Bedrock statement: it is the Lambda lab only', () => {
    const text = JSON.stringify(resolveWith(lambdaPolicyNode))
    expect(text).not.toMatch(/haiku|anthropic/i)
    for (const a of allowActions(resolveWith(lambdaPolicyNode))) expect(a, a).toMatch(/^(lambda|iam|logs|cloudwatch):/)
  })

  it('every action it allows is in the inline DenyEverythingElse NotAction (an explicit deny in one policy beats an allow in another)', () => {
    for (const modelSet of ['nova', 'nova-haiku']) {
      const inline = resolveWith(learnerPolicyNode, { ModelSet: modelSet })
      const notAction = new Set(toArray(statementBySid(inline, 'DenyEverythingElse').NotAction))
      for (const a of allowActions(resolveWith(lambdaPolicyNode))) expect(notAction.has(a), a).toBe(true)
    }
  })
})

// The single pre-made execution role of the Bedrock-from-Lambda lab. Learners pick it and may pass only it.
describe('Lab Lambda execution role', () => {
  const exec = R.LabLambdaExecRole.Properties
  const statements = exec.Policies[0].PolicyDocument.Statement
  const NOVA = [
    'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-micro-v1:0',
    'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-lite-v1:0',
    'arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-pro-v1:0',
  ]

  it('is an IAM role with the fixed name the learner policy passes, tagged like the others', () => {
    expect(R.LabLambdaExecRole.Type).toBe('AWS::IAM::Role')
    expect(exec.RoleName).toBe('ai-workboard-lab-lambda-exec')
    expect(exec).not.toHaveProperty('ManagedPolicyArns')
    expect(exec).not.toHaveProperty('PermissionsBoundary')
    expect(exec.Policies).toHaveLength(1)
    const tags = Object.fromEntries(exec.Tags.map((t) => [t.Key, t.Value]))
    expect(tags).toEqual(TAGS)
  })

  it('can be assumed only by the Lambda service, from this account', () => {
    expect(exec.AssumeRolePolicyDocument.Statement).toHaveLength(1)
    const resolved = resolveWith(exec.AssumeRolePolicyDocument)
    expect(resolved.Statement[0]).toEqual({
      Effect: 'Allow',
      Principal: { Service: 'lambda.amazonaws.com' },
      Action: 'sts:AssumeRole',
      Condition: { StringEquals: { 'aws:SourceAccount': '679289940597' } },
    })
  })

  it('can only write logs of bedrock-demo-* functions and invoke the three Nova models', () => {
    expect(statements).toHaveLength(2)
    const [logs, invoke] = statements.map((s) => resolveWith(s))
    expect(logs.Effect).toBe('Allow')
    expect(logs.Action.sort()).toEqual(['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'])
    expect(logs.Resource).toEqual([
      'arn:aws:logs:ap-southeast-2:679289940597:log-group:/aws/lambda/bedrock-demo-*',
      'arn:aws:logs:ap-southeast-2:679289940597:log-group:/aws/lambda/bedrock-demo-*:*',
    ])
    expect(invoke.Effect).toBe('Allow')
    expect(invoke.Action.sort()).toEqual(['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'])
    expect(invoke.Resource).toEqual(NOVA)
    expect(JSON.stringify(invoke)).not.toMatch(/haiku|anthropic|inference-profile/i)
  })

  it('has no wildcard action, no iam or sts action and no "*" resource', () => {
    for (const s of statements) {
      expect(s.Effect).toBe('Allow')
      for (const a of toArray(s.Action)) {
        expect(a, a).not.toMatch(/\*/)
        expect(a, a).toMatch(/^(logs:(CreateLogGroup|CreateLogStream|PutLogEvents)|bedrock:InvokeModel(WithResponseStream)?)$/)
      }
      for (const r of toArray(s.Resource)) expect(JSON.stringify(r)).not.toBe('"*"')
    }
  })

  it('the Nova ARNs equal the ones the learner policy allows to invoke', () => {
    const invoke = resolveWith(statements[1])
    const learnerInvoke = statementBySid(fullRolePolicy, 'InvokeNovaOnDemand')
    expect(invoke.Resource).toEqual(learnerInvoke.Resource)
  })

  it('is the one role the learner policy lets a learner pass, and nothing else is passable', () => {
    const resolved = mergedPolicy(resolveWith(learnerPolicyNode, { ModelSet: 'nova-haiku' }))
    const roleArn = `arn:aws:iam::${PSEUDO['AWS::AccountId']}:role/${exec.RoleName}`
    expect(statementBySid(resolved, 'PassLabLambdaRole').Resource).toBe(roleArn)
    expect(statementBySid(resolved, 'PassLabLambdaRole').Condition).toEqual({
      StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' },
    })
    expect(statementBySid(resolved, 'DenyPassRoleOtherThanLabExec').NotResource).toBe(roleArn)
    expect(statementBySid(resolved, 'ReadLabLambdaRole').Resource).toBe(roleArn)
    // the role may not be passed to the learner role, the session function role or the auditor role
    for (const other of [
      R.LearnerLabRole.Properties.RoleName,
      R.SessionFnRole.Properties.RoleName,
      R.AuditorRole.Properties.RoleName,
    ]) {
      expect(roleArn.endsWith(`/${other}`)).toBe(false)
    }
  })

  it('exposes only its ARN as an output, and the learner policy never gains an IAM write', () => {
    expect(template.Outputs.LabLambdaExecRoleArn.Value).toEqual({ 'Fn::GetAtt': ['LabLambdaExecRole', 'Arn'] })
    for (const modelSet of ['nova', 'nova-haiku']) {
      const resolved = mergedPolicy(resolveWith(learnerPolicyNode, { ModelSet: modelSet }))
      for (const a of allowActions(resolved)) {
        expect(a, a).not.toMatch(/^iam:(Create|Put|Attach|Update|Delete|Detach|Tag|Untag|Add|Remove|Set)/)
      }
      expect(toArray(statementBySid(resolved, 'DenyIamWrite').Action)).toContain('iam:Create*')
    }
  })
})

describe('Auditor role', () => {
  const auditor = R.AuditorRole.Properties
  const statements = auditor.Policies[0].PolicyDocument.Statement

  it('is assumable only by the AuditorPrincipalArn parameter', () => {
    expect(auditor.RoleName).toBe('ai-workboard-lab-auditor')
    expect(auditor.MaxSessionDuration).toBe(3600)
    expect(auditor.AssumeRolePolicyDocument.Statement).toHaveLength(1)
    expect(auditor.AssumeRolePolicyDocument.Statement[0].Principal).toEqual({ AWS: { Ref: 'AuditorPrincipalArn' } })
    expect(auditor).not.toHaveProperty('ManagedPolicyArns')
  })

  it('can only read: no create, put, update, delete or invoke action', () => {
    for (const s of statements) {
      expect(s.Effect).toBe('Allow')
      for (const a of toArray(s.Action)) {
        expect(a, a).toMatch(
          /^(cloudtrail:LookupEvents|dynamodb:(GetItem|Query|Scan|DescribeTable)|logs:(GetLogEvents|FilterLogEvents|DescribeLogStreams|DescribeLogGroups|StartQuery|GetQueryResults)|cloudwatch:(DescribeAlarms|GetMetricData|ListMetrics)|iam:(GetRole|GetRolePolicy|ListRolePolicies)|bedrock:(ListGuardrails|GetGuardrail|ListFoundationModels)|budgets:ViewBudget|cognito-idp:(ListUsers|DescribeUserPool))$/,
        )
      }
    }
  })

  it('reads the usage table and the stack log groups only', () => {
    const resolved = statements.map((s) => resolveWith(s))
    expect(resolved.find((s) => s.Sid === 'ReadUsageTable').Resource).toBe('GETATT:UsageTable.Arn')
    expect(resolved.find((s) => s.Sid === 'ReadStackLogGroups').Resource.sort()).toEqual([
      'GETATT:ApiAccessLogGroup.Arn',
      'GETATT:AuditLogGroup.Arn',
      'GETATT:SessionFnLogGroup.Arn',
    ])
    expect(resolved.find((s) => s.Sid === 'ReadStackRoles').Resource).toEqual([
      'arn:aws:iam::679289940597:role/ai-workboard-lab-session-fn',
      'arn:aws:iam::679289940597:role/ai-workboard-lab-learner',
      'arn:aws:iam::679289940597:role/ai-workboard-lab-auditor',
    ])
    expect(resolved.find((s) => s.Sid === 'ReadUserPool').Resource).toBe(
      'arn:aws:cognito-idp:ap-southeast-2:679289940597:userpool/ap-southeast-2_AbCdEf123',
    )
  })
})

describe('usage table', () => {
  const table = R.UsageTable

  it('is on-demand, encrypted, expires rows by ttl and survives stack deletion', () => {
    expect(table.DeletionPolicy).toBe('Retain')
    expect(table.UpdateReplacePolicy).toBe('Retain')
    expect(table.Properties.BillingMode).toBe('PAY_PER_REQUEST')
    expect(table.Properties.TimeToLiveSpecification).toEqual({ AttributeName: 'ttl', Enabled: true })
    expect(table.Properties.SSESpecification).toEqual({ SSEEnabled: true })
    expect(table.Properties.KeySchema).toEqual([
      { AttributeName: 'pk', KeyType: 'HASH' },
      { AttributeName: 'sk', KeyType: 'RANGE' },
    ])
    expect(resolveWith(table.Properties.TableName)).toBe('ai-workboard-labs-usage')
  })
})

describe('Lambda function', () => {
  const fn = R.SessionFunction.Properties

  it('matches the spec settings', () => {
    expect(fn).toMatchObject({
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      Handler: 'index.handler',
      MemorySize: 256,
      Timeout: 15,
      Role: { 'Fn::GetAtt': ['SessionFnRole', 'Arn'] },
      Code: { S3Bucket: { Ref: 'LambdaCodeBucket' }, S3Key: { Ref: 'LambdaCodeKey' } },
    })
  })

  it('reserves concurrency only when asked', () => {
    expect(resolveWith(fn, { LambdaReservedConcurrency: '-1' })).not.toHaveProperty('ReservedConcurrentExecutions')
    expect(resolveWith(fn, { LambdaReservedConcurrency: '7' }).ReservedConcurrentExecutions).toBe('7')
  })

  it('passes exactly the documented settings, all non-secret', () => {
    const env = resolveWith(fn.Environment.Variables)
    expect(Object.keys(env).sort()).toEqual(
      [
        'ROLE_ARN',
        'TABLE_NAME',
        'USER_POOL_ID',
        'ACCOUNT_ID',
        'SITE_URL',
        'CONSOLE_DESTINATION',
        'LAB_MODEL_SET',
        'LABS_ENABLED',
        'MAX_NEW_SESSIONS_PER_DAY',
        'GLOBAL_MAX_SESSIONS_PER_DAY',
        'MAX_MINTS_PER_SESSION',
        'MIN_SECONDS_BETWEEN_MINTS',
        'REQUIRE_EMAIL_VERIFIED',
        'REQUIRED_GROUP',
        'FEDERATION_METHOD',
        'POLICY_VERSION',
      ].sort(),
    )
    expect(env).toMatchObject({
      ROLE_ARN: 'arn:aws:iam::679289940597:role/ai-workboard-lab-learner',
      ACCOUNT_ID: '679289940597',
      TABLE_NAME: 'REF:UsageTable',
      LAB_MODEL_SET: 'nova',
      LABS_ENABLED: 'true',
      MAX_NEW_SESSIONS_PER_DAY: '5',
      GLOBAL_MAX_SESSIONS_PER_DAY: '150',
      MAX_MINTS_PER_SESSION: '10',
      MIN_SECONDS_BETWEEN_MINTS: '10',
      REQUIRE_EMAIL_VERIFIED: 'true',
      REQUIRED_GROUP: 'lab-learners',
      FEDERATION_METHOD: 'POST',
    })
  })

  it('logs JSON lines to its own retained log group', () => {
    expect(fn.LoggingConfig).toEqual({ LogFormat: 'JSON', LogGroup: { Ref: 'SessionFnLogGroup' } })
    expect(R.SessionFnLogGroup.Properties.RetentionInDays).toEqual({ Ref: 'LogRetentionDays' })
  })
})

describe('HTTP API', () => {
  const api = R.HttpApi.Properties

  it('is an HTTP API with three JWT-protected routes (start POST, end DELETE, status GET) and throttling', () => {
    expect(api.ProtocolType).toBe('HTTP')
    const routes = {
      'POST /lab/session': R.Route.Properties,
      'DELETE /lab/session': R.EndRoute.Properties,
      'GET /lab/session': R.StatusRoute.Properties,
    }
    for (const [key, route] of Object.entries(routes)) {
      expect(route.RouteKey).toBe(key)
      expect(route.AuthorizationType).toBe('JWT')
      expect(route.AuthorizerId).toEqual({ Ref: 'JwtAuthorizer' })
    }
    expect(Object.values(R).filter((r) => r.Type === 'AWS::ApiGatewayV2::Route')).toHaveLength(3)
    const stage = R.Stage.Properties
    expect(stage.StageName).toBe('$default')
    expect(stage.AutoDeploy).toBe(true)
    for (const key of Object.keys(routes)) {
      expect(stage.RouteSettings[key]).toEqual({ ThrottlingRateLimit: 5, ThrottlingBurstLimit: 10 })
    }
    expect(toArray(R.Stage.DependsOn).sort()).toEqual(['EndRoute', 'Route', 'StatusRoute'])
  })

  it('lets API Gateway call the Lambda for each route and nothing else', () => {
    // Only the permissions that let API Gateway in (the guard's EventBridge permission is checked with the guard).
    const arns = Object.values(R)
      .filter((r) => r.Type === 'AWS::Lambda::Permission' && r.Properties.Principal === 'apigateway.amazonaws.com')
      .map((r) => JSON.stringify(r.Properties.SourceArn))
    expect(arns).toHaveLength(3)
    for (const verb of ['POST', 'DELETE', 'GET']) {
      expect(arns.some((a) => a.includes(`/*/${verb}/lab/session`)), verb).toBe(true)
    }
  })

  it('checks the Cognito ID token: issuer and audience come from parameters', () => {
    const auth = resolveWith(R.JwtAuthorizer.Properties)
    expect(auth.AuthorizerType).toBe('JWT')
    expect(auth.IdentitySource).toEqual(['$request.header.Authorization'])
    expect(auth.JwtConfiguration).toEqual({
      Issuer: 'https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_AbCdEf123',
      Audience: ['abcdefghij0123456789abcdef'],
    })
  })

  it('allows only the site origins, never a wildcard', () => {
    const cors = resolveWith(api.CorsConfiguration)
    // By default only the live site: localhost is allowed only when a development address is passed on purpose.
    expect(cors.AllowOrigins).toEqual(['https://d2bc5nqm701msc.cloudfront.net'])
    expect(resolveWith(api.CorsConfiguration, { DevUrl: 'http://localhost:5173/' }).AllowOrigins).toEqual([
      'https://d2bc5nqm701msc.cloudfront.net',
      'http://localhost:5173',
    ])
    expect(cors).toMatchObject({
      AllowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      AllowHeaders: ['authorization', 'content-type', 'idempotency-key'],
      MaxAge: 600,
      AllowCredentials: false,
    })
    const withExtra = resolveWith(api.CorsConfiguration, {
      ExtraSiteUrl: 'https://vishwaanthm.github.io/ai-workboard/',
      DevUrl: 'http://localhost:5173/',
    })
    expect(withExtra.AllowOrigins).toEqual([
      'https://d2bc5nqm701msc.cloudfront.net',
      'http://localhost:5173',
      'https://vishwaanthm.github.io',
    ])
    for (const origin of withExtra.AllowOrigins) {
      expect(origin).not.toMatch(/\*|\/$/)
      expect(new URL(origin).origin).toBe(origin)
    }
  })

  it('logs requests in a fixed format with no header or body', () => {
    const log = R.Stage.Properties.AccessLogSettings
    const format = JSON.parse(log.Format)
    expect(format.requestId).toBe('$context.requestId')
    const text = log.Format.toLowerCase()
    expect(text).not.toMatch(/authorization|requestbody|responsebody|\$input|header/)
    expect(Object.keys(format).sort()).toEqual(
      [
        'authorizerError',
        'integrationError',
        'integrationStatus',
        'requestId',
        'requestTime',
        'responseLength',
        'routeKey',
        'sourceIp',
        'status',
      ].sort(),
    )
  })

  it('lets only this API invoke the function, on the one route', () => {
    const perm = resolveWith(R.InvokePermission.Properties)
    expect(perm.Principal).toBe('apigateway.amazonaws.com')
    expect(perm.SourceArn).toBe('arn:aws:execute-api:ap-southeast-2:679289940597:REF:HttpApi/*/POST/lab/session')
  })

  it('returns the base address (no trailing slash) as ApiUrl', () => {
    expect(template.Outputs.ApiUrl.Value).toEqual({ 'Fn::GetAtt': ['HttpApi', 'ApiEndpoint'] })
  })
})

describe('alerts and monitoring', () => {
  it('has an email subscription on the alert topic', () => {
    expect(R.AlertTopic.Properties.Subscription).toEqual([{ Protocol: 'email', Endpoint: { Ref: 'AlertEmail' } }])
  })

  it('lets only this stack publish to the topic, and only over TLS', () => {
    const statements = R.AlertTopicPolicy.Properties.PolicyDocument.Statement
    const allow = statements.filter((s) => s.Effect === 'Allow')
    expect(allow.map((s) => s.Principal.Service).sort()).toEqual(['cloudwatch.amazonaws.com', 'events.amazonaws.com'])
    for (const s of allow) expect(s.Condition.ArnLike['aws:SourceArn']).toBeTruthy()
    expect(statements.find((s) => s.Effect === 'Deny').Condition).toEqual({ Bool: { 'aws:SecureTransport': 'false' } })
  })

  it('emails AccessDenied by LearnerLab sessions for the allow-listed services', () => {
    const rule = resolveWith(R.AccessDeniedRule.Properties)
    // plain ENABLED skips read-only management events (List, Get, Describe): the console makes dozens of those in
    // the background, so the email covers only denied writes and uses; the audit log rule keeps every denied call
    expect(rule.State).toBe('ENABLED')
    expect(resolveWith(R.AccessDeniedLogRule.Properties).State).toBe('ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS')
    const pattern = rule.EventPattern
    expect(pattern['detail-type']).toEqual(['AWS API Call via CloudTrail'])
    expect(pattern.detail.errorCode).toEqual([
      'AccessDenied',
      'AccessDeniedException',
      'Client.UnauthorizedOperation',
      'UnauthorizedOperation',
    ])
    expect(pattern.detail.userIdentity.sessionContext.sessionIssuer.arn).toEqual([
      'arn:aws:iam::679289940597:role/ai-workboard-lab-learner',
    ])
    expect(pattern.detail.eventSource).toEqual(paramsFor().AlertEventSources.split(','))
    expect(pattern.detail.eventSource).toContain('bedrock.amazonaws.com')
    // two console background calls that still mailed with State ENABLED are on an ignore list, nothing else is
    expect(pattern.detail.eventName).toEqual([{ 'anything-but': ['ListBuckets', 'Decrypt'] }])
    expect(resolveWith(R.AccessDeniedLogRule.Properties).EventPattern.detail).not.toHaveProperty('eventName')
    expect(rule.Targets).toHaveLength(1)
    expect(rule.Targets[0].Arn).toBe('REF:AlertTopic')
  })

  it('sends only five harmless fields in the alert text, never request parameters', () => {
    const transformer = R.AccessDeniedRule.Properties.Targets[0].InputTransformer
    expect(Object.keys(transformer.InputPathsMap).sort()).toEqual(['errorCode', 'eventName', 'eventSource', 'session', 'time'])
    for (const path of Object.values(transformer.InputPathsMap)) {
      expect(path).not.toMatch(/requestParameters|responseElements|additionalEventData/)
    }
    expect(transformer.InputTemplate).not.toMatch(/requestParameters/)
  })

  it('keeps every denied call in an audit log group without sending email', () => {
    const rule = resolveWith(R.AccessDeniedLogRule.Properties)
    expect(rule.EventPattern.detail).not.toHaveProperty('eventSource')
    expect(rule.Targets[0].Arn).toBe('GETATT:AuditLogGroup.Arn')
    expect(R.AuditLogGroup.Properties.RetentionInDays).toBe(30)
    expect(R.AuditLogGroup.Properties.LogGroupName).toEqual({ 'Fn::Sub': '/aws/events/${AWS::StackName}-lab-access-denied' })
    const policy = JSON.parse(resolveWith(R.AuditLogResourcePolicy.Properties.PolicyDocument))
    expect(policy.Statement[0].Resource).toBe('GETATT:AuditLogGroup.Arn')
  })

  it('has alarms for Lambda errors and throttles, API 5xx and 4xx, table throttling and the log filters', () => {
    const alarms = Object.values(R).filter((r) => r.Type === 'AWS::CloudWatch::Alarm')
    const metricNames = alarms.map((a) => a.Properties.MetricName ?? 'math:throttles')
    for (const need of [
      'Errors',
      'Throttles',
      '5xx',
      '4xx',
      'math:throttles',
      'CapacityReached',
      'LearnerLimitHits',
      'TokenUtilization',
    ]) {
      expect(metricNames, need).toContain(need)
    }
    for (const a of alarms) expect(a.Properties.AlarmActions).toEqual([{ Ref: 'AlertTopic' }])
    const token = R.TokenUtilizationAlarm.Properties
    expect(token.Threshold).toBe(60)
    expect(token.ComparisonOperator).toBe('GreaterThanThreshold')
    expect(R.Api4xxAlarm.Properties.Threshold).toBe(100)
  })

  it('filters the Lambda log on decision and tokenUtilization', () => {
    const filters = Object.values(R).filter((r) => r.Type === 'AWS::Logs::MetricFilter')
    const patterns = filters.map((f) => f.Properties.FilterPattern).join('\n')
    for (const word of ['capacity', 'daily_limit', 'too_many_links', 'tokenUtilization']) expect(patterns).toContain(word)
    for (const f of filters) expect(f.Properties.LogGroupName).toEqual({ Ref: 'SessionFnLogGroup' })
  })

  // The Lambda logs an OBJECT with console.log (backend/lab-session/index.mjs). With LogFormat JSON Lambda
  // nests it under `message`, so every filter path must start with $.message. and name a field the logger writes.
  it('reads the log fields at $.message.<field>, the shape the logger produces', () => {
    expect(R.SessionFunction.Properties.LoggingConfig.LogFormat).toBe('JSON')
    const filters = Object.values(R).filter((r) => r.Type === 'AWS::Logs::MetricFilter')
    expect(filters.length).toBeGreaterThanOrEqual(4)
    const logged = new Set(Object.keys(buildLogRecord({})))
    for (const name of LOG_FIELDS) expect(logged.has(name), name).toBe(true)
    for (const f of filters) {
      const paths = [
        ...f.Properties.FilterPattern.matchAll(/\$\.[\w.]+/g),
        ...f.Properties.MetricTransformations.flatMap((t) => (String(t.MetricValue).startsWith('$') ? [[t.MetricValue]] : [])),
      ].map((m) => m[0])
      expect(paths.length).toBeGreaterThan(0)
      for (const path of paths) {
        expect(path).toMatch(/^\$\.message\.\w+$/)
        expect(logged.has(path.slice('$.message.'.length)), path).toBe(true)
      }
    }
  })

  it('alarms on a failed rollback', () => {
    const filter = R.RollbackFailedMetricFilter.Properties
    expect(filter.FilterPattern).toBe('{ $.message.rollbackFailed = true }')
    expect(R.RollbackFailedAlarm.Properties.MetricName).toBe('RollbackFailed')
    expect(R.RollbackFailedAlarm.Properties.AlarmActions).toEqual([{ Ref: 'AlertTopic' }])
  })

  // ReadThrottleEvents and WriteThrottleEvents only publish data in periods with throttling. Without FILL, a
  // period with only one of them produces no datapoint for the sum and the alarm stays silent.
  it('fills missing throttle datapoints with 0 before adding them', () => {
    const expr = R.DynamoThrottleAlarm.Properties.Metrics.find((m) => m.Id === 'throttles').Expression
    expect(expr).toBe('FILL(reads, 0) + FILL(writes, 0)')
  })
})

describe('budget', () => {
  it('is optional, monthly, and mails at 50, 80, 100 percent actual and 100 percent forecast', () => {
    expect(template.Conditions.HasBudget).toEqual({ 'Fn::Equals': [{ Ref: 'CreateBudget' }, 'true'] })
    expect(R.MonthlyBudget.Condition).toBe('HasBudget')
    const props = resolveWith(R.MonthlyBudget.Properties)
    expect(props.Budget).toMatchObject({ BudgetType: 'COST', TimeUnit: 'MONTHLY', BudgetLimit: { Amount: '50', Unit: 'USD' } })
    expect(
      props.NotificationsWithSubscribers.map((n) => [n.Notification.NotificationType, n.Notification.Threshold]),
    ).toEqual([
      ['ACTUAL', 50],
      ['ACTUAL', 80],
      ['ACTUAL', 100],
      ['FORECASTED', 100],
    ])
    for (const n of props.NotificationsWithSubscribers) {
      expect(n.Subscribers).toEqual([{ SubscriptionType: 'EMAIL', Address: 'owner@example.com' }])
      expect(n.Notification.ThresholdType).toBe('PERCENTAGE')
    }
  })

  describe('the spending stop', () => {
    const stop = ['StopLabsPolicy', 'BudgetActionRole', 'StopLabsAction']

    it('is on by default, needs the budget, and can be switched off', () => {
      expect(defaultParams(template).StopLabsAtBudget).toBe('true')
      expect(template.Conditions.StopAtBudget).toEqual({
        'Fn::And': [
          { 'Fn::Equals': [{ Ref: 'CreateBudget' }, 'true'] },
          { 'Fn::Equals': [{ Ref: 'StopLabsAtBudget' }, 'true'] },
        ],
      })
      for (const name of stop) expect(R[name].Condition, name).toBe('StopAtBudget')
    })

    it('stops new lab sessions at 100 percent of actual spending, automatically, by denying the learner role to the session function', () => {
      const action = resolveWith(R.StopLabsAction.Properties)
      expect(action).toMatchObject({
        NotificationType: 'ACTUAL',
        ActionType: 'APPLY_IAM_POLICY',
        ActionThreshold: { Value: 100, Type: 'PERCENTAGE' },
        ApprovalModel: 'AUTOMATIC',
        Subscribers: [{ Type: 'EMAIL', Address: 'owner@example.com' }],
      })
      expect(R.StopLabsAction.Properties.BudgetName).toEqual({ Ref: 'MonthlyBudget' })
      // It acts on the session function's role, and never on the learner role itself.
      expect(action.Definition.IamActionDefinition.Roles).toEqual(['ai-workboard-lab-session-fn'])
      const policy = resolveWith(R.StopLabsPolicy.Properties).PolicyDocument.Statement
      expect(policy).toHaveLength(1)
      expect(policy[0]).toMatchObject({ Effect: 'Deny', Action: 'sts:AssumeRole' })
      expect(policy[0].Resource).toMatch(/:role\/ai-workboard-lab-learner$/)
    })

    it('gives Budgets only the right to attach and detach that one policy on that one role', () => {
      const role = resolveWith(R.BudgetActionRole.Properties)
      expect(role.AssumeRolePolicyDocument.Statement[0].Principal).toEqual({ Service: 'budgets.amazonaws.com' })
      expect(role.AssumeRolePolicyDocument.Statement[0].Condition.StringEquals['aws:SourceAccount']).toBeTruthy()
      const [grant] = role.Policies[0].PolicyDocument.Statement
      expect(grant.Action.sort()).toEqual(['iam:AttachRolePolicy', 'iam:DetachRolePolicy'])
      expect(grant.Resource).toMatch(/:role\/ai-workboard-lab-session-fn$/)
      expect(grant.Condition.ArnEquals['iam:PolicyARN']).toBe('REF:StopLabsPolicy')
    })
  })
})

describe('optional trail', () => {
  it('is off by default and every trail resource sits behind one condition', () => {
    expect(defaultParams(template).CreateTrail).toBe('false')
    expect(template.Conditions.HasTrail).toEqual({ 'Fn::Equals': [{ Ref: 'CreateTrail' }, 'true'] })
    for (const name of ['TrailBucket', 'TrailBucketPolicy', 'Trail']) expect(R[name].Condition, name).toBe('HasTrail')
    expect(R.TrailBucket.DeletionPolicy).toBe('Retain')
  })

  it('keeps the log bucket private, encrypted and TLS-only', () => {
    const bucket = R.TrailBucket.Properties
    expect(bucket.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    })
    expect(bucket.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm).toBe('AES256')
    const statements = R.TrailBucketPolicy.Properties.PolicyDocument.Statement
    for (const s of statements.filter((x) => x.Effect === 'Allow')) expect(s.Principal).toEqual({ Service: 'cloudtrail.amazonaws.com' })
    expect(statements.some((s) => s.Effect === 'Deny' && s.Condition.Bool['aws:SecureTransport'] === 'false')).toBe(true)
  })

  it('records global-service events and validates its files', () => {
    expect(R.Trail.Properties).toMatchObject({ IncludeGlobalServiceEvents: true, EnableLogFileValidation: true, IsLogging: true })
  })
})
