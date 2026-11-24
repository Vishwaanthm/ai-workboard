/**
 * Search-engine basics for a single-page site: every route is served by the same index.html, so the canonical
 * address, the description and the "do not list this" flag are set from the browser once the page has rendered.
 */

/** The one public address of the site; the canonical links, sitemap.xml and the share image use it. */
export const SITE_ORIGIN = import.meta.env.VITE_SITE_URL?.trim().replace(/\/+$/, '') || 'https://www.fdeinaws.com'

/** The public pages that belong in search results (and in public/sitemap.xml). Everything else gets noindex. */
export const INDEXABLE_PATHS = ['/', '/course', '/labs'] as const

/** Shown for Home and for every page without its own text; index.html carries the same words for crawlers that do not run scripts. */
export const DEFAULT_DESCRIPTION =
  'Learn Amazon Bedrock hands-on: five video lessons (about 100 minutes in all) and guided labs in a real AWS console, made for beginners. A course from AI Workboard.'

/** The picture used when a link to the site is shared (public/og-image.png, 1200 by 630). */
export const OG_IMAGE_PATH = '/og-image.png'

const DESCRIPTIONS: Record<string, string> = {
  '/course':
    'Amazon Bedrock for Beginners: five video lessons on the console and model menu, chatting with a model, images and video, guardrails, and moving from console to code.',
  '/labs':
    'Guided hands-on labs for Amazon Bedrock for Beginners. Follow each step in a real AWS console and keep track of your progress.',
}

export type PageMeta = { canonical: string; index: boolean; description: string }

export function pageMeta(pathname: string): PageMeta {
  const path = (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname) || '/'
  return {
    canonical: `${SITE_ORIGIN}${path}`,
    index: (INDEXABLE_PATHS as readonly string[]).includes(path),
    description: DESCRIPTIONS[path] ?? DEFAULT_DESCRIPTION,
  }
}

function headElement(doc: Document, selector: string, tag: string, attrs: Record<string, string>): HTMLElement {
  let el = doc.head.querySelector<HTMLElement>(selector)
  if (!el) {
    el = doc.createElement(tag)
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
    doc.head.appendChild(el)
  }
  return el
}

/** Writes the canonical link and the page's description, and a robots noindex tag for any page that is not public. */
export function applyPageMeta(doc: Document, pathname: string): void {
  const { canonical, index, description } = pageMeta(pathname)
  headElement(doc, 'link[rel="canonical"]', 'link', { rel: 'canonical' }).setAttribute('href', canonical)
  doc.head.querySelector('meta[name="description"]')?.setAttribute('content', description)
  doc.head.querySelector('meta[property="og:description"]')?.setAttribute('content', description)
  const robots = doc.head.querySelector('meta[name="robots"]')
  if (index) robots?.remove()
  else headElement(doc, 'meta[name="robots"]', 'meta', { name: 'robots' }).setAttribute('content', 'noindex')
}
