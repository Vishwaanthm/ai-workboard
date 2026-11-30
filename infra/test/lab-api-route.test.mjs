// @vitest-environment node
// Offline checks of reaching the lab API through the site's CloudFront (infra/site.yaml and infra/bedrock-labs.yaml),
// so the firewall covers it. Nothing here calls AWS.
import { describe, expect, it } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const site = loadTemplate(new URL('../site.yaml', import.meta.url))
const labs = loadTemplate(new URL('../bedrock-labs.yaml', import.meta.url))
const dist = site.Resources.SiteDistribution.Properties.DistributionConfig
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad'
const ALL_VIEWER_EXCEPT_HOST = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'

/** The lab behaviour inside an `!If [HasLabApi, behaviour, NoValue]` list item. */
const labBehaviour = (item) => {
  expect(item['Fn::If'][0]).toBe('HasLabApi')
  expect(item['Fn::If'][2]).toEqual({ Ref: 'AWS::NoValue' })
  return item['Fn::If'][1]
}

describe('site.yaml: /lab/* to the lab API', () => {
  it('is off until a lab API host is given, and the host is checked', () => {
    expect(site.Parameters.LabApiDomain.Default).toBe('')
    expect(site.Conditions.HasLabApi).toEqual({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'LabApiDomain' }, ''] }] })
    const valid = new RegExp(site.Parameters.LabApiDomain.AllowedPattern)
    expect(valid.test('lab-api.fdeinaws.com')).toBe(true)
    expect(valid.test('')).toBe(true)
    expect(valid.test('https://lab-api.fdeinaws.com')).toBe(false)
    expect(valid.test('lab-api.fdeinaws.com/path')).toBe(false)
  })

  it('adds an https-only origin for that host', () => {
    const origin = dist.Origins.map((o) => o['Fn::If']?.[1]).find((o) => o?.Id === 'lab-api')
    expect(origin).toMatchObject({
      DomainName: { Ref: 'LabApiDomain' },
      CustomOriginConfig: { HTTPSPort: 443, OriginProtocolPolicy: 'https-only', OriginSSLProtocols: ['TLSv1.2'] },
    })
    expect(origin.CustomOriginConfig.OriginReadTimeout).toBeGreaterThanOrEqual(30)
  })

  it('forwards /lab/* with every method, the Authorization header and no caching, whether or not the videos are locked', () => {
    const [, locked, unlocked] = dist.CacheBehaviors['Fn::If']
    const fromLocked = labBehaviour(locked.at(-1))
    expect(unlocked).toHaveLength(1)
    const fromUnlocked = labBehaviour(unlocked[0])
    expect(fromUnlocked).toEqual(fromLocked)
    expect(fromLocked).toMatchObject({
      PathPattern: '/lab/*',
      TargetOriginId: 'lab-api',
      ViewerProtocolPolicy: 'https-only',
      CachePolicyId: CACHING_DISABLED,
      OriginRequestPolicyId: ALL_VIEWER_EXCEPT_HOST,
    })
    for (const method of ['GET', 'POST', 'DELETE', 'OPTIONS']) expect(fromLocked.AllowedMethods).toContain(method)
    // Nothing the learner sends to the lab API is ever cached, and it is not served by the page rewrite function.
    expect(fromLocked.CachedMethods).toEqual(['GET', 'HEAD'])
    expect(fromLocked.FunctionAssociations).toBeUndefined()
  })

  it('leaves the video lock behaviours exactly as they were', () => {
    const locked = dist.CacheBehaviors['Fn::If'][1]
    expect(locked.slice(0, 2).map((b) => b.PathPattern)).toEqual(['/videos/*', '/video-access*'])
    expect(locked).toHaveLength(3)
  })
})

describe('bedrock-labs.yaml: an own host name for the API', () => {
  const R = labs.Resources

  it('is off until both a host name and its certificate are given', () => {
    expect(labs.Parameters.ApiDomainName.Default).toBe('')
    expect(labs.Parameters.ApiCertificateArn.Default).toBe('')
    expect(labs.Conditions.UseApiDomain).toEqual({
      'Fn::And': [
        { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'ApiDomainName' }, ''] }] },
        { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'ApiCertificateArn' }, ''] }] },
      ],
    })
    const arn = new RegExp(labs.Parameters.ApiCertificateArn.AllowedPattern)
    expect(arn.test('arn:aws:acm:ap-southeast-2:123456789012:certificate/a1b2-c3d4')).toBe(true)
    expect(arn.test('arn:aws:acm:us-east-1:123456789012:certificate/a1b2-c3d4')).toBe(false) // API Gateway needs its own region
    expect(arn.test('')).toBe(true)
  })

  it('creates a regional TLS 1.2 domain and maps the API stage to it', () => {
    expect(R.ApiCustomDomain.Condition).toBe('UseApiDomain')
    expect(R.ApiCustomDomain.Properties.DomainNameConfigurations).toEqual([
      { CertificateArn: { Ref: 'ApiCertificateArn' }, EndpointType: 'REGIONAL', SecurityPolicy: 'TLS_1_2' },
    ])
    expect(R.ApiMapping.Condition).toBe('UseApiDomain')
    expect(R.ApiMapping.Properties).toMatchObject({ ApiId: { Ref: 'HttpApi' }, Stage: '$default' })
    expect(R.ApiMapping.DependsOn).toBe('Stage')
  })

  it('turns the public execute-api address off only as a deliberate last step', () => {
    expect(labs.Parameters.DisableDefaultApiEndpoint.Default).toBe('false')
    expect(labs.Conditions.TurnOffDefaultEndpoint['Fn::And']).toHaveLength(3)
    expect(JSON.stringify(labs.Conditions.TurnOffDefaultEndpoint)).toContain('"true"')
    expect(R.HttpApi.Properties.DisableExecuteApiEndpoint).toEqual({
      'Fn::If': ['TurnOffDefaultEndpoint', true, { Ref: 'AWS::NoValue' }],
    })
  })

  it('gives the DNS target as an output only when the domain exists', () => {
    expect(labs.Outputs.ApiDomainTarget.Condition).toBe('UseApiDomain')
    expect(labs.Outputs.ApiDomainTarget.Value).toEqual({ 'Fn::GetAtt': ['ApiCustomDomain', 'RegionalDomainName'] })
  })
})
