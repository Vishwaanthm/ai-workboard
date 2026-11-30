// @vitest-environment node
// Offline checks of the edge routing function in infra/site.yaml (RouteFunction). Nothing here calls AWS.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const site = loadTemplate(new URL('../site.yaml', import.meta.url))
const fnResource = site.Resources.RouteFunction.Properties
// The function body is plain JavaScript in the template: run it as CloudFront would.
const handler = new Function(`${fnResource.FunctionCode}\nreturn handler`)()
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
    const listed = [...fnResource.FunctionCode.match(/var PAGES = \{([^}]*)\}/)[1].matchAll(/(\w+):\s*1/g)].map((m) => m[1])
    expect([...listed].sort()).toEqual([...first].sort())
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
