// @vitest-environment node
// Offline checks of the edge routing function in infra/site.yaml (RouteFunction). Nothing here calls AWS.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const site = loadTemplate(new URL('../site.yaml', import.meta.url))
const fnResource = site.Resources.RouteFunction.Properties
// The function body is plain JavaScript in the template (with the two host names filled in by Fn::Sub): run it as
// CloudFront would.
const source = fnResource.FunctionCode['Fn::Sub']
const build = (apex = '', www = '') =>
  new Function(`${source.replaceAll('${ApexDomainName}', apex).replaceAll('${DomainName}', www)}\nreturn handler`)()
const handler = build() // no apex domain: the page and 404 rules only
const run = (uri) => handler({ request: { uri, method: 'GET', headers: {} } })

describe('RouteFunction', () => {
  it('is attached to the default behaviour at viewer-request, and only there', () => {
    const dist = site.Resources.SiteDistribution.Properties.DistributionConfig
    expect(dist.DefaultCacheBehavior.FunctionAssociations).toEqual([
      { EventType: 'viewer-request', FunctionARN: { 'Fn::GetAtt': ['RouteFunction', 'FunctionARN'] } },
    ])
    expect(fnResource.AutoPublish).toBe(true)
    expect(fnResource.FunctionConfig.Runtime).toBe('cloudfront-js-2.0')
    // The locked video path and the pass API keep their own behaviours, untouched by the function.
    const behaviours = dist.CacheBehaviors['Fn::If'][1]
    for (const b of behaviours) expect(b.FunctionAssociations).toBeUndefined()
  })

  it('serves the app (index.html) for every known page address', () => {
    for (const uri of ['/course', '/course/', '/learn/1', '/learn/5', '/labs', '/labs/bedrock-lab', '/quiz/episode-1',
      '/quiz/final', '/certificate', '/login', '/register', '/auth/callback', '/dashboard']) {
      expect(run(uri).uri, uri).toBe('/index.html')
    }
  })

  it('leaves the home page and every real file alone', () => {
    expect(run('/').uri).toBe('/')
    for (const uri of ['/index.html', '/assets/index-abc123.js', '/assets/style.css', '/favicon.svg', '/robots.txt',
      '/sitemap.xml', '/404.html', '/media/hero.mp4', '/videos/e01/en.mp4', '/learn/captions/en.vtt',
      // A file name that does not exist also goes to S3, which says "missing"; the error rules below make that a 404.
      '/.env', '/missing-file.js']) {
      expect(run(uri).uri, uri).toBe(uri)
    }
  })

  it('answers any other address with a real 404, a plain page and no caching', () => {
    for (const uri of ['/qa-nonexistent-page', '/wp-admin', '/admin/login', '/constructor', '/__proto__', '/learnx']) {
      const res = run(uri)
      expect(res.statusCode, uri).toBe(404)
      expect(res.statusDescription).toBe('Not Found')
      expect(res.headers['content-type'].value).toContain('text/html')
      expect(res.headers['cache-control'].value).toBe('no-store')
      expect(res.body).toContain('Page not found')
      expect(res.body).toContain('noindex')
      expect(res.body).not.toMatch(/<script/i)
    }
  })

  it('knows exactly the pages the app router has (adding a route without adding it here fails)', () => {
    const routes = readFileSync(new URL('../../src/routes.tsx', import.meta.url), 'utf8')
    const first = new Set(
      [...routes.matchAll(/path:\s*'(\/[^']*)'/g)].map((m) => m[1].split('/')[1]).filter((s) => s !== '' && s !== '*'),
    )
    expect(first.size).toBeGreaterThan(5)
    for (const segment of first) expect(run(`/${segment}`).uri, `/${segment}`).toBe('/index.html')
    const listed = [...source.match(/var PAGES = \{([^}]*)\}/)[1].matchAll(/(\w+):\s*1/g)].map((m) => m[1])
    expect([...listed].sort()).toEqual([...first].sort())
  })

  describe('the bare domain', () => {
    const apexHandler = build('fdeinaws.com', 'www.fdeinaws.com')
    const at = (host, uri, querystring = {}) =>
      apexHandler({ request: { uri, method: 'GET', headers: { host: { value: host } }, querystring } })

    it('redirects to the www address over https with a 301, keeping the path and query string', () => {
      const home = at('fdeinaws.com', '/')
      expect(home.statusCode).toBe(301)
      expect(home.headers.location.value).toBe('https://www.fdeinaws.com/')
      expect(at('fdeinaws.com', '/learn/3').headers.location.value).toBe('https://www.fdeinaws.com/learn/3')
      expect(at('fdeinaws.com', '/course', { a: { value: '1' }, b: { value: '2' } }).headers.location.value).toBe(
        'https://www.fdeinaws.com/course?a=1&b=2',
      )
      expect(at('fdeinaws.com', '/x', { t: { value: '1', multiValue: [{ value: '1' }, { value: '2' }] } }).headers.location.value).toBe(
        'https://www.fdeinaws.com/x?t=1&t=2',
      )
      // The target is always https and always the www host, never taken from the request.
      expect(at('fdeinaws.com', '//evil.example/x').headers.location.value).toMatch(/^https:\/\/www\.fdeinaws\.com\//)
    })

    it('leaves the www address, the CloudFront address and every other host to the normal rules', () => {
      expect(at('www.fdeinaws.com', '/course').uri).toBe('/index.html')
      expect(at('www.fdeinaws.com', '/qa-missing').statusCode).toBe(404)
      expect(at('d2bc5nqm701msc.cloudfront.net', '/').uri).toBe('/')
    })

    it('does nothing about a bare domain until one is configured', () => {
      const off = build('', 'www.fdeinaws.com')
      expect(off({ request: { uri: '/', method: 'GET', headers: { host: { value: 'fdeinaws.com' } } } }).uri).toBe('/')
    })

    it('adds the apex as a second alias only when a domain, a certificate and the apex are all set', () => {
      expect(site.Conditions.HasApex).toEqual({
        'Fn::And': [
          { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'DomainName' }, ''] }] },
          { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'CertificateArn' }, ''] }] },
          { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'ApexDomainName' }, ''] }] },
        ],
      })
      const aliases = site.Resources.SiteDistribution.Properties.DistributionConfig.Aliases['Fn::If']
      expect(aliases[0]).toBe('HasAlias')
      expect(aliases[1]['Fn::If']).toEqual([
        'HasApex',
        [{ Ref: 'DomainName' }, { Ref: 'ApexDomainName' }],
        [{ Ref: 'DomainName' }],
      ])
      expect(site.Parameters.ApexDomainName.Default).toBe('')
      const valid = new RegExp(site.Parameters.ApexDomainName.AllowedPattern)
      expect(valid.test('fdeinaws.com')).toBe(true)
      expect(valid.test('')).toBe(true)
      expect(valid.test('https://fdeinaws.com')).toBe(false)
      expect(valid.test("a.com'; x")).toBe(false)
    })

    it('refuses an apex without the domain it redirects to, or without a certificate', () => {
      const rule = site.Rules.ApexNeedsTheDomain
      expect(rule.RuleCondition).toEqual({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'ApexDomainName' }, ''] }] })
      expect(rule.Assertions).toHaveLength(2)
    })
  })

  it('maps a missing file or a denied video to a real 404 with the static page', () => {
    const dist = site.Resources.SiteDistribution.Properties.DistributionConfig
    expect(dist.CustomErrorResponses.map((e) => [e.ErrorCode, e.ResponseCode, e.ResponsePagePath])).toEqual([
      [403, 404, '/404.html'],
      [404, 404, '/404.html'],
    ])
    expect(readFileSync(new URL('../../public/404.html', import.meta.url), 'utf8')).toContain('Page not found')
  })
})
