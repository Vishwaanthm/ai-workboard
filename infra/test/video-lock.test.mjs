// @vitest-environment node
// Offline checks of the video protection templates (infra/site.yaml and infra/video-access.yaml). Nothing here calls AWS.
import { describe, expect, it } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const site = loadTemplate(new URL('../site.yaml', import.meta.url))
const access = loadTemplate(new URL('../video-access.yaml', import.meta.url))
const dist = site.Resources.SiteDistribution.Properties.DistributionConfig
const behaviors = dist.CacheBehaviors['Fn::If'][1] // the list used when the lock is enabled
const headers = site.Resources.SecurityHeadersPolicy.Properties.ResponseHeadersPolicyConfig
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad'
const ALL_VIEWER_EXCEPT_HOST = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'

describe('site.yaml video lock', () => {
  it('fails closed: an enabled lock refuses an empty key group or API address', () => {
    expect(site.Parameters.VideoLock).toMatchObject({ Default: 'enabled', AllowedValues: ['enabled', 'disabled'] })
    const rule = site.Rules.VideoLockNeedsItsSettings
    expect(rule.RuleCondition).toEqual({ 'Fn::Equals': [{ Ref: 'VideoLock' }, 'enabled'] })
    const asserted = rule.Assertions.map((a) => JSON.stringify(a.Assert))
    expect(asserted.some((a) => a.includes('VideoKeyGroupId'))).toBe(true)
    expect(asserted.some((a) => a.includes('VideoApiDomain'))).toBe(true)
    expect(site.Conditions.HasVideoGate).toEqual({ 'Fn::Equals': [{ Ref: 'VideoLock' }, 'enabled'] })
  })

  it('/videos/* needs a signed pass from the key group and allows only reads', () => {
    const videos = behaviors.find((b) => b.PathPattern === '/videos/*')
    expect(videos.TrustedKeyGroups).toEqual([{ Ref: 'VideoKeyGroupId' }])
    expect(videos.AllowedMethods).toEqual(['GET', 'HEAD'])
    expect(videos.TargetOriginId).toBe('s3-ai-workboard')
    expect(videos.ViewerProtocolPolicy).toBe('redirect-to-https')
  })

  it('/video-access* reaches the pass API, is never cached, and forwards the Authorization header', () => {
    const pass = behaviors.find((b) => b.PathPattern === '/video-access*')
    expect(pass.TargetOriginId).toBe('video-access-api')
    expect(pass.CachePolicyId).toBe(CACHING_DISABLED)
    expect(pass.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST)
    expect(pass.AllowedMethods).toContain('POST')
  })

  it('sends framing, plugin, permission and content-security headers on every response', () => {
    const s = headers.SecurityHeadersConfig
    expect(s.FrameOptions.FrameOption).toBe('DENY')
    expect(s.ContentSecurityPolicy.ContentSecurityPolicy['Fn::Sub']).toContain("frame-ancestors 'none'")
    expect(s.ContentSecurityPolicy.ContentSecurityPolicy['Fn::Sub']).toContain("object-src 'none'")
    const custom = Object.fromEntries(headers.CustomHeadersConfig.Items.map((i) => [i.Header, i.Value]))
    expect(custom['Permissions-Policy']).toMatch(/camera=\(\).*microphone=\(\).*geolocation=\(\)/)
    // The full policy is enforced (not report-only) and nothing is left in the report-only header.
    expect(custom['Content-Security-Policy-Report-Only']).toBeUndefined()
    // The policy is a Fn::Sub: the two connect hosts are parameters, so the live site can pin the exact hosts.
    const csp = s.ContentSecurityPolicy.ContentSecurityPolicy['Fn::Sub']
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain('connect-src \'self\' ${CspCognitoSource} ${CspLabApiSource};')
    // Left at their defaults they allow any such host in the region, never a host outside it.
    expect(site.Parameters.CspCognitoSource.Default).toBe('https://*.auth.ap-southeast-2.amazoncognito.com')
    expect(site.Parameters.CspLabApiSource.Default).toBe('https://*.execute-api.ap-southeast-2.amazonaws.com')
    const pinned = (name, value) => new RegExp(site.Parameters[name].AllowedPattern).test(value)
    expect(pinned('CspCognitoSource', 'https://ai-workboard-fdeinaws.auth.ap-southeast-2.amazoncognito.com')).toBe(true)
    expect(pinned('CspCognitoSource', 'https://evil.example')).toBe(false)
    expect(pinned('CspCognitoSource', "https://x.auth.ap-southeast-2.amazoncognito.com; script-src *")).toBe(false)
    expect(pinned('CspLabApiSource', 'https://abc123.execute-api.ap-southeast-2.amazonaws.com')).toBe(true)
    expect(pinned('CspLabApiSource', 'https://abc123.execute-api.us-east-1.amazonaws.com')).toBe(false)
    expect(pinned('CspLabApiSource', "https://abc.execute-api.ap-southeast-2.amazonaws.com 'unsafe-inline'")).toBe(false)
    expect(custom['Cross-Origin-Opener-Policy']).toBe('same-origin')
    expect(custom['Cross-Origin-Resource-Policy']).toBe('same-site')
    expect(csp).toContain("script-src 'self';")
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|script-src[^;]*\*/)
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it('refuses every plain-http request to the site bucket', () => {
    const statements = site.Resources.SiteBucketPolicy.Properties.PolicyDocument.Statement
    const deny = statements.find((s) => s.Sid === 'DenyInsecureTransport')
    expect(deny).toMatchObject({ Effect: 'Deny', Principal: '*', Action: 's3:*' })
    expect(deny.Condition).toEqual({ Bool: { 'aws:SecureTransport': 'false' } })
    expect(deny.Resource).toHaveLength(2) // the bucket and everything in it
    // The CloudFront read is still the only allow.
    expect(statements.filter((s) => s.Effect === 'Allow').map((s) => s.Sid)).toEqual(['AllowCloudFrontRead'])
  })
})

describe('video-access.yaml', () => {
  const R = access.Resources

  it('signing a pass needs a Cognito sign-in, and only clearing one does not', () => {
    expect(R.PassRoute.Properties).toMatchObject({ RouteKey: 'POST /video-access', AuthorizationType: 'JWT' })
    expect(R.ClearRoute.Properties).toMatchObject({ RouteKey: 'POST /video-access/clear', AuthorizationType: 'NONE' })
    const routes = Object.values(R).filter((r) => r.Type === 'AWS::ApiGatewayV2::Route')
    expect(routes).toHaveLength(2) // no other route can reach the function
  })

  it('the learner group cannot be empty; letting everyone in is an explicit opt-in that defaults to false', () => {
    expect(access.Parameters.RequiredLearnerGroup.AllowedPattern).toContain('{1,128}')
    expect(access.Parameters.AllowEverySignedInLearner).toMatchObject({ Default: 'false', AllowedValues: ['false', 'true'] })
  })

  it('the function can read only its signing key and write only its own logs', () => {
    const statements = R.PassFunctionRole.Properties.Policies[0].PolicyDocument.Statement
    expect(statements.map((s) => s.Action)).toEqual([['logs:CreateLogStream', 'logs:PutLogEvents'], 'secretsmanager:GetSecretValue'])
    expect(JSON.stringify(statements)).not.toContain('"*"')
  })

  it('API Gateway may invoke the function only for the two routes', () => {
    const arns = Object.values(R)
      .filter((r) => r.Type === 'AWS::Lambda::Permission')
      .map((r) => JSON.stringify(r.Properties.SourceArn))
    expect(arns).toHaveLength(2)
    expect(arns.some((a) => a.endsWith('POST/video-access"}'))).toBe(true)
    expect(arns.some((a) => a.endsWith('POST/video-access/clear"}'))).toBe(true)
  })

  it('a pass lasts an hour by default', () => {
    expect(access.Parameters.PassLifetimeSeconds.Default).toBe(3600)
  })

  describe('signing-key rotation (two slots)', () => {
    const keyA = R.VideoPublicKey
    const keyB = R.VideoPublicKeyB
    const fn = R.PassFunction.Properties.Environment.Variables

    it('with the defaults slot A is the original key: same name and reference, so the live key is not touched', () => {
      expect(access.Parameters.KeyLabelA.Default).toBe('')
      expect(keyA.Properties.PublicKeyConfig.Name).toEqual({ 'Fn::Sub': '${AWS::StackName}-video-key${KeyLabelA}' })
      expect(keyA.Properties.PublicKeyConfig.CallerReference).toEqual({ 'Fn::Sub': '${AWS::StackName}-video-key-1${KeyLabelA}' })
      expect(keyA.Condition).toBe('HasKeyA')
      expect(access.Parameters.ActiveSlot).toMatchObject({ Default: 'A', AllowedValues: ['A', 'B'] })
      expect(access.Parameters.NextPublicKeyPem.Default).toBe('') // slot B is unused until a rotation starts
    })

    it('slot B has its own name and reference, and both keys sit in the key group when set', () => {
      expect(keyB.Condition).toBe('HasKeyB')
      expect(JSON.stringify(keyB.Properties.PublicKeyConfig.Name)).toContain('video-key-b')
      expect(JSON.stringify(keyB.Properties.PublicKeyConfig.CallerReference)).toContain('video-key-b')
      const items = R.VideoKeyGroup.Properties.KeyGroupConfig.Items
      expect(items).toEqual([
        { 'Fn::If': ['HasKeyA', { Ref: 'VideoPublicKey' }, { Ref: 'AWS::NoValue' }] },
        { 'Fn::If': ['HasKeyB', { Ref: 'VideoPublicKeyB' }, { Ref: 'AWS::NoValue' }] },
      ])
    })

    it('the active slot alone decides which key id and which secret the function signs with', () => {
      expect(access.Conditions.ActiveIsB).toEqual({ 'Fn::Equals': [{ Ref: 'ActiveSlot' }, 'B'] })
      expect(fn.KEY_PAIR_ID).toEqual({ 'Fn::If': ['ActiveIsB', { Ref: 'VideoPublicKeyB' }, { Ref: 'VideoPublicKey' }] })
      expect(fn.SECRET_ARN).toEqual({ 'Fn::If': ['ActiveIsB', { Ref: 'NextSigningKeySecretArn' }, { Ref: 'SigningKeySecretArn' }] })
    })

    it('the function can read exactly the two slot secrets and nothing else', () => {
      const read = R.PassFunctionRole.Properties.Policies[0].PolicyDocument.Statement.find((s) => s.Sid === 'ReadSigningKey')
      expect(read.Resource).toEqual([
        { 'Fn::If': ['HasKeyA', { Ref: 'SigningKeySecretArn' }, { Ref: 'AWS::NoValue' }] },
        { 'Fn::If': ['HasKeyB', { Ref: 'NextSigningKeySecretArn' }, { Ref: 'AWS::NoValue' }] },
      ])
    })

    it('fails closed when the update runs: the active slot must be complete and no slot may be half set', () => {
      expect(Object.keys(access.Rules).sort()).toEqual(['ActiveSlotIsComplete', 'SlotAIsNotHalfSet', 'SlotBIsNotHalfSet'])
      const active = JSON.stringify(access.Rules.ActiveSlotIsComplete.Assertions[0].Assert)
      for (const p of ['PublicKeyPem', 'SigningKeySecretArn', 'NextPublicKeyPem', 'NextSigningKeySecretArn']) expect(active).toContain(p)
    })

    it('the key labels can only be a dash and up to 12 lowercase letters or digits', () => {
      for (const p of ['KeyLabelA', 'KeyLabelB']) expect(access.Parameters[p].AllowedPattern).toBe('^(-[a-z0-9]{1,12})?$')
    })
  })
})
