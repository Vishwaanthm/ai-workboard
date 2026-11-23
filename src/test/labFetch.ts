import { vi } from 'vitest'

/**
 * Stands in for fetch in the lab panel tests. The panel asks the server once whether a lab is already running
 * (GET /lab/session). That call gets "none running" here and is not counted by the mock, so a test's assertions
 * about start and end requests keep meaning what they say.
 */
export function stubLabFetch<T extends (url: string, init: RequestInit) => unknown>(mock: T): T {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    init?.method === 'GET'
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ active: false }) })
      : mock(url, init),
  )
  return mock
}
