/**
 * Bridge to the optional "ghost cursor" browser extension (prototype). The extension marks the page with
 * data-aiwb-ext when it is installed, and starts or ends a click-by-click guide when this site sends the
 * "aiwb:guide" event. Nothing is stored here and nothing goes over the network.
 */

/**
 * Where the guide may start: every console address in the lab's region contains it. The extension refuses to
 * start without it, so a bare "on" can never show the guide on every AWS page.
 */
export const GUIDE_SCOPE = 'ap-southeast-2'

/** The installed extension's version, or null when the extension is not installed (or the page predates it). */
export function extensionVersion(root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement): string | null {
  const value = root?.dataset?.aiwbExt
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * The lab parts that have a click-by-click guide in the extension, with the guide id the extension knows them by.
 * A part that is not listed here has no guide yet.
 */
export const GUIDED_PARTS = [
  { part: 'find-your-way', guide: 'e01', label: 'Part 1: Find your way (E01)' },
  { part: 'talk-to-a-model', guide: 'e02', label: 'Part 2: Talk to a model (E02)' },
  { part: 'build-a-guardrail', guide: 'e04', label: 'Part 3: Build a guardrail (E04)' },
  { part: 'call-from-code', guide: 'e05', label: 'Part 4: Call Bedrock from code (E05)' },
] as const

/**
 * Starts (true) or ends (false) the guided session. Send it just before the console tab opens. `guide` is the
 * extension's guide id (see GUIDED_PARTS); without it the extension runs its default guide.
 */
export function armGuide(on: boolean, target: Pick<Window, 'dispatchEvent'> = window, guide?: string): void {
  const detail = JSON.stringify(on ? { on: true, account: GUIDE_SCOPE, ...(guide ? { guide } : {}) } : { on: false })
  target.dispatchEvent(new CustomEvent('aiwb:guide', { detail }))
}
