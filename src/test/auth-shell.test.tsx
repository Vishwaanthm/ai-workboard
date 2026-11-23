import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { courseData } from '@/data'
import { cloneData, renderApp } from './helpers'

const preview = () => screen.getByRole('region', { name: 'Episode preview' })
const episode = (n: number) => courseData.episodes[n - 1]!

describe('the episode preview beside the login form', () => {
  it('opens on the first episode and says its video is ready', async () => {
    renderApp('/login')
    await screen.findByRole('heading', { level: 1, name: 'Log in' })
    expect(within(preview()).getByText(episode(1).title)).toBeInTheDocument()
    expect(within(preview()).getByText(/Video ready/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /E01/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows the chosen episode and is honest that later videos are not ready', async () => {
    // All five shipped episodes have videos, so the "not ready" case is a fixture episode.
    const data = cloneData()
    data.episodes.push({
      id: 6,
      number: 6,
      title: 'Extra episode 6',
      summary: 'Extra summary.',
      outcomes: ['Extra outcome'],
      durationSec: 300,
      videos: {},
      captions: {},
    })
    renderApp('/login', data)
    await screen.findByRole('heading', { level: 1, name: 'Log in' })
    await userEvent.click(screen.getByRole('button', { name: /E06/ }))
    expect(within(preview()).getByText('Extra summary.')).toBeInTheDocument()
    expect(within(preview()).getByText('Extra outcome')).toBeInTheDocument()
    expect(within(preview()).getByText(/Video coming soon/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /E06/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /E01/ })).toHaveAttribute('aria-pressed', 'false')
  })

  it('follows the pointer and the keyboard focus', async () => {
    renderApp('/login')
    await screen.findByRole('heading', { level: 1, name: 'Log in' })
    await userEvent.hover(screen.getByRole('button', { name: /E02/ }))
    expect(within(preview()).getByText(episode(2).title)).toBeInTheDocument()
    screen.getByRole('button', { name: /E04/ }).focus()
    expect(await within(preview()).findByText(episode(4).title)).toBeInTheDocument()
  })

  it('also appears on Create account', async () => {
    renderApp('/register')
    await screen.findByRole('heading', { level: 1, name: 'Create your account' })
    expect(within(preview()).getByText(episode(1).title)).toBeInTheDocument()
  })
})
