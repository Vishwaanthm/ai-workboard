/*
 * TODO(content): PROTOTYPE PLACEHOLDER TEXT for the "Keep the agent balanced" game on the home page.
 *
 * The user asked for a quick prototype and said to write the rounds myself (2026-11-02). Each round comes from
 * a catalog "Check yourself" question (E01 to E05); the wrong options and the one-line "why" notes were added
 * for the prototype and use only facts already checked in the E01 notes (the embedding, temperature, image
 * editing, guardrail filter and streaming claims). Replace or approve them before this goes to learners.
 *
 * Shape:
 *   rounds  BalanceRound[]  { id, situation, options[], answerIndex, why }
 *                           array order = play order; answerIndex points into options
 *
 * Rules of the game live in src/components/home/BalanceGame.tsx (MAX_MISSES = 2 wrong choices knock the
 * agent off the beam).
 */

/** Set to false once these rounds are the user's own approved text. */
export const IS_PLACEHOLDER = true

export interface BalanceRound {
  id: string
  /** One or two short sentences that set the scene. */
  situation: string
  options: string[]
  /** Index of the right option in `options`. */
  answerIndex: number
  /** One line shown after the choice, whichever option was picked. */
  why: string
}

export const balance = {
  title: 'Keep the agent balanced',
  rounds: [
    {
      id: 'embeddings',
      situation: 'Your app must find documents that mean the same thing, even when the words are different. Which kind of model should you use?',
      options: ['An embedding model', 'An image model', 'A video model'],
      answerIndex: 0,
      why: 'An embedding model turns text into numbers, so a search can match meaning and not just exact words.',
    },
    {
      id: 'temperature',
      situation: 'Your app writes legal summaries. Should the temperature be high or low?',
      options: ['High, so the wording is more creative', 'Low, so the answers stay consistent'],
      answerIndex: 1,
      why: 'A lower temperature makes the model pick the most likely words, so answers are more consistent. Higher values suit brainstorming and stories.',
    },
    {
      id: 'outpainting',
      situation: 'A product photo needs a brand new background behind the product. Which edit fits?',
      options: ['Inpainting', 'Background removal', 'Outpainting'],
      answerIndex: 2,
      why: 'Outpainting replaces the background. Inpainting changes things inside a mask, and background removal only makes the background transparent.',
    },
    {
      id: 'guardrail-filter',
      situation: 'A user types their home address into your app. Which guardrail filter can hide it?',
      options: ['Word filter', 'Sensitive information filter', 'Denied topics'],
      answerIndex: 1,
      why: 'Sensitive information filters can block or mask personal details. Word filters match exact words, and denied topics block whole subjects.',
    },
    {
      id: 'streaming',
      situation: 'Your app must show the reply while it is still being written. Which call should it use?',
      options: ['Converse', 'ConverseStream'],
      answerIndex: 1,
      why: 'ConverseStream returns the response as a stream, so words can appear as the model produces them.',
    },
  ] satisfies BalanceRound[],
}
