/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyPageMeta,
  DEFAULT_DESCRIPTION,
  INDEXABLE_PATHS,
  OG_IMAGE_PATH,
  pageMeta,
  SITE_ORIGIN,
} from '@/lib/seo'

// The test setup turns CSS imports into empty modules, so the stylesheet is read straight from disk.
const stylesheet = () => readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const publicFile = (name: string) => readFileSync(resolve(process.cwd(), 'public', name))

const files = import.meta.glob(['/index.html', '/public/robots.txt', '/public/sitemap.xml'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>
const read = (file: string) => files[`/${file}`] ?? ''
const head = (selector: string) => document.head.querySelector(selector)

beforeEach(() => {
  // The tags index.html ships with, which the page code then updates.
  document.head.innerHTML =
    `<meta name="description" content="${DEFAULT_DESCRIPTION}" />` +
    `<meta property="og:description" content="${DEFAULT_DESCRIPTION}" />`
})

afterEach(() => {
  document.head.innerHTML = ''
})

describe('pageMeta', () => {
  it('lets search engines index the three public pages and gives each its own canonical address', () => {
    expect(pageMeta('/')).toMatchObject({ canonical: `${SITE_ORIGIN}/`, index: true })
    expect(pageMeta('/course')).toMatchObject({ canonical: `${SITE_ORIGIN}/course`, index: true })
    expect(pageMeta('/labs')).toMatchObject({ canonical: `${SITE_ORIGIN}/labs`, index: true })
  })

  it('treats a trailing slash as the same page', () => {
    expect(pageMeta('/course/')).toMatchObject({ canonical: `${SITE_ORIGIN}/course`, index: true })
  })

  it.each(['/login', '/register', '/dashboard', '/learn/e01', '/labs/bedrock-demo', '/quiz/e01', '/certificate', '/no/such/page'])(
    'keeps %s out of search results',
    (path) => {
      expect(pageMeta(path).index).toBe(false)
    },
  )

  it('gives every public page its own description of a sensible length, and other pages the default', () => {
    const descriptions = INDEXABLE_PATHS.map((p) => pageMeta(p).description)
    expect(new Set(descriptions).size).toBe(INDEXABLE_PATHS.length)
    for (const d of descriptions) expect(d.length).toBeGreaterThanOrEqual(60)
    for (const d of descriptions) expect(d.length).toBeLessThanOrEqual(200)
    expect(pageMeta('/').description).toBe(DEFAULT_DESCRIPTION)
    expect(pageMeta('/login').description).toBe(DEFAULT_DESCRIPTION)
  })
})

describe('applyPageMeta', () => {
  it('writes one canonical link and removes the robots tag on an indexable page', () => {
    applyPageMeta(document, '/course')
    const link = document.head.querySelectorAll('link[rel="canonical"]')
    expect(link).toHaveLength(1)
    expect(link[0]?.getAttribute('href')).toBe(`${SITE_ORIGIN}/course`)
    expect(head('meta[name="robots"]')).toBeNull()
  })

  it('adds noindex on a page that must not be listed, and takes it off again on the next public page', () => {
    applyPageMeta(document, '/definitely-missing')
    expect(head('meta[name="robots"]')?.getAttribute('content')).toBe('noindex')
    applyPageMeta(document, '/labs')
    expect(head('meta[name="robots"]')).toBeNull()
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1)
  })

  it('swaps the description and the share-card description with the page, and restores the default after', () => {
    applyPageMeta(document, '/course')
    const course = pageMeta('/course').description
    expect(course).not.toBe(DEFAULT_DESCRIPTION)
    expect(head('meta[name="description"]')?.getAttribute('content')).toBe(course)
    expect(head('meta[property="og:description"]')?.getAttribute('content')).toBe(course)
    applyPageMeta(document, '/login')
    expect(head('meta[name="description"]')?.getAttribute('content')).toBe(DEFAULT_DESCRIPTION)
    expect(head('meta[property="og:description"]')?.getAttribute('content')).toBe(DEFAULT_DESCRIPTION)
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

  it('index.html carries the default description and the share-card tags, in step with the code', () => {
    const html = read('index.html')
    expect(html).toContain(`name="description"\n      content="${DEFAULT_DESCRIPTION}"`)
    expect(html).toContain('property="og:title"')
    expect(html).toContain(`property="og:description"\n      content="${DEFAULT_DESCRIPTION}"`)
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
    expect(html).toContain(`property="og:image" content="${SITE_ORIGIN}${OG_IMAGE_PATH}"`)
    expect(html).toContain(`name="twitter:image" content="${SITE_ORIGIN}${OG_IMAGE_PATH}"`)
    expect(html).toMatch(/property="og:image:alt" content="[^"]{20,}"/)
  })

  it('the share image is a 1200 by 630 PNG of a sensible size', () => {
    const png = publicFile(OG_IMAGE_PATH.slice(1))
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(png.readUInt32BE(16)).toBe(1200)
    expect(png.readUInt32BE(20)).toBe(630)
    expect(png.length).toBeLessThan(600 * 1024)
  })
})

describe('layout shift guard', () => {
  it('hides the footer while a page is still loading, so it cannot jump when the page replaces the skeleton', () => {
    expect(stylesheet()).toMatch(/main:has\(> \[aria-busy='true'\]\) ~ footer\s*\{[^}]*visibility:\s*hidden/)
  })
})
