import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import BalanceGame from '@/components/home/BalanceGame'
import { balance } from '@/data/balance'
import { renderApp } from './helpers'

const rounds = balance.rounds
const total = rounds.length
const rightText = (i: number) => rounds[i]!.options[rounds[i]!.answerIndex]!
const wrongText = (i: number) => rounds[i]!.options.find((_, k) => k !== rounds[i]!.answerIndex)!
const status = () => screen.getByRole('status')
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

function renderGame() {
  return render(
    <MemoryRouter>
      <BalanceGame startHref="/register" />
    </MemoryRouter>,
  )
}

async function startGame() {
  renderGame()
  await press('Start')
}

/** Answers round `i`, then moves on (the last step is "See the result"). */
async function play(i: number, right: boolean, last = false) {
  await press(right ? rightText(i) : wrongText(i))
  await press(last ? 'See the result' : 'Next round')
}

describe('the balance game rounds', () => {
  it('are well formed', () => {
    expect(total).toBeGreaterThanOrEqual(3)
    expect(new Set(rounds.map((r) => r.id)).size).toBe(total)
    for (const r of rounds) {
      expect(r.situation.trim()).not.toBe('')
      expect(r.why.trim()).not.toBe('')
      expect(r.options.length).toBeGreaterThanOrEqual(2)
      expect(new Set(r.options).size).toBe(r.options.length)
      expect(r.answerIndex).toBeGreaterThanOrEqual(0)
      expect(r.answerIndex).toBeLessThan(r.options.length)
    }
  })
})

describe('the balance game', () => {
  it('opens with the rules and starts on round 1', async () => {
    renderGame()
    expect(screen.getByText('Can you keep the agent steady?')).toBeInTheDocument()
    expect(status()).toHaveTextContent('Balance: steady')
    await press('Start')
    expect(screen.getByText(`Round 1 of ${total}`)).toBeInTheDocument()
    expect(screen.getByText(rounds[0]!.situation)).toBeInTheDocument()
  })

  it('keeps the agent steady after a right choice, explains why, and moves on', async () => {
    await startGame()
    await press(rightText(0))
    expect(screen.getByText('Right. The agent stays steady.')).toBeInTheDocument()
    expect(screen.getByText(rounds[0]!.why)).toBeInTheDocument()
    expect(status()).toHaveTextContent('Balance: steady')
    await press('Next round')
    expect(screen.getByText(`Round 2 of ${total}`)).toBeInTheDocument()
    expect(screen.getByText(rounds[1]!.situation)).toBeInTheDocument()
  })

  it('tilts on the first wrong choice and drops the agent on the second', async () => {
    await startGame()
    await press(wrongText(0))
    expect(screen.getByText('Not quite. The beam tilts.')).toBeInTheDocument()
    expect(status()).toHaveTextContent(/leaning.*1 more wrong choice and the agent falls/)
    await press('Next round')
    await press(wrongText(1))
    expect(status()).toHaveTextContent('The agent fell off the beam')
    await press('See the result')
    expect(screen.getByRole('heading', { name: 'The agent fell' })).toBeInTheDocument()
    expect(screen.getByText(`You got 0 of ${total} right before it fell.`)).toBeInTheDocument()
    await press('Try again')
    expect(screen.getByText(`Round 1 of ${total}`)).toBeInTheDocument()
    expect(screen.getByText(rounds[0]!.situation)).toBeInTheDocument()
    expect(status()).toHaveTextContent('Balance: steady')
  })

  it('saves the agent after every round, and offers the course', async () => {
    await startGame()
    for (let i = 0; i < total; i++) await play(i, true, i === total - 1)
    expect(screen.getByRole('heading', { name: 'Agent saved' })).toBeInTheDocument()
    expect(screen.getByText('You got every round right.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Start the course' })).toHaveAttribute('href', '/register')
    await press('Play again')
    expect(screen.getByText(`Round 1 of ${total}`)).toBeInTheDocument()
    expect(status()).toHaveTextContent('Balance: steady')
  })

  it('still saves the agent after one slip', async () => {
    await startGame()
    await play(0, false)
    for (let i = 1; i < total; i++) await play(i, true, i === total - 1)
    expect(screen.getByRole('heading', { name: 'Agent saved' })).toBeInTheDocument()
    expect(screen.getByText(`You got ${total - 1} of ${total} right and still kept it balanced.`)).toBeInTheDocument()
  })

  it('does not take focus when the page loads', () => {
    renderGame()
    expect(screen.getByRole('button', { name: 'Start' })).not.toHaveFocus()
    expect(document.body).toHaveFocus()
  })

  it('moves keyboard focus to what to do next', async () => {
    await startGame()
    await waitFor(() => expect(screen.getByText(rounds[0]!.situation)).toHaveFocus())
    await press(rightText(0))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next round' })).toHaveFocus())
  })
})

describe('the balance game on the home page', () => {
  it('appears as its own section and can be started', async () => {
    renderApp('/')
    expect(await screen.findByRole('heading', { level: 2, name: balance.title })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Start' })).toBeInTheDocument()
  })
})
