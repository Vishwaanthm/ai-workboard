import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Transcript } from '@/components/video/Transcript'

const VTT = [
  'WEBVTT',
  '',
  '00:00:01.000 --> 00:00:03.500',
  'First line of the lesson.',
  '',
  '00:00:04.000 --> 00:00:06.000',
  'Second line.',
  '',
].join('\n')

const ok = (body: string) => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body) })

function stubFetch(impl: (url: string) => unknown) {
  const fn = vi.fn(impl)
  vi.stubGlobal('fetch', fn)
  return fn
}

const open = () => userEvent.click(screen.getByRole('button', { name: /transcript/i }))

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Regression: the panel used to stay on "Loading transcript." forever, because loading set the state the effect depended on. */
describe('Transcript', () => {
  it('loads the cues after the first open', async () => {
    const fetchFn = stubFetch(() => ok(VTT))
    render(<Transcript src="/videos/e01/en.vtt" lang="en" onSeek={() => {}} />)
    expect(fetchFn).not.toHaveBeenCalled() // loads only when first opened
    await open()
    expect(await screen.findByText('First line of the lesson.')).toBeTruthy()
    expect(screen.getByText('Second line.')).toBeTruthy()
    expect(screen.queryByText('Loading transcript.')).toBeNull()
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(fetchFn).toHaveBeenCalledWith('/videos/e01/en.vtt')
  })

  it('also loads when React runs every effect twice (StrictMode in development)', async () => {
    stubFetch(() => ok(VTT))
    render(
      <StrictMode>
        <Transcript src="/videos/e02/en.vtt" lang="en" onSeek={() => {}} />
      </StrictMode>,
    )
    await open()
    expect(await screen.findByText('First line of the lesson.')).toBeTruthy()
  })

  it('does not fetch again when the panel is closed and reopened after it has loaded', async () => {
    const fetchFn = stubFetch(() => ok(VTT))
    render(<Transcript src="/videos/e01/en.vtt" lang="en" onSeek={() => {}} />)
    await open()
    await screen.findByText('First line of the lesson.')
    await open() // close
    await open() // reopen
    expect(screen.getByText('First line of the lesson.')).toBeTruthy()
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('starts the load again if the panel was closed before the first load finished', async () => {
    let release: (v: unknown) => void = () => {}
    const slow = new Promise((resolve) => {
      release = resolve
    })
    const fetchFn = stubFetch(() => (fetchFn.mock.calls.length === 1 ? slow : ok(VTT)))
    render(<Transcript src="/videos/e01/en.vtt" lang="en" onSeek={() => {}} />)
    await open() // starts the slow load
    await open() // closes it before it finishes
    release(await ok(VTT)) // the abandoned load finishes late and must be ignored
    await open() // reopen: must load again, not stay on "Loading"
    expect(await screen.findByText('First line of the lesson.')).toBeTruthy()
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it('shows a clear message when the file cannot be loaded', async () => {
    stubFetch(() => Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('') }))
    render(<Transcript src="/videos/e01/missing.vtt" lang="en" onSeek={() => {}} />)
    await open()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('The transcript could not be loaded.')).toBeTruthy()
  })

  it('tries again when the panel is closed and reopened after a failed load', async () => {
    const fetchFn = stubFetch(() =>
      fetchFn.mock.calls.length === 1 ? Promise.reject(new Error('network down')) : ok(VTT),
    )
    render(<Transcript src="/videos/e01/en.vtt" lang="en" onSeek={() => {}} />)
    await open()
    expect(await screen.findByText('The transcript could not be loaded.')).toBeTruthy()
    await open() // close
    await open() // reopen: retries
    expect(await screen.findByText('First line of the lesson.')).toBeTruthy()
    expect(screen.queryByText('The transcript could not be loaded.')).toBeNull()
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it('stays on the error message while the panel is left open (no retry loop)', async () => {
    const fetchFn = stubFetch(() => Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('') }))
    render(<Transcript src="/videos/e01/en.vtt" lang="en" onSeek={() => {}} />)
    await open()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('seeks the video when a line is clicked', async () => {
    stubFetch(() => ok(VTT))
    const onSeek = vi.fn()
    render(<Transcript src="/videos/e01/en.vtt" lang="en" onSeek={onSeek} />)
    await open()
    await userEvent.click(await screen.findByText('Second line.'))
    await waitFor(() => expect(onSeek).toHaveBeenCalledWith(4))
  })
})
