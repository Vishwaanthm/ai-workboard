import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { cloneData, renderApp, seedLearner } from './helpers'

describe('lesson video is watch-only in the player', () => {
  it('hides the browser Download item and cancels the right-click menu', async () => {
    const data = cloneData()
    data.episodes[0] = { ...data.episodes[0]!, videos: { en: '/videos/e01/en.mp4' } }
    seedLearner()
    renderApp('/learn/1', data)
    const video = await screen.findByTestId('episode-video')

    expect(video).toHaveAttribute('controlsList', 'nodownload')
    // fireEvent returns false when the handler called preventDefault (the browser menu never opens).
    expect(fireEvent.contextMenu(video)).toBe(false)
  })
})
