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
    expect(s.ContentSecurityPolicy.ContentSecurityPolicy).toContain("frame-ancestors 'none'")
    expect(s.ContentSecurityPolicy.ContentSecurityPolicy).toContain("object-src 'none'")
    const custom = Object.fromEntries(headers.CustomHeadersConfig.Items.map((i) => [i.Header, i.Value]))
    expect(custom['Permissions-Policy']).toMatch(/camera=\(\).*microphone=\(\).*geolocation=\(\)/)
    // The full policy is enforced (not report-only) and nothing is left in the report-only header.
    expect(custom['Content-Security-Policy-Report-Only']).toBeUndefined()
    const csp = s.ContentSecurityPolicy.ContentSecurityPolicy
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain('https://*.auth.ap-southeast-2.amazoncognito.com')
    expect(csp).toContain('https://*.execute-api.ap-southeast-2.amazonaws.com')
    expect(csp).toContain("script-src 'self';")
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|script-src[^;]*\*/)
    expect(csp).toContain("frame-ancestors 'none'")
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
})
