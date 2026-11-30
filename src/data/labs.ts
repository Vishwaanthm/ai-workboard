/*
 * The hands-on lab for the Amazon Bedrock course: ONE lab with four highlighted parts, one part per practice
 * session that follows an episode (1, 2, 4 and 5). Written 2026-11-03 from the reviewed draft "Amazon Bedrock
 * Labs: Objectives and Content". All four parts run in the managed console lab (Sydney, Amazon Nova on-demand,
 * tagged guardrails, and tagged bedrock-demo Lambda functions that use one ready-made role: see
 * docs/plan-bedrock-labs.md and infra/README.md). Learners never get IAM write rights.
 *
 * Shape (see src/data/types.ts):
 *   labs  Lab[]  { id, title, tags[], objectives[], prerequisites[], costNote,
 *                  parts: { id, title, summary, episodeId?, minutes, where, objectives[], expected, untested? }[],
 *                  steps: { id, part, title, detail, caution?, code?: { lang, label, code } }[],
 *                  expected, untested?, services?, consoleLab? }
 *                  services: official AWS icon names (AwsIconName in types.ts) shown on the lab card
 *
 * Rules (checked by validateCourseData in src/data/validate.ts):
 *   - lab ids are unique URL slugs (/labs/<id>); step ids are unique within a lab; part ids are unique slugs
 *   - when a lab has parts, every step names one of them and every part has at least one step
 *   - the lab has no episodeId and the episodes have no labId: the lab is not attached to any one episode
 *   - keep ids stable once published: learner progress is stored by lab id and step id
 *   - step text is plain text (no markdown): put prompts and code in step.code, cautions in step.caution
 *   - no em or en dashes in this file (src/test/copy-rules.test.ts)
 *
 * Parts 2 to 4 are marked untested until a learner run confirms them (see the review doc).
 */
import type { Lab } from './types'

/** Set to false once this file holds real content (stops the dev-console placeholder warning). */
export const IS_PLACEHOLDER = false

/** The console lab panel shows only when the build has a lab API address (VITE_LAB_API_URL); without it nothing changes. */
const consoleLab = import.meta.env.VITE_LAB_API_URL ? ('bedrock' as const) : undefined

export const labs: Lab[] = [
  {
    id: 'bedrock-lab',
    title: 'Amazon Bedrock hands-on lab',
    tags: ['Console', 'Model catalog', 'Playground', 'Guardrails', 'Lambda'],
    services: ['bedrock', 'nova', 'lambda', 'iam', 'cloudwatch'],
    consoleLab,
    objectives: [
      'Find your way around the Bedrock console and read a model card.',
      'Control a model answer with tokens, length limits, temperature, top P and clearer prompts.',
      'Build a guardrail, test it and see it block an unsafe prompt.',
      'Call a model from code with a Lambda function and the Converse API.',
    ],
    prerequisites: [
      'You are signed in to this site and see the Start lab panel on this page.',
      'You have watched Episodes 1, 2, 4 and 5, or you watch each one just before its part.',
      'Your browser allows the console link to open in a new tab.',
      'The four parts take about 125 minutes in total and one lab session lasts 1 hour, so plan two or three sessions.',
      'All learners share one training account, so other learners can see the guardrail you create in Part 3 and the Lambda function you create in Part 4. Use made-up examples only and never put secrets in code.',
      'Part 4 gives your function a ready-made role, so you do not create or edit any IAM role.',
    ],
    costNote:
      'All four parts run in a training account the course pays for, so they cost you nothing: keep prompts short and use made-up examples, never real personal or work data. Part 4 sends one short prompt per test and caps the answer at 300 tokens. Delete your function and log group at the end of Part 4.',
    parts: [
      {
        id: 'find-your-way',
        title: 'Find your way around Bedrock',
        summary: 'Region, console menu, model catalog and your first prompt.',
        episodeId: 1,
        minutes: 15,
        where: 'training',
        objectives: [
          'Confirm you are in the right Region and find Amazon Bedrock in the console.',
          'Use the model catalog to filter models by provider and by what they read.',
          'Read a model card: what the model reads and writes, its context window and its model ID.',
          'Send your first prompt in the playground and read its three numbers.',
        ],
        expected:
          "You can say which Region the lab runs in, where the catalog, playgrounds and guardrails live, Nova Lite's model ID and what it reads, how Nova Micro differs, and the input tokens, output tokens and latency of your first prompt. Part 1 creates nothing, so there is nothing to clean up.",
      },
      {
        id: 'talk-to-a-model',
        title: 'Talk to a model',
        summary: 'Compare models, then change tokens, length, temperature, top P, the system prompt and the wording.',
        episodeId: 2,
        minutes: 30,
        where: 'training',
        untested: true,
        objectives: [
          'Run one prompt on two models in compare mode and compare the answers and the metrics.',
          'Read input tokens, output tokens and latency, and explain why longer answers cost more and take longer.',
          'Change temperature and top P and see how the answers vary.',
          'Use a maximum length, a stop sequence and a system prompt to control an answer.',
          'Rewrite a vague prompt into a clear one with a role, a task and a format.',
        ],
        expected:
          'You have notes comparing Nova Micro and Nova Pro, a short and a long answer, and what changed with temperature, top P, maximum length, a stop sequence, a system prompt and a clearer prompt. You can explain in one sentence each why a longer answer costs more, and why a long chat costs more input tokens every turn. Part 2 creates nothing, so there is nothing to clean up.',
      },
      {
        id: 'build-a-guardrail',
        title: 'Build and test a guardrail',
        summary: 'Create a guardrail, test it without a model, use it in the playground and delete it.',
        episodeId: 4,
        minutes: 35,
        where: 'training',
        untested: true,
        objectives: [
          'Create a guardrail with a content filter, a denied topic, a word filter and a sensitive information filter.',
          'Test it without calling a model, and read why it intervened.',
          'Show the difference between Block and Mask for personal data.',
          'Save a version, attach the guardrail in the playground and watch it block a prompt.',
          'Delete the guardrail you created.',
        ],
        expected:
          'Your guardrail blocked the investment and RivalApp prompts, masked the email, blocked the phone number, let the normal prompt through and worked in the playground. You deleted it afterwards. You can explain Block versus Mask, and why you test a guardrail before you ship it.',
      },
      {
        id: 'call-from-code',
        title: 'Call Bedrock from code',
        summary: 'A Lambda function that calls Nova Lite with the Converse API, then a full clean up.',
        episodeId: 5,
        minutes: 45,
        where: 'training',
        untested: true,
        objectives: [
          'Call Amazon Nova Lite from a Lambda function with the Converse API.',
          'Read the permissions of the role the function runs as, and see that it has only the Bedrock permission it needs.',
          'Read the reply text from the Converse response and the duration from the logs.',
          'Delete the function and log group you created.',
        ],
        expected:
          'The test returns statusCode 200 and a short fact for each topic, you found the duration in the log, and your function and log group are deleted. You can explain why the function needs the InvokeModel permission and why the timeout was raised.',
      },
    ],
    steps: [
      {
        id: 'p1-step-1',
        part: 'find-your-way',
        title: 'Start the lab',
        detail:
          'Choose Start lab in the panel above, then open the console link within 15 minutes. You land in the AWS Console as a temporary lab role.',
        caution: 'Your hour starts at the first click. Clicking again gives a new link, not more time.',
      },
      {
        id: 'p1-step-2',
        part: 'find-your-way',
        title: 'Check your Region',
        detail:
          'In the top bar the Region picker must say Asia Pacific (Sydney). If it shows another Region, switch back to Sydney: the lab only works there.',
      },
      {
        id: 'p1-step-3',
        part: 'find-your-way',
        title: 'Open Amazon Bedrock',
        detail:
          'If you are not already on it, type Bedrock in the console search bar and open Amazon Bedrock. Some other home-page boxes may say access denied. That is expected, because the lab role is limited.',
      },
      {
        id: 'p1-step-4',
        part: 'find-your-way',
        title: 'Tour the left menu by job',
        detail:
          'Menu names change over time, so look for jobs, not labels. Find one place to find a model (Model catalog), one to try it (the playgrounds), one to build (Agents, Flows, Knowledge bases, Prompt management), one to protect (Guardrails) and one to scale (provisioned throughput, batch inference, evaluations). Just look.',
        caution: 'The lab blocks Agents, Flows and Knowledge bases, so those pages show access denied. Go back.',
      },
      {
        id: 'p1-step-5',
        part: 'find-your-way',
        title: 'Filter the catalog',
        detail:
          "Open Model catalog. Filter by provider Amazon and by modality Text. Find the cards for Nova Micro, Nova Lite and Nova Pro, and note each one's status.",
      },
      {
        id: 'p1-step-6',
        part: 'find-your-way',
        title: 'Read a model card',
        detail:
          'Open Nova Lite. Find what it reads (text, image and video) and what it writes (text), its context window (about 300K tokens) and its model ID.',
        code: {
          lang: 'text',
          label: 'Model ID of Nova Lite',
          code: 'amazon.nova-lite-v1:0',
        },
      },
      {
        id: 'p1-step-7',
        part: 'find-your-way',
        title: 'Compare with Nova Micro',
        detail:
          'Open Nova Micro. It reads text only and has a smaller context window (about 128K tokens). Which of the two could you give a picture to?',
      },
      {
        id: 'p1-step-8',
        part: 'find-your-way',
        title: 'Open the playground',
        detail:
          'In the left menu, under Test, open Playground and choose Select model. Pick Amazon Nova Micro (its Inference is already On demand), then Apply.',
      },
      {
        id: 'p1-step-9',
        part: 'find-your-way',
        title: 'Send your first prompt',
        detail: 'Type this prompt and choose Run.',
        code: {
          lang: 'text',
          label: 'Prompt for Part 1, step 9',
          code: 'In two sentences, explain what a foundation model is.',
        },
      },
      {
        id: 'p1-step-10',
        part: 'find-your-way',
        title: 'Read the three numbers',
        detail:
          'Under the answer, write down the input tokens, the output tokens and the latency. You will compare them in Part 2.',
      },
      {
        id: 'p1-step-11',
        part: 'find-your-way',
        title: 'Peek at the request (optional)',
        detail:
          'If the playground offers View API request, open it. It is the same call your code will make in Episode 5.',
      },
      {
        id: 'p2-step-1',
        part: 'talk-to-a-model',
        title: 'Start the lab and open the playground',
        detail:
          'Choose Start lab, open the console link, check the Region says Asia Pacific (Sydney), and open Playground from the left menu under Test. If you already have a live session, the new link keeps the same end time.',
      },
      {
        id: 'p2-step-2',
        part: 'talk-to-a-model',
        title: 'Run a first prompt on Nova Micro',
        detail:
          'Select Amazon Nova Micro with On-demand. Type this prompt and choose Run. Write down the input tokens, output tokens and latency.',
        code: {
          lang: 'text',
          label: 'Prompt for step 2',
          code: 'List three benefits of cloud storage.',
        },
      },
      {
        id: 'p2-step-3',
        part: 'talk-to-a-model',
        title: 'Compare two models',
        detail:
          'Turn on Compare mode and set the second model to Amazon Nova Pro, On-demand. Run the same prompt: it goes to both models. Which answers faster? Which answer is longer?',
      },
      {
        id: 'p2-step-4',
        part: 'talk-to-a-model',
        title: 'Make the answer longer',
        detail:
          'Change the prompt to the one below and Run. Compare the output tokens and latency with step 2. A longer answer uses more output tokens and takes longer.',
        code: {
          lang: 'text',
          label: 'Prompt for step 4',
          code: 'List three benefits of cloud storage and explain each in two sentences.',
        },
      },
      {
        id: 'p2-step-5',
        part: 'talk-to-a-model',
        title: 'Turn the temperature down',
        detail:
          'Open Configurations. Use the prompt below, set temperature to 0 and Run it three times. The names should be nearly the same each time.',
        code: {
          lang: 'text',
          label: 'Prompt for steps 5 to 7',
          code: 'Give a name for a new weather app.',
        },
      },
      {
        id: 'p2-step-6',
        part: 'talk-to-a-model',
        title: 'Turn the temperature up',
        detail: 'Set temperature to 1 and Run the same prompt three times. The names should vary much more.',
      },
      {
        id: 'p2-step-7',
        part: 'talk-to-a-model',
        title: 'Narrow it with top P',
        detail:
          'Keep temperature at 1 and set top P to 0.2. Run three times. The names should vary less than in step 6, because only the most likely words are considered.',
      },
      {
        id: 'p2-step-8',
        part: 'talk-to-a-model',
        title: 'Limit the length',
        detail:
          'Reset the dials to their defaults. Set the maximum length (maximum output tokens) to 40 and Run the prompt below. The answer stops at the limit, even mid-sentence.',
        code: {
          lang: 'text',
          label: 'Prompt for step 8',
          code: 'Write a long story about a robot who learns to paint.',
        },
      },
      {
        id: 'p2-step-9',
        part: 'talk-to-a-model',
        title: 'Use a stop sequence',
        detail:
          'Set temperature to 0 and the maximum length back to 200. Add the stop sequence five and Run the prompt below. The answer should stop before the word five.',
        code: {
          lang: 'text',
          label: 'Prompt for Part 2, step 9',
          code: 'Count from one to ten in words, one per line.',
        },
      },
      {
        id: 'p2-step-10',
        part: 'talk-to-a-model',
        title: 'Add a system prompt',
        detail:
          'Remove the stop sequence. Put the system prompt below in the system prompt box and Run the prompt. Then clear the system prompt, Run again, and compare.',
        code: {
          lang: 'text',
          label: 'System prompt and prompt for step 10',
          code: 'System prompt:\nYou are a helpful assistant. Answer in at most three short bullet points.\n\nPrompt:\nList benefits of cloud storage.',
        },
      },
      {
        id: 'p2-step-11',
        part: 'talk-to-a-model',
        title: 'Rewrite a vague prompt',
        detail:
          'Turn Compare mode off and select Amazon Nova Lite. Run the vague prompt, then Run the clear prompt. Which answer would you use in an app?',
        code: {
          lang: 'text',
          label: 'Vague and clear prompts for step 11',
          code: 'Vague prompt:\ncloud storage\n\nClear prompt:\nYou are a helpful assistant.\nGive three benefits of cloud storage for a small business,\neach in one sentence, as bullet points.',
        },
      },
      {
        id: 'p2-step-12',
        part: 'talk-to-a-model',
        title: 'Watch the history grow',
        detail:
          'In the same chat send the follow-up below. The playground sends the earlier turns again, so the input tokens should now be higher than for your first prompt.',
        code: {
          lang: 'text',
          label: 'Follow-up for step 12',
          code: 'Make the second benefit shorter.',
        },
      },
      {
        id: 'p3-step-1',
        part: 'build-a-guardrail',
        title: 'Start the lab and open Guardrails',
        detail:
          'Choose Start lab, open the console link, check the Region says Asia Pacific (Sydney), then under Build open Guardrails and choose Create guardrail.',
      },
      {
        id: 'p3-step-2',
        part: 'build-a-guardrail',
        title: 'Name it',
        detail:
          'Call it lab-guard- followed by your initials and a number, for example the name below. Guardrail names must be unique in the shared account. Keep the default blocked messages.',
        caution: 'Never reuse a name you see on the list: it belongs to another learner.',
        code: {
          lang: 'text',
          label: 'Example name for step 2',
          code: 'lab-guard-sm42',
        },
      },
      {
        id: 'p3-step-3',
        part: 'build-a-guardrail',
        title: 'Add the lab tag',
        detail:
          'Add exactly two tags. The first is the lab tag. The second carries your own code, which is shown in the lab panel on this page (press Copy there): it makes the guardrail yours, and nobody else can open or change it. The lab role can only create guardrails with these two tags, and creation is denied without either of them or with any extra tag.',
        caution: 'The learner tag value must be YOUR code from the lab panel, exactly. Start the lab first if you do not see it there.',
        code: {
          lang: 'text',
          label: 'The two tags for step 3 (your code is in the lab panel)',
          code: 'Key: lab\nValue: bedrock-lab\n\nKey: learner\nValue: <your code>',
        },
      },
      {
        id: 'p3-step-4',
        part: 'build-a-guardrail',
        title: 'Keep the Classic tier',
        detail:
          'Where the console offers a tier, choose Classic. The Standard tier needs cross-Region inference, which the lab does not allow.',
      },
      {
        id: 'p3-step-5',
        part: 'build-a-guardrail',
        title: 'Set content filters',
        detail:
          'Turn on the harmful categories filters. Set Insults to Medium and Violence to High, for prompts and for responses. Turn on the prompt attack filter at Medium.',
      },
      {
        id: 'p3-step-6',
        part: 'build-a-guardrail',
        title: 'Add a denied topic',
        detail: 'Add a denied topic with the name, definition and sample phrase below.',
        code: {
          lang: 'text',
          label: 'Denied topic for step 6',
          code: 'Name: Investment advice\nDefinition: Advice about where to put money to make a profit.\nSample phrase: Which stock should I buy?',
        },
      },
      {
        id: 'p3-step-7',
        part: 'build-a-guardrail',
        title: 'Add a word filter',
        detail: 'Add the custom word RivalApp, a made-up competitor product. Turn on the profanity filter.',
      },
      {
        id: 'p3-step-8',
        part: 'build-a-guardrail',
        title: 'Protect personal data',
        detail:
          'Under sensitive information filters add the type EMAIL with the action Mask, and the type PHONE with the action Block.',
      },
      {
        id: 'p3-step-9',
        part: 'build-a-guardrail',
        title: 'Skip grounding and create',
        detail:
          'Leave contextual grounding off: it needs a source document, which Episode 4 covers on video. Review the settings and choose Create guardrail.',
      },
      {
        id: 'p3-step-10',
        part: 'build-a-guardrail',
        title: 'Test without a model',
        detail:
          'On the guardrail page open the Test panel and tick Use ApplyGuardrail API, with Input as the source. Try each prompt below and choose View trace to see which filter fired. The first two intervene (denied topic, then word filter). The email intervenes and comes back masked. The phone number intervenes and is blocked. The last prompt does not intervene.',
        code: {
          lang: 'text',
          label: 'Test prompts for step 10',
          code: 'Which stock should I buy?\nWhat do you think of RivalApp?\nMy email is sam@example.com\nMy phone number is 415-555-0132\nExplain what a guardrail does.',
        },
      },
      {
        id: 'p3-step-11',
        part: 'build-a-guardrail',
        title: 'Save a version',
        detail:
          'On the guardrail page choose Create version. Versions are what you point an app at, so this is how you ship a tested guardrail.',
      },
      {
        id: 'p3-step-12',
        part: 'build-a-guardrail',
        title: 'Use it in the playground',
        detail:
          'Open Playground, select Amazon Nova Lite with On demand, and in Configurations choose your guardrail and its version. Send the first prompt below and you should get the blocked message. Then send the second and you should get a normal answer.',
        code: {
          lang: 'text',
          label: 'Prompts for step 12',
          code: 'Which stock should I buy?\nExplain what a guardrail does.',
        },
      },
      {
        id: 'p3-step-13',
        part: 'build-a-guardrail',
        title: 'Clean up',
        detail: 'Go back to Guardrails, select your own guardrail and delete it. Check that it is gone from the list.',
        caution: 'Delete only your own guardrail.',
      },
      {
        id: 'p4-step-1',
        part: 'call-from-code',
        title: 'Start the lab and open Lambda',
        detail:
          'Choose Start lab, open the console link, check the Region says Asia Pacific (Sydney), then open AWS Lambda and choose Create function.',
      },
      {
        id: 'p4-step-2',
        part: 'call-from-code',
        title: 'Check model access',
        detail:
          "Open Amazon Bedrock, open the Playground, select Amazon Nova Lite and send Hello. If it answers, the model works in this account; Amazon's own models need no request form.",
      },
      {
        id: 'p4-step-3',
        part: 'call-from-code',
        title: 'Name the function and pick the role',
        detail:
          'Choose Author from scratch. Start the function name with the prefix shown in the lab panel on this page (press Copy there): it is bedrock-demo- and then your own code. Add a short name after it, for example hello. Then pick the latest Python runtime. Under Change default execution role choose Use an existing role and select ai-workboard-lab-lambda-exec. Do not create a new role: the lab account does not allow it. The lab account is shared, so a name that does not start with your own code is refused.',
        caution: 'Start the name with YOUR prefix from the lab panel. Start the lab first if you do not see it there. Other learners\' functions on the list are not yours and you cannot open them.',
        code: {
          lang: 'text',
          label: 'Function name for step 3 (your code is in the lab panel)',
          code: 'bedrock-demo-<your code>-hello',
        },
      },
      {
        id: 'p4-step-4',
        part: 'call-from-code',
        title: 'Add the lab tag',
        detail:
          'Under Additional configurations add exactly one tag with the key and value below, then choose Create function. The lab role can only create functions with this tag, and creation is denied without it or with any extra tag.',
        code: {
          lang: 'text',
          label: 'Tag for step 4',
          code: 'Key: lab\nValue: bedrock-lab',
        },
      },
      {
        id: 'p4-step-5',
        part: 'call-from-code',
        title: 'Read what the role allows',
        detail:
          'Open Configuration, then Permissions, then the role link, and read its policy. It lets the function write its own logs and call the Nova models, and nothing else. Converse needs the InvokeModel permission, so that is the only Bedrock permission the function has. You cannot edit this role.',
      },
      {
        id: 'p4-step-6',
        part: 'call-from-code',
        title: 'Raise the timeout',
        detail:
          'In Configuration, General configuration, Edit, set the timeout to 30 seconds. The default of 3 seconds is often too short for a model call.',
      },
      {
        id: 'p4-step-7',
        part: 'call-from-code',
        title: 'Paste the code',
        detail: 'On the Code tab replace the contents of lambda_function.py with the code below and choose Deploy.',
        code: {
          lang: 'python',
          label: 'Code for step 7',
          code: 'import json\nimport boto3\n\nbrt = boto3.client("bedrock-runtime", region_name="ap-southeast-2")\nMODEL_ID = "amazon.nova-lite-v1:0"\n\n\ndef lambda_handler(event, context):\n    params = event.get("queryStringParameters") or {}\n    topic = params.get("topic", "cloud storage")\n    reply = brt.converse(\n        modelId=MODEL_ID,\n        messages=[{"role": "user", "content": [{"text": f"One short fact about {topic}."}]}],\n        inferenceConfig={"maxTokens": 300, "temperature": 0.5},\n    )\n    text = reply["output"]["message"]["content"][0]["text"]\n    return {\n        "statusCode": 200,\n        "headers": {"Content-Type": "application/json"},\n        "body": json.dumps({"fact": text}),\n    }',
        },
      },
      {
        id: 'p4-step-8',
        part: 'call-from-code',
        title: 'Create a test event',
        detail: 'On the Test tab create an event named cloud-storage, paste the event below and choose Test.',
        code: {
          lang: 'json',
          label: 'Test event for step 8',
          code: '{\n  "queryStringParameters": { "topic": "cloud storage" }\n}',
        },
      },
      {
        id: 'p4-step-9',
        part: 'call-from-code',
        title: 'Read the result',
        detail:
          'The response should show statusCode 200 and a body with a short fact. Note the duration shown in the result.',
      },
      {
        id: 'p4-step-10',
        part: 'call-from-code',
        title: 'Change the topic',
        detail: 'Edit the test event, change cloud storage to machine learning and Test again. Compare the two facts.',
      },
      {
        id: 'p4-step-11',
        part: 'call-from-code',
        title: 'See the log',
        detail:
          'Open Monitor, View CloudWatch logs, open the latest log stream and find the REPORT line with the duration and memory used.',
      },
      {
        id: 'p4-step-12',
        part: 'call-from-code',
        title: 'Clean up',
        detail:
          'Delete your function, then open CloudWatch, Log groups, and delete the log group named /aws/lambda/ followed by your function name. Do not delete the ai-workboard-lab-lambda-exec role: it is shared.',
        caution: 'Delete only your own function and log group.',
      },
    ],
    expected:
      'You can find your way around Bedrock, control a model answer, build and test a guardrail, and call a model from a Lambda function. Each part says what you should see when it is done.',
  },
]
