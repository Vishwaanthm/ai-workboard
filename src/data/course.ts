/*
 * TODO(content): PARTLY PLACEHOLDER DATA. The episode list follows the production catalog (v2); the
 * remaining placeholders are marked below.
 *
 * Source: the "Amazon Bedrock Course (vijay-ttv) - Production Catalog" (local copy: docs/catalog-v2.md).
 * Titles, "Covers" lines (summary), "Learner can" lists (outcomes), "Ends with" checks, themes, E01's
 * chapter names and E01's measured length come from the catalog, trimmed or re-cased for the UI only.
 * E01 to E05 are finished videos (real lengths, chapter names and start times). Still placeholder:
 * requirements, resources and notes. The course content itself is the videos: never write lesson notes here. To add the real
 * videos, follow docs/ADDING-VIDEOS.md.
 *
 * Shape (see src/data/types.ts for field-by-field docs):
 *   course    CourseInfo  title, level, summary, instructor, instructorOrg, requirements[], notice?
 *   episodes  Episode[]   { id, number, title, summary, outcomes[], check?{question, answer}, theme?, cover?,
 *                           services?[], durationSec, durationApprox?, videos{lang: mp4}, captions{lang: vtt},
 *                           poster?, chapters?[{t?, label}], resources?[{label, href, kind}], notes?[],
 *                           quizAfter?, optional? }
 *                         array order = course order; id is the /learn/<id> URL
 *   chapters  leave `t` out until a video gives the start times: chapters are then listed without seek times
 *
 * Rules (checked by validateCourseData in src/data/validate.ts):
 *   - episode ids and numbers are unique; chapter times (when given) fall inside the episode
 *   - episodes carry no labId: the course has one lab (labs.ts) whose parts follow episodes 1, 2, 4 and 5
 *   - each episode has at most one quiz in quizzes.ts, and there is at most one final
 */
import type { CourseInfo, Episode } from './types'

/** Set to false once this file holds real content (stops the dev-console placeholder warning). */
export const IS_PLACEHOLDER = true

export const course: CourseInfo = {
  title: 'Amazon Bedrock for Beginners',
  level: 'Beginner',
  // The five videos run 16:16, 16:58, 14:14, 15:16 and 14:52 (77:36 in all). Update this line if a video changes.
  summary: '5 course videos, about 78 minutes in total. Each video runs 14 to 17 minutes, split into 4 chapters.',
  instructor: 'Vishwaanth',
  instructorOrg: 'AI Workboard',
  requirements: [],
  notice: 'The videos are in English first. Spanish, Hindi and Tamil may follow later.',
}

export const episodes: Episode[] = [
  {
    id: 1,
    number: 1,
    title: 'Welcome to Amazon Bedrock',
    summary: 'What Bedrock is, ways to pay and get in, the console, the model menu',
    outcomes: [
      'Explain Bedrock in one sentence',
      'Pick on-demand vs batch vs provisioned',
      'Find a model in the catalog and read its card',
      'Choose a kind of model for a job',
    ],
    check: { question: 'Which kind of model would power document search?', answer: 'An embedding model.' },
    theme: 'glass',
    cover: 'servers',
    services: ['bedrock'],
    // Measured length of the finished video (16:16).
    durationSec: 976,
    videos: { en: '/videos/e01/en.mp4' },
    captions: { en: '/videos/e01/en.vtt' },
    poster: '/videos/e01/poster.jpg',
    // Start seconds from the video's timeline (the "Chapter N" title cards are at 0:33, 3:48, 7:32, 10:01).
    chapters: [
      { t: 0, label: 'What Bedrock is' },
      { t: 228, label: 'Paying and getting in' },
      { t: 452, label: 'The console map' },
      { t: 601, label: 'The model menu' },
    ],
  },
  {
    id: 2,
    number: 2,
    title: 'Talking to a model',
    summary: 'Chat playground, tokens and cost, temperature and top P, compare mode, prompt habits',
    outcomes: [
      'Read the three numbers under an answer',
      'Set the dials for facts vs stories',
      'Rewrite a vague prompt into a clear one',
    ],
    check: { question: 'Your app writes legal summaries: high or low temperature?', answer: 'Low.' },
    theme: 'midnight',
    cover: 'typing',
    services: ['bedrock', 'nova'],
    // Measured length of the finished video (16:58).
    durationSec: 1018,
    videos: { en: '/videos/e02/en.mp4' },
    captions: { en: '/videos/e02/en.vtt' },
    poster: '/videos/e02/poster.jpg',
    // Start seconds of each "Chapter N" title card (0:44, 3:32, 7:48, 11:53); the first chapter starts at 0.
    chapters: [
      { t: 0, label: 'The chat playground' },
      { t: 212, label: 'Tokens and cost' },
      { t: 468, label: 'The dials' },
      { t: 713, label: 'Compare and prompt habits' },
    ],
  },
  {
    id: 3,
    number: 3,
    title: 'Pictures and video',
    summary: 'Image playground, a good image prompt, edits, video jobs, who made it',
    outcomes: ['Write a good image prompt', 'Choose the right edit', 'Explain why video runs as a job'],
    check: {
      question: 'Your generated photo is cropped too tight and you need more background around it: which edit?',
      answer: 'Outpainting.',
    },
    theme: 'sunrise',
    cover: 'camera',
    services: ['bedrock', 's3'],
    // Measured length of the finished video (14:14).
    durationSec: 854,
    videos: { en: '/videos/e03/en.mp4' },
    captions: { en: '/videos/e03/en.vtt' },
    poster: '/videos/e03/poster.jpg',
    // Start seconds of each "Chapter N" title card (0:41, 3:59, 6:06, 9:49); the first chapter starts at 0.
    chapters: [
      { t: 0, label: 'Pictures from words' },
      { t: 239, label: 'A good image prompt' },
      { t: 366, label: 'Choosing the right edit' },
      { t: 589, label: 'Video is a job' },
    ],
  },
  {
    id: 4,
    number: 4,
    title: 'Guardrails',
    summary:
      'Content and prompt-attack filters, denied topics, word and PII filters, grounding, testing, ApplyGuardrail',
    outcomes: ['Design a guardrail for an app and test it', 'Explain why a request was blocked'],
    check: { question: 'A user types their home address: which filter hides it?', answer: 'Sensitive information.' },
    theme: 'slate',
    cover: 'lock',
    services: ['bedrock', 'iam'],
    // Measured length of the finished video (15:16).
    durationSec: 916,
    videos: { en: '/videos/e04/en.mp4' },
    captions: { en: '/videos/e04/en.vtt' },
    poster: '/videos/e04/poster.jpg',
    // Start seconds of each "Chapter N" title card (0:38, 2:54, 6:23, 10:31); the first chapter starts at 0.
    chapters: [
      { t: 0, label: 'What a guardrail is' },
      { t: 174, label: 'Harmful content and topics' },
      { t: 383, label: 'Words, privacy and facts' },
      { t: 631, label: 'Test it, and use it' },
    ],
  },
  {
    id: 5,
    number: 5,
    title: "From console to code, and what's next",
    summary: 'Converse vs InvokeModel, a Lambda app, streaming, logging, cost, knowledge bases and agents',
    outcomes: ['Call a model from code', 'Ship a small serverless app', 'Turn on logging'],
    check: { question: 'Your app must show words as they appear: which call?', answer: 'ConverseStream.' },
    theme: 'forest',
    cover: 'code',
    services: ['lambda', 'apiGateway', 'cloudwatch', 's3'],
    // Measured length of the finished video (14:52).
    durationSec: 892,
    videos: { en: '/videos/e05/en.mp4' },
    captions: { en: '/videos/e05/en.vtt' },
    poster: '/videos/e05/poster.jpg',
    // Start seconds of each "Chapter N" title card (0:34, 3:48, 7:09, 10:41); the first chapter starts at 0.
    chapters: [
      { t: 0, label: 'From console to code' },
      { t: 228, label: 'A small Lambda app' },
      { t: 429, label: 'Streaming, logs and cost' },
      { t: 641, label: "What's next" },
    ],
  },
]
