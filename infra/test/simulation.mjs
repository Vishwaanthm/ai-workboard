// IAM policy simulation helper. Read only: it never talks to AWS by itself.
//
//   node infra/test/simulation.mjs show              print the policy documents and the cases, ready to hand to a
//                                                    SimulateCustomPolicy runner (see infra/README.md)
//   node infra/test/simulation.mjs apply results.json   record AWS's answers in infra/test/simulation-cases.json
//
// results.json: { "ranAt": "<ISO date>", "results": { "<case id>": { "decision": "allowed|implicitDeny|explicitDeny",
// "missing": ["<context key>"] } } }
//
// The unit test (simulation.test.mjs) checks that the recorded answers match the intended ones and that the
// recording belongs to the policy files as they are now, so a policy edit without a new simulation fails the tests.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { novaVariant, readJson } from './policy-utils.mjs'

export const CASES_PATH = 'infra/test/simulation-cases.json'
export const ROLE_POLICY_PATH = 'infra/policies/learner-lab-role-policy.json'
export const LAMBDA_POLICY_PATH = 'infra/policies/learner-lab-lambda-policy.json'
export const SESSION_TEMPLATE_PATH = 'infra/policies/learner-lab-session-policy.template.json'

const sha256 = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Hash of the parsed documents, so reformatting a file does not count as a policy change. */
export function policyFingerprint() {
  return {
    rolePolicySha256: sha256(readJson(ROLE_POLICY_PATH)),
    lambdaPolicySha256: sha256(readJson(LAMBDA_POLICY_PATH)),
    sessionTemplateSha256: sha256(readJson(SESSION_TEMPLATE_PATH)),
  }
}

/**
 * The documents a case is run against: the inline role policy for its model set, the Lambda lab managed policy that is
 * attached to the same role, and the session policy with an expiry.
 */
export function policiesFor(data) {
  const full = readJson(ROLE_POLICY_PATH)
  const session = JSON.stringify(readJson(SESSION_TEMPLATE_PATH)).replace('__EXPIRES_AT__', data.sessionTimes.expiresAt)
  return {
    nova: JSON.stringify(novaVariant(full)),
    'nova-haiku': JSON.stringify(full),
    lambda: JSON.stringify(readJson(LAMBDA_POLICY_PATH)),
    session,
  }
}

const CONTEXT_TYPES = {
  'aws:TagKeys': 'stringList',
  'aws:CurrentTime': 'date',
  'lambda:VpcIds': 'stringList',
  'lambda:Layer': 'stringList',
}

/**
 * The SimulateCustomPolicy input for one case. The identity policies are the inline policy of the model set PLUS the
 * managed Lambda policy (the API takes several policies and evaluates them together, like attached policies). The session
 * policy goes in as a permissions boundary.
 */
export function buildRequest(c, data, policies = policiesFor(data)) {
  if (!(c.res in data.arns)) throw new Error(`${c.id}: unknown resource alias ${c.res}`)
  const merged = {}
  for (const name of c.ctx) {
    if (!(name in data.contexts)) throw new Error(`${c.id}: unknown context alias ${name}`)
    Object.assign(merged, data.contexts[name])
  }
  if (c.session !== 'none') merged['aws:CurrentTime'] = data.sessionTimes[c.session]
  const request = {
    PolicyInputList: [policies[c.set], policies.lambda],
    ActionNames: [c.action],
    ResourceArns: [data.arns[c.res]],
    ContextEntries: Object.entries(merged).map(([key, value]) => ({
      ContextKeyName: key,
      ContextKeyValues: Array.isArray(value) ? value : [value],
      ContextKeyType: CONTEXT_TYPES[key] ?? 'string',
    })),
  }
  if (c.session !== 'none') request.PermissionsBoundaryPolicyInputList = [policies.session]
  return request
}

export const isAllowed = (decision) => decision === 'allowed'

function main(argv) {
  const [command, file] = argv
  const data = JSON.parse(readFileSync(CASES_PATH, 'utf8'))
  if (command === 'show') {
    console.log(JSON.stringify({ policies: policiesFor(data), data }))
    return 0
  }
  if (command === 'apply' && file) {
    const input = JSON.parse(readFileSync(file, 'utf8'))
    for (const c of data.cases) {
      const r = input.results[c.id]
      if (!r) throw new Error(`no result for case ${c.id}`)
      c.aws = { decision: r.decision, ...(r.missing?.length ? { missingContext: r.missing } : {}) }
    }
    data.run = {
      ranAt: input.ranAt,
      tool: 'iam:SimulateCustomPolicy via the AWS MCP server (read only, nothing created)',
      ...policyFingerprint(),
    }
    writeFileSync(CASES_PATH, `${JSON.stringify(data, null, 2)}\n`)
    console.log(`recorded ${data.cases.length} results`)
    return 0
  }
  console.error('usage: node infra/test/simulation.mjs show | apply <results.json>')
  return 2
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop())) {
  process.exit(main(process.argv.slice(2)))
}
