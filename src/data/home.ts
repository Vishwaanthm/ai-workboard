/*
 * TODO(content): PARTLY PLACEHOLDER COPY. The analogy, the journey and the model providers follow the
 * production catalog (docs/catalog-v2.md); every "goes here" string is still a placeholder.
 *
 * Home page sections: the announcement bar (every page), the "What Amazon Bedrock gives you" facts, the model
 * provider strip, "Explore by episode" code panels, the app journey and the closing
 * command. Episode titles, "Covers" lines, outcomes and chapters are NOT written here: those sections read
 * them from course.ts. The course content itself is the videos; keep these strings to short labels and the
 * catalog's own words.
 *
 * Shape: HomeSections (src/data/types.ts)
 *   announcement      { id, text, link?{label, href} } or null to hide the bar. A new id re-shows it.
 *   learnMenu         { labs, dashboard, certificate }  one line each under the header Learn menu links
 *   explore.snippets  [{ episodeId, label, lang, code }]  one code panel per episode (none shows no panel)
 *   models.providers  [{ name, models?[], mark?, service? }]  mark: Simple Icons file in public/brand-marks/;
 *                     service: an official AWS icon (AwsIconName) for Amazon's own models
 *   analogy           { title, quote, items[{ id, icon, title, meaning? }] }  icon: AnalogyIcon in types.ts
 *   journey           { title, lede, steps[{ episodeId, text }] }  one step per episode
 *   closingCommand    { label, code } or null
 *
 * Links: a path starting with "/" opens in the app (for example "/course#episode-2"); an http(s):// URL
 * opens the other site in a new tab. Anything else (for example "javascript:") is shown as plain text.
 */
import type { HomeSections } from './types'

/** Set to false once this file holds real content (stops the dev-console placeholder warning). */
export const IS_PLACEHOLDER = true

export const home: HomeSections = {
  announcement: {
    id: 'placeholder-1',
    text: 'Announcement text goes here.',
    link: { label: 'Announcement link', href: '/course' },
  },
  learnMenu: {
    labs: 'Labs menu line goes here.',
    dashboard: 'Dashboard menu line goes here.',
    certificate: 'Certificate menu line goes here.',
  },
  explore: {
    lede: 'Explore by episode intro goes here. One sentence.',
    snippets: [1, 2, 3, 4, 5].map((episodeId) => ({
      episodeId,
      label: `e0${episodeId}-snippet.txt`,
      lang: 'text' as const,
      code: `E0${episodeId} snippet goes here.\nReplace it in src/data/home.ts.`,
    })),
  },
  models: {
    lede: 'Model strip intro goes here. One sentence.',
    providers: [
      { name: 'Amazon', models: ['Nova Canvas', 'Nova Reel'], service: 'nova' },
      { name: 'Anthropic', mark: 'anthropic' },
      { name: 'Meta', mark: 'meta' },
      { name: 'Mistral', mark: 'mistral' },
      { name: 'DeepSeek', mark: 'deepseek' },
      { name: 'Stability AI' },
      { name: 'Cohere' },
      { name: 'Luma', models: ['Ray'] },
    ],
  },
  analogy: {
    title: 'What Amazon Bedrock gives you',
    quote:
      'One API to call many foundation models, billed per token. Guardrails check every prompt going in and every response coming out. Knowledge bases, agents and custom models run on the same service.',
    items: [
      { id: 'api', icon: 'api', title: 'One API', meaning: 'A single service to call many models' },
      { id: 'catalog', icon: 'catalog', title: 'One model catalog', meaning: 'Models from several providers, side by side' },
      { id: 'models', icon: 'models', title: 'Foundation models', meaning: 'The models that generate text, images and more' },
      { id: 'tokens', icon: 'tokens', title: 'Pay per token', meaning: 'You pay for the tokens each request uses' },
      {
        id: 'guardrails',
        icon: 'guardrails',
        title: 'Guardrails',
        meaning: 'Check every prompt going in and every response coming out',
      },
      {
        id: 'build',
        icon: 'build',
        title: 'Build on your data',
        meaning: 'Knowledge bases, agents and custom models',
      },
    ],
  },
  journey: {
    title: 'One app, built step by step',
    lede: 'You build one app across the course, one step per episode.',
    steps: [
      { episodeId: 1, text: 'Picks Bedrock' },
      { episodeId: 2, text: 'Picks a model and writes prompts' },
      { episodeId: 3, text: 'Generates images for the app' },
      { episodeId: 4, text: 'Adds a guardrail' },
      { episodeId: 5, text: 'Ships it with Lambda and logging' },
    ],
  },
  closingCommand: { label: 'Command', code: 'command goes here' },
}
