/**
 * Search-engine basics for a single-page site: every route is served by the same index.html, so the canonical
 * address and the "do not list this" flag are set from the browser once the page has rendered.
 */

/** The one public address of the site; the canonical links and sitemap.xml use it. */
export const SITE_ORIGIN = import.meta.env.VITE_SITE_URL?.trim().replace(/\/+$/, '') || 'https://www.fdeinaws.com'

/** The public pages that belong in search results (and in public/sitemap.xml). Everything else gets noindex. */
export const INDEXABLE_PATHS = ['/', '/course', '/labs'] as const

export type PageMeta = { canonical: string; index: boolean }

export function pageMeta(pathname: string): PageMeta {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return { canonical: `${SITE_ORIGIN}${path || '/'}`, index: (INDEXABLE_PATHS as readonly string[]).includes(path || '/') }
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

/** Writes the canonical link, and a robots noindex tag for any page that is not public. */
export function applyPageMeta(doc: Document, pathname: string): void {
  const { canonical, index } = pageMeta(pathname)
  headElement(doc, 'link[rel="canonical"]', 'link', { rel: 'canonical' }).setAttribute('href', canonical)
  const robots = doc.head.querySelector('meta[name="robots"]')
  if (index) robots?.remove()
  else headElement(doc, 'meta[name="robots"]', 'meta', { name: 'robots' }).setAttribute('content', 'noindex')
}
