/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyPageMeta, INDEXABLE_PATHS, pageMeta, SITE_ORIGIN } from '@/lib/seo'

// The test setup turns CSS imports into empty modules, so the stylesheet is read straight from disk.
const stylesheet = () => readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

const files = import.meta.glob(['/index.html', '/public/robots.txt', '/public/sitemap.xml'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>
const read = (file: string) => files[`/${file}`] ?? ''

afterEach(() => {
  document.head.querySelectorAll('link[rel="canonical"], meta[name="robots"]').forEach((el) => el.remove())
})

describe('pageMeta', () => {
  it('lets search engines index the three public pages and gives each its own canonical address', () => {
    expect(pageMeta('/')).toEqual({ canonical: `${SITE_ORIGIN}/`, index: true })
    expect(pageMeta('/course')).toEqual({ canonical: `${SITE_ORIGIN}/course`, index: true })
    expect(pageMeta('/labs')).toEqual({ canonical: `${SITE_ORIGIN}/labs`, index: true })
  })

  it('treats a trailing slash as the same page', () => {
    expect(pageMeta('/course/')).toEqual({ canonical: `${SITE_ORIGIN}/course`, index: true })
  })

  it.each(['/login', '/register', '/dashboard', '/learn/e01', '/labs/bedrock-demo', '/quiz/e01', '/certificate', '/no/such/page'])(
    'keeps %s out of search results',
    (path) => {
      expect(pageMeta(path).index).toBe(false)
    },
  )
})

describe('applyPageMeta', () => {
  it('writes one canonical link and removes the robots tag on an indexable page', () => {
    applyPageMeta(document, '/course')
    const link = document.head.querySelectorAll('link[rel="canonical"]')
    expect(link).toHaveLength(1)
    expect(link[0]?.getAttribute('href')).toBe(`${SITE_ORIGIN}/course`)
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull()
  })

  it('adds noindex on a page that must not be listed, and takes it off again on the next public page', () => {
    applyPageMeta(document, '/definitely-missing')
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex')
    applyPageMeta(document, '/labs')
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull()
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1)
  })
})

describe('static search files', () => {
  it('sitemap.xml lists exactly the indexable pages, with absolute addresses', () => {
    const xml = read('public/sitemap.xml')
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    expect(locs.sort()).toEqual(INDEXABLE_PATHS.map((p) => `${SITE_ORIGIN}${p}`).sort())
  })

  it('robots.txt points at the sitemap and keeps crawlers out of signed-in pages', () => {
    const txt = read('public/robots.txt')
    expect(txt).toMatch(/^User-agent: \*$/m)
    expect(txt).toContain(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`)
    expect(txt).toMatch(/^Disallow: \/dashboard$/m)
    expect(txt).not.toMatch(/^Disallow: \/$/m)
  })

  it('index.html carries a description and share-card tags', () => {
    const html = read('index.html')
    expect(html).toMatch(/<meta\s+name="description"\s+content="[^"]{60,200}"/)
    expect(html).toContain('property="og:title"')
    expect(html).toContain('property="og:description"')
    expect(html).toContain('name="twitter:card"')
  })
})

describe('layout shift guard', () => {
  it('hides the footer while a page is still loading, so it cannot jump when the page replaces the skeleton', () => {
    expect(stylesheet()).toMatch(/main:has\(> \[aria-busy='true'\]\) ~ footer\s*\{[^}]*visibility:\s*hidden/)
  })
})
