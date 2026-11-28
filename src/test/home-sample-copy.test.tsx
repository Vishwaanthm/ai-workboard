import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { courseData } from '@/data'
import { renderApp } from './helpers'

// The production home copy is deliberately blank (no announcement, no code snippets), so these tests supply their
// own sample copy. They check the behaviour of the announcement bar and the "Explore by episode" tabs, not the words.
vi.mock('@/data/home', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/data/home')>()
  return {
    ...original,
    home: {
      ...original.home,
      announcement: { id: 'sample-1', text: 'Sample announcement.', link: { label: 'Sample link', href: '/course' } },
      explore: {
        lede: 'Sample explore intro.',
        snippets: [1, 2, 3, 4, 5].map((episodeId) => ({
          episodeId,
          label: `e0${episodeId}-sample.txt`,
          lang: 'text' as const,
          code: `Sample snippet ${episodeId}.`,
        })),
      },
    },
  }
})

const HOME_HEADING = courseData.course.title

describe('announcement bar on every page', () => {
  it('sits above the header', async () => {
    renderApp('/labs')
    await screen.findByRole('heading', { level: 1 })
    const bar = screen.getByRole('region', { name: 'Announcement' })
    const header = screen.getByRole('banner')
    expect(bar.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('explore by episode tabs', () => {
  it('uses a roving tabindex and moves with the arrow, Home and End keys', async () => {
    const user = userEvent.setup()
    renderApp('/')
    await screen.findByRole('heading', { level: 1, name: HOME_HEADING })
    const tablist = screen.getByRole('tablist', { name: 'Course episodes' })
    const tabs = within(tablist).getAllByRole('tab')
    expect(tabs).toHaveLength(courseData.episodes.length)
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1', '-1'])

    tabs[0]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[1]).toHaveFocus()
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[0]).toHaveAttribute('tabindex', '-1')
    expect(tabs[1]).toHaveAttribute('tabindex', '0')

    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('aria-labelledby', tabs[1]!.id)
    const episode = courseData.episodes[1]!
    expect(within(panel).getByRole('heading', { level: 3, name: episode.title })).toBeInTheDocument()
    expect(within(panel).getByText(episode.summary)).toBeInTheDocument()
    for (const outcome of episode.outcomes) expect(within(panel).getByText(outcome)).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Go to E02' })).toHaveAttribute('href', '/course#episode-2')
    expect(within(panel).getByRole('button', { name: /^Copy: / })).toBeInTheDocument()

    await user.keyboard('{End}')
    expect(tabs[4]).toHaveFocus()
    expect(tabs[4]).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowRight}')
    expect(tabs[0]).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(tabs[4]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(tabs[0]).toHaveFocus()
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    // Only the selected panel is shown.
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
  })
})
