// @vitest-environment node
// Offline checks of the firewall template (infra/site-waf.yaml) and how infra/site.yaml uses it. Nothing here calls AWS.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const waf = loadTemplate(new URL('../site-waf.yaml', import.meta.url))
const site = loadTemplate(new URL('../site.yaml', import.meta.url))
const acl = waf.Resources.SiteWebAcl.Properties

describe('site-waf.yaml', () => {
  it('is a CloudFront-scope web ACL that allows by default and blocks only what a rate rule catches', () => {
    expect(waf.Resources.SiteWebAcl.Type).toBe('AWS::WAFv2::WebACL')
    expect(acl.Scope).toBe('CLOUDFRONT')
    expect(acl.DefaultAction).toEqual({ Allow: {} })
    expect(acl.VisibilityConfig).toMatchObject({ SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true })
    expect(Object.keys(waf.Resources)).toEqual(['SiteWebAcl'])
  })

  it('rate-limits the video pass path harder than the site, each per IP over five minutes, answering 429', () => {
    const [pass, lab, everything] = acl.Rules
    expect(acl.Rules.map((r) => r.Priority)).toEqual([0, 1, 2])
    expect(lab.Statement.RateBasedStatement.Limit).toEqual({ Ref: 'LabApiRateLimit' })
    expect(lab.Statement.RateBasedStatement.ScopeDownStatement.ByteMatchStatement).toMatchObject({
      SearchString: '/lab/',
      PositionalConstraint: 'STARTS_WITH',
      FieldToMatch: { UriPath: {} },
    })
    for (const rule of acl.Rules) {
      expect(rule.Action).toEqual({ Block: { CustomResponse: { ResponseCode: 429 } } })
      expect(rule.Statement.RateBasedStatement).toMatchObject({ AggregateKeyType: 'IP', EvaluationWindowSec: 300 })
      expect(rule.VisibilityConfig).toMatchObject({ SampledRequestsEnabled: true, CloudWatchMetricsEnabled: true })
    }
    expect(pass.Statement.RateBasedStatement.Limit).toEqual({ Ref: 'VideoAccessRateLimit' })
    expect(pass.Statement.RateBasedStatement.ScopeDownStatement.ByteMatchStatement).toMatchObject({
      SearchString: '/video-access',
      PositionalConstraint: 'STARTS_WITH',
      FieldToMatch: { UriPath: {} },
    })
    expect(everything.Statement.RateBasedStatement.Limit).toEqual({ Ref: 'SiteRateLimit' })
    expect(everything.Statement.RateBasedStatement.ScopeDownStatement).toBeUndefined()
    expect(waf.Parameters.VideoAccessRateLimit.Default).toBeLessThan(waf.Parameters.SiteRateLimit.Default)
  })

  it('keeps the limits well above what a real learner does, so it never blocks normal use', () => {
    // One pass about every 36 minutes (a renewal at 60% of a one hour pass): even a retry storm is far below this.
    expect(waf.Parameters.VideoAccessRateLimit.Default).toBeGreaterThanOrEqual(50)
    // A page load is about 40 requests: a classroom of 30 loading at once still fits.
    expect(waf.Parameters.SiteRateLimit.Default).toBeGreaterThanOrEqual(30 * 40)
    for (const name of ['VideoAccessRateLimit', 'SiteRateLimit']) expect(waf.Parameters[name].MinValue).toBeGreaterThanOrEqual(10)
  })

  it('has a command-line way to create the same ACL, with rules identical to the template at its defaults', () => {
    const defaults = Object.fromEntries(Object.entries(waf.Parameters).map(([k, v]) => [k, v.Default]))
    const resolve = (n) =>
      Array.isArray(n)
        ? n.map(resolve)
        : n && typeof n === 'object'
          ? 'Ref' in n
            ? defaults[n.Ref]
            : Object.fromEntries(Object.entries(n).map(([k, v]) => [k, resolve(v)]))
          : n
    const rules = JSON.parse(readFileSync(new URL('../site-waf-rules.json', import.meta.url), 'utf8'))
    expect(rules).toEqual(resolve(acl.Rules))
    const script = readFileSync(new URL('../../scripts/release/create_site_waf.sh', import.meta.url), 'utf8')
    expect(script).toContain('--scope CLOUDFRONT')
    expect(script).toContain('REGION=us-east-1')
    expect(script).toContain('site-waf-rules.json')
    expect(script).toContain('--dry-run')
    // It never creates a second ACL with the same name, and the name matches the template's.
    expect(script).toContain('already exists')
    expect(script).toContain('NAME="ai-workboard-${ACCOUNT}-site"')
    expect(JSON.stringify(acl.Name)).toContain('ai-workboard-')
  })

  it('hands the ARN to the site template, which attaches it only when one is given', () => {
    expect(waf.Outputs.WebAclArn.Value).toEqual({ 'Fn::GetAtt': ['SiteWebAcl', 'Arn'] })
    expect(site.Parameters.WebAclArn.Default).toBe('')
    expect(site.Conditions.HasWebAcl).toEqual({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'WebAclArn' }, ''] }] })
    expect(site.Resources.SiteDistribution.Properties.DistributionConfig.WebACLId).toEqual({
      'Fn::If': ['HasWebAcl', { Ref: 'WebAclArn' }, { Ref: 'AWS::NoValue' }],
    })
    const valid = new RegExp(site.Parameters.WebAclArn.AllowedPattern)
    expect(valid.test('')).toBe(true)
    expect(valid.test('arn:aws:wafv2:us-east-1:123456789012:global/webacl/ai-workboard-123456789012-site/a1b2c3d4-e5f6-7890-abcd-ef1234567890')).toBe(true)
    expect(valid.test('arn:aws:wafv2:ap-southeast-2:123456789012:regional/webacl/x/a1b2')).toBe(false)
    expect(valid.test('not an arn')).toBe(false)
  })
})
