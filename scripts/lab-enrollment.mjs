#!/usr/bin/env node
/**
 * Enrol or remove a learner for the console labs (Cognito group membership), or list who is enrolled.
 *
 *   node scripts/lab-enrollment.mjs enroll learner@example.com
 *   node scripts/lab-enrollment.mjs remove learner@example.com
 *   node scripts/lab-enrollment.mjs list
 *   add --dry-run to print the AWS command without running it
 *
 * Needs the AWS CLI signed in to the account that holds the learner pool. The learner must have signed in once
 * (so the account exists) and must sign in again after being enrolled, because the group travels in the sign-in
 * token. Removing a learner also signs them out of every Cognito session; a token they already hold stops working
 * within its lifetime (two hours). Settings can be overridden with LAB_USER_POOL_ID, LAB_GROUP and AWS_REGION.
 */
import { execFileSync } from 'node:child_process'

const POOL = process.env.LAB_USER_POOL_ID ?? 'ap-southeast-2_c7KeScqI1'
const GROUP = process.env.LAB_GROUP ?? 'lab-learners'
const REGION = process.env.AWS_REGION ?? 'ap-southeast-2'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The AWS CLI arguments for one action. Throws on a missing or malformed address. */
export function awsArgs(action, email) {
  const common = ['--user-pool-id', POOL, '--region', REGION]
  if (action === 'list') {
    return ['cognito-idp', 'list-users-in-group', ...common, '--group-name', GROUP, '--query', 'Users[].Attributes[?Name==`email`].Value[]', '--output', 'text']
  }
  if (action !== 'enroll' && action !== 'remove') throw new Error(`Unknown action "${action}". Use enroll, remove or list.`)
  if (!email || !EMAIL.test(email)) throw new Error("Give the learner's email address, for example: enroll learner@example.com")
  const verb = action === 'enroll' ? 'admin-add-user-to-group' : 'admin-remove-user-from-group'
  return ['cognito-idp', verb, ...common, '--username', email, '--group-name', GROUP]
}

/**
 * The AWS CLI arguments that end every Cognito session of a learner and stop their refresh tokens from making new
 * ones. Run after a removal, so the learner cannot quietly sign back in with the old session. (A token that was
 * already issued still works until it expires, which is why the ID token lifetime is short.)
 */
export function signOutArgs(email) {
  if (!email || !EMAIL.test(email)) throw new Error("Give the learner's email address, for example: remove learner@example.com")
  return ['cognito-idp', 'admin-user-global-sign-out', '--user-pool-id', POOL, '--region', REGION, '--username', email]
}

function main(argv) {
  const dryRun = argv.includes('--dry-run')
  const [action, email] = argv.filter((a) => !a.startsWith('--'))
  let args
  try {
    args = awsArgs(action, email)
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
    return
  }
  if (dryRun) {
    console.log(['aws', ...args].join(' '))
    if (action === 'remove') console.log(['aws', ...signOutArgs(email)].join(' '))
    return
  }
  try {
    const out = execFileSync('aws', args, { encoding: 'utf8' })
    if (action === 'list') console.log(out.trim() ? out.trim().split(/\s+/).join('\n') : '(nobody is enrolled yet)')
    else if (action === 'enroll') console.log(`Enrolled: ${email}. They need to sign in again before starting a lab.`)
    else {
      console.log(`Removed: ${email}.`)
      // End their sessions too, so the removal is not undone by a refresh token. Their current ID token stops working
      // by itself within its lifetime (two hours).
      execFileSync('aws', signOutArgs(email), { encoding: 'utf8' })
      console.log('Signed out of every session. Any token already issued stops working within two hours.')
    }
  } catch (err) {
    console.error(String(err.stderr ?? err.message).trim())
    process.exitCode = 1
  }
}

if (process.argv[1]?.endsWith('lab-enrollment.mjs')) main(process.argv.slice(2))
