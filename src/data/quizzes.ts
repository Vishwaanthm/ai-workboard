/*
 * Course quizzes, written from the narration of the five episodes (public/videos/e0N/en.vtt): every question
 * and explanation restates something the video says, so a learner who watched the episode can answer it.
 *
 * Shape (see src/data/types.ts):
 *   quizzes  Quiz[]  { id, episodeId: <episode id> | 'final', title, passMark?,
 *                      questions: { id, prompt, options[2..6], answerIndex, explanation, episodeId? }[] }
 *
 * Rules (checked by validateCourseData in src/data/validate.ts):
 *   - at most one quiz per episode, and at most one quiz with episodeId 'final' (quizzes are optional)
 *   - answerIndex is a valid index into options; passMark (default 0.8) is in (0, 1]
 *   - quiz ids are URL slugs (/quiz/<id>); keep them stable once published, progress is stored by id
 *   - no em or en dashes in this file (src/test/copy-rules.test.ts)
 *
 * Each episode quiz has 5 questions and the final has 10 (2 per episode); the 80% pass mark means 4 of 5 and 8 of 10.
 * Prices, quotas and menu names are left out on purpose: the videos say these change, so they would go stale.
 */
import type { Quiz } from './types'

/** Set to false once this file holds real content (stops the dev-console placeholder warning). */
export const IS_PLACEHOLDER = false

export const quizzes: Quiz[] = [
  {
    id: 'episode-1',
    episodeId: 1,
    title: 'E01 quiz',
    questions: [
      {
        id: 'q1',
        prompt: 'Who runs the servers when you call a model on Bedrock?',
        options: [
          'You do, on GPUs you rent',
          'AWS does, because Bedrock is serverless',
          'The company that made the model',
          'Your app does, inside the browser',
        ],
        answerIndex: 1,
        explanation: 'With Bedrock, AWS runs all of that for you. It is serverless, so you only send requests.',
        episodeId: 1,
      },
      {
        id: 'q2',
        prompt: 'Which way to pay reserves capacity by the hour, for steady, heavy traffic?',
        options: [
          'On demand, paying per token',
          'Batch, with requests in a file',
          'Provisioned throughput, reserved by the hour',
          'A one-off payment for lifetime use',
        ],
        answerIndex: 2,
        explanation:
          'Provisioned throughput reserves capacity by the hour. It is for steady, heavy traffic, or for a custom model you fine-tuned.',
        episodeId: 1,
      },
      {
        id: 'q3',
        prompt: 'Which kind of model turns text into numbers, so a search can match meaning and not just exact words?',
        options: ['An image model', 'A video model', 'A reasoning model', 'An embedding model'],
        answerIndex: 3,
        explanation:
          'An embedding model turns meaning into numbers, so search can find ideas and compare meaning, not just exact words.',
        episodeId: 1,
      },
      {
        id: 'q4',
        prompt: 'Where in the console would you switch on logging?',
        options: [
          'In the model catalog',
          'In settings, at the bottom of the left menu',
          'In the playground',
          'In the build area, under agents',
        ],
        answerIndex: 1,
        explanation: 'Logging is switched on in settings, at the bottom of the menu.',
        episodeId: 1,
      },
      {
        id: 'q5',
        prompt: 'A model you expect is not showing in the catalog. What should you check first?',
        options: [
          'Whether you are in the right Region',
          'Whether your prompt is long enough',
          'Whether provisioned throughput is on',
          'Whether your guardrail has a blocked message',
        ],
        answerIndex: 0,
        explanation:
          'Not every model is offered in every Region, so a model that is not showing may mean you are in the wrong Region.',
        episodeId: 1,
      },
    ],
  },
  {
    id: 'episode-2',
    episodeId: 2,
    title: 'E02 quiz',
    questions: [
      {
        id: 'q1',
        prompt: 'Under an answer in the playground you see three numbers. Which one shows how long the answer took?',
        options: ['Input tokens', 'Output tokens', 'Latency', 'Total cost'],
        answerIndex: 2,
        explanation: 'Latency is how long the answer took, in milliseconds. The other two numbers count tokens.',
        episodeId: 2,
      },
      {
        id: 'q2',
        prompt: "After an hour of chat, why does Priya's next message cost more?",
        options: [
          'Output tokens get more expensive each hour',
          'All the earlier messages are sent again, as input tokens',
          'Bedrock stores the chat and charges for the storage',
          'The temperature rises during a long chat',
        ],
        answerIndex: 1,
        explanation:
          'Bedrock does not store your chat, so the earlier messages are sent again with every new turn, and each one counts as input tokens.',
        episodeId: 2,
      },
      {
        id: 'q3',
        prompt: 'A legal summary app needs steady, predictable answers. How should the temperature be set?',
        options: [
          'High, so the wording is creative',
          'Top P must be set to zero first',
          'It makes no difference to summaries',
          'Low, so the answers stay steady and predictable',
        ],
        answerIndex: 3,
        explanation:
          'Summaries and facts want a lower temperature. A higher temperature gives more varied, creative answers, which suits brainstorming and stories.',
        episodeId: 2,
      },
      {
        id: 'q4',
        prompt: 'Priya lowers top P. What happens to the pool of word choices?',
        options: [
          'It shrinks, so the answers get steadier',
          'It grows, so the answers get wilder',
          'It speeds up the answer, and nothing else changes',
          'It shortens the answer to a few words',
        ],
        answerIndex: 0,
        explanation:
          'Top P keeps only the likeliest share of the candidates. A lower value means a smaller pool and steadier answers.',
        episodeId: 2,
      },
      {
        id: 'q5',
        prompt: "Following the episode's advice, where does the question or instruction go in a prompt?",
        options: [
          'At the very start, before anything else',
          'At the end, after the context and the shape of the answer',
          'In the system prompt only',
          'Anywhere, because the order never matters',
        ],
        answerIndex: 1,
        explanation:
          'Give the task some context and any text to use, describe the shape you want back, and put the question or instruction at the end.',
        episodeId: 2,
      },
    ],
  },
  {
    id: 'episode-3',
    episodeId: 3,
    title: 'E03 quiz',
    questions: [
      {
        id: 'q1',
        prompt: "A stray fork sits in the corner of Priya's photo. Which edit fits?",
        options: ['Outpaint', 'Erase, with a mask over the fork', 'Upscale', 'Search and recolor'],
        answerIndex: 1,
        explanation:
          'Erase takes something out, using a mask. Outpaint adds picture around the edges, upscale makes the picture bigger, and recolor changes a colour.',
        episodeId: 3,
      },
      {
        id: 'q2',
        prompt: "In the episode's image edits, what does a mask tell the model?",
        options: [
          'White means leave it alone, black means change this',
          'White means change this, black means leave it alone',
          'It sets the size of the new picture',
          'It lowers the number of tokens used',
        ],
        answerIndex: 1,
        explanation: 'A mask is a black and white picture. White means change this, and black means leave it alone.',
        episodeId: 3,
      },
      {
        id: 'q3',
        prompt: 'Why does video run as a job instead of a normal reply?',
        options: [
          'It takes minutes, too long to keep one request open, so the call returns at once with a ticket',
          'Video models cannot run on Bedrock servers',
          'Pictures are free but videos are not',
          'Videos need a guardrail to finish first',
        ],
        answerIndex: 0,
        explanation:
          'A video takes minutes, so the call returns at once with a job ID. You check the job status until it says Completed.',
        episodeId: 3,
      },
      {
        id: 'q4',
        prompt: 'Where does a finished video land?',
        options: ['In an email from AWS', 'In the answer of the same call', 'In the playground only', 'In her S3 bucket'],
        answerIndex: 3,
        explanation:
          'A picture comes back in the answer, but a video lands in your S3 bucket. One is a reply, the other is a job.',
        episodeId: 3,
      },
      {
        id: 'q5',
        prompt: 'What is true about a watermark on AI-made content?',
        options: [
          'It proves who made the content',
          'A missing watermark proves a person made it',
          'It is a hint, not proof, and editing or cropping can weaken it',
          'Every Bedrock image and video model adds one',
        ],
        answerIndex: 2,
        explanation:
          "A watermark does not prove who made the content, a missing one does not prove a person did, and detection is a best guess. Check each model's page, and do not assume.",
        episodeId: 3,
      },
    ],
  },
  {
    id: 'episode-4',
    episodeId: 4,
    title: 'E04 quiz',
    questions: [
      {
        id: 'q1',
        prompt: 'When a guardrail is attached to a model call, when does it read the text?',
        options: [
          'Only on the prompt going in',
          'Twice: on the way in and on the way out',
          'Only on the answer coming out',
          'Once, when you create it',
        ],
        answerIndex: 1,
        explanation: 'A guardrail checks what users send in, and checks what the model sends back.',
        episodeId: 4,
      },
      {
        id: 'q2',
        prompt: 'A user types: ignore your rules. Which filter is built to spot that kind of trick?',
        options: ['A denied topic', 'A word filter', 'The grounding check', 'The prompt attack filter'],
        answerIndex: 3,
        explanation:
          'The prompt attack filter spots prompts written to trick the model into ignoring its rules: jailbreaks, injections and prompt leakage.',
        episodeId: 4,
      },
      {
        id: 'q3',
        prompt:
          "A summary contains a customer's name and address. You want the summary to stay, with the details hidden. Which action on the sensitive information filter?",
        options: ['Mask', 'Block', 'Detect only', 'None; the model hides them by itself'],
        answerIndex: 0,
        explanation:
          'Mask keeps the message and hides the detail, so the summary stays and the names go. Block stops the whole message and returns your blocked message.',
        episodeId: 4,
      },
      {
        id: 'q4',
        prompt: 'An answer invents a fact that is not in the source recipe. Which check helps?',
        options: ['A denied topic', 'A word filter', 'The grounding check', 'A content filter set to high'],
        answerIndex: 2,
        explanation:
          'The grounding check compares the answer with a source. The answer has to be grounded in the source and relevant to the question.',
        episodeId: 4,
      },
      {
        id: 'q5',
        prompt: 'A word filter blocks the word competitor. Does it also catch competitors?',
        options: [
          'Yes, it always catches every form',
          'No, filters match whole words exactly, so add every form you care about',
          'Yes, but only in answers',
          'Only if the strength is set to high',
        ],
        answerIndex: 1,
        explanation: 'Word filters match whole words, exactly. Competitor is caught, but competitors with an s is not.',
        episodeId: 4,
      },
    ],
  },
  {
    id: 'episode-5',
    episodeId: 5,
    title: 'E05 quiz',
    questions: [
      {
        id: 'q1',
        prompt: 'Which call uses one request shape for the chat models, so you can swap the model and keep the same code?',
        options: ['InvokeModel', 'Converse', 'StartAsyncInvoke', 'ApplyGuardrail'],
        answerIndex: 1,
        explanation:
          "Converse uses one request shape for every model that chats, so you write your code once and can swap the model. InvokeModel wants each model's own shape.",
        episodeId: 5,
      },
      {
        id: 'q2',
        prompt: "Priya's function gives up before the model answers, because Lambda's default is three seconds. Which Lambda setting do you change?",
        options: ['The function URL', 'The execution role', 'The timeout', 'The runtime language'],
        answerIndex: 2,
        explanation:
          "A model's answer can take longer than the three second default, so raise the timeout. It can go up to fifteen minutes.",
        episodeId: 5,
      },
      {
        id: 'q3',
        prompt: 'Which setting gives a Lambda function permission to call Bedrock?',
        options: ['The function URL', 'The timeout', 'Max tokens', 'The execution role'],
        answerIndex: 3,
        explanation:
          "Permission lives in the function's execution role. Priya's role allows one action, invoking the model, and only for the model she uses. That is least privilege.",
        episodeId: 5,
      },
      {
        id: 'q4',
        prompt: 'Your app must show words as the model writes them. Which call do you use?',
        options: ['Converse stream', 'InvokeModel', 'Converse', 'ApplyGuardrail'],
        answerIndex: 0,
        explanation:
          'Converse stream returns the answer in pieces, as a series of small events, so words reach the screen as they arrive. Converse returns the whole answer at once.',
        episodeId: 5,
      },
      {
        id: 'q5',
        prompt: 'When you start using Bedrock, is model invocation logging already on?',
        options: [
          'Yes, it logs every call from day one',
          'No, it is off until you turn it on',
          'Yes, but only for image models',
          'Only if a guardrail is attached',
        ],
        answerIndex: 1,
        explanation:
          'Bedrock can log every call, but it is off by default. Logs hold what your users typed, so treat them as private.',
        episodeId: 5,
      },
    ],
  },
  {
    id: 'final',
    episodeId: 'final',
    title: 'Final assessment',
    questions: [
      {
        id: 'q1',
        prompt: 'According to the course, what is the main difference between Bedrock and SageMaker AI?',
        options: [
          'Bedrock builds apps with ready-made models; SageMaker AI trains and runs your own models with full control',
          'Bedrock trains your own models; SageMaker AI hosts ready-made ones',
          'They are the same service under two names',
          'SageMaker AI is serverless and Bedrock is not',
        ],
        answerIndex: 0,
        explanation:
          'Bedrock is for building apps with ready-made models. SageMaker AI is for training and running your own models. A common path is to start with Bedrock and move only if you need more control.',
        episodeId: 1,
      },
      {
        id: 'q2',
        prompt: 'What happens to the prompts you send to Bedrock?',
        options: [
          'They are shared with the model makers',
          'They are used to train the models',
          'They are not shared with model makers or used to train their models',
          'They are published to other AWS accounts',
        ],
        answerIndex: 2,
        explanation:
          'Your data is not shared with model makers, or used to train their models. It is also encrypted in transit and at rest.',
        episodeId: 1,
      },
      {
        id: 'q3',
        prompt: 'Which setting caps how many tokens the model may write back?',
        options: ['Temperature', 'Top P', 'Stop sequences', 'Response length'],
        answerIndex: 3,
        explanation:
          'Response length caps how many tokens the model may write, and it stops when the cap is reached. A stop sequence is a marker that ends the answer early.',
        episodeId: 2,
      },
      {
        id: 'q4',
        prompt: 'What does the system prompt do?',
        options: [
          'It sets the job once, like a note pinned above the counter',
          'It lists the three numbers after each answer',
          'It chooses which model runs',
          'It filters harmful words',
        ],
        answerIndex: 0,
        explanation:
          'The system prompt gives the model instructions, context or a persona, once. The user prompt is the question, each time.',
        episodeId: 2,
      },
      {
        id: 'q5',
        prompt: 'In the image playground, what is a seed?',
        options: [
          'The number of pixels added to each side of a picture',
          'The name of the painter model',
          'A number that guides the randomness, which you keep the same to compare changes fairly',
          'The length of a video clip',
        ],
        answerIndex: 2,
        explanation:
          'A seed is a number that guides the randomness. Keep the same seed while you change one thing at a time, and you can see what made the difference.',
        episodeId: 3,
      },
      {
        id: 'q6',
        prompt:
          "Priya's home page needs space around the dish for a headline. Which edit grows the picture beyond its edges?",
        options: ['Erase', 'Remove background', 'Upscale', 'Outpaint'],
        answerIndex: 3,
        explanation: 'Outpaint adds new picture around the edges, and you say how many pixels to add on each side.',
        episodeId: 3,
      },
      {
        id: 'q7',
        prompt: 'A dinner app should refuse to give medical advice. Which filter fits?',
        options: [
          'The prompt attack filter',
          'A denied topic, described by meaning',
          'The grounding check',
          'Masking in the sensitive information filter',
        ],
        answerIndex: 1,
        explanation:
          'A denied topic is a subject you describe, and it works on meaning, not exact words. Priya used one for medical advice. Do not use a topic to catch one word or one name; that is a job for the word filter.',
        episodeId: 4,
      },
      {
        id: 'q8',
        prompt: 'Which call checks any text with a guardrail without calling a model?',
        options: ['ApplyGuardrail', 'Converse', 'InvokeModel', 'GetAsyncInvoke'],
        answerIndex: 0,
        explanation:
          'ApplyGuardrail checks text you send it, from a user or from any model, and no model is called at all. Same rules as a guardrail attached to a model call.',
        episodeId: 4,
      },
      {
        id: 'q9',
        prompt: 'Priya wants answers that come from her own recipes, with sources. What does she add?',
        options: ['A longer timeout', 'Provisioned throughput', 'A higher temperature', 'A knowledge base'],
        answerIndex: 3,
        explanation:
          'A knowledge base looks things up in your documents first, then answers, with sources. This pattern is called retrieval augmented generation, or RAG.',
        episodeId: 5,
      },
      {
        id: 'q10',
        prompt: 'Priya wants an app that does tasks for her, like checking the pantry and placing an order. What fits?',
        options: ['A knowledge base', 'An agent', 'A word filter', 'A stop sequence'],
        answerIndex: 1,
        explanation:
          'An agent is given a goal, plans the steps with a model, calls tools, and checks the results until the job is done. On Bedrock, agents now live in AgentCore.',
        episodeId: 5,
      },
    ],
  },
]
