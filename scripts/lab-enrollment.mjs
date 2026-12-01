#!/usr/bin/env node
/**
 * Enrol or remove a learner for the console labs (Cognito group membership), or list who is enrolled.
 *
 *   node scripts/lab-enrollment.mjs enroll learner@example.com
 *   node scripts/lab-enrollment.mjs remove learner@example.com
 *   node scripts/lab-enrollment.mjs list
 *   add --dry-run to print the AWS commands without running them
 *   add --username NAME to act on one exact Cognito user (no email lookup), for example Google_1234
 *   add --all to enrol every user that has the email (see below)
 *
 * Needs the AWS CLI signed in to the account that holds the learner pool. The learner must have signed in once
 * (so the account exists) and must sign in again after being enrolled, because the group travels in the sign-in
 * token. Removing a learner also signs them out of every Cognito session; a token they already hold stops working
 * within its lifetime (two hours). Settings can be overridden with LAB_USER_POOL_ID, LAB_GROUP and AWS_REGION.
 *
 * The email is looked up first (list-users), and the Cognito username it returns is what gets enrolled. That is
 * what makes Google and Microsoft learners work: their username is Google_<id> or Microsoft_<id>, not their email.
 * If no user has the email, nothing is changed. If several do (for example an email-and-password account and a
 * Google account), `enroll` stops and lists them; pick one with --username, or use --all for every one of them.
 * `remove` always takes access away from every user that has the email.
 */
import { execFileSync } from 'node:child_process'

const POOL = process.env.LAB_USER_POOL_ID ?? 'ap-southeast-2_c7KeScqI1'
const GROUP = process.env.LAB_GROUP ?? 'lab-learners'
const REGION = process.env.AWS_REGION ?? 'ap-southeast-2'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// A Cognito username has no whitespace; one that starts with "-" would be read as an option by the AWS CLI.
const USERNAME = /^[^\s-][^\s]{0,127}$/

const common = () => ['--user-pool-id', POOL, '--region', REGION]

/** Throws unless the email is usable. It goes inside a Cognito filter string, so quotes and backslashes are refused. */
export function checkEmail(email, hint = 'enroll learner@example.com') {
  if (!email || !EMAIL.test(email) || /["\\]/.test(email)) {
    throw new Error(`Give the learner's email address, for example: ${hint}`)
  }
}

export function checkUsername(username) {
  if (typeof username !== 'string' || !USERNAME.test(username)) {
    throw new Error('A Cognito username has no spaces and does not start with "-", for example Google_1234.')
  }
}

/** AWS CLI arguments that return the usernames of every user with this email, as a JSON list. */
export function lookupArgs(email) {
  checkEmail(email)
  return ['cognito-idp', 'list-users', ...common(), '--filter', `email = "${email}"`, '--query', 'Users[].Username', '--output', 'json']
}

/** The AWS CLI arguments for `list` (who is in the group), or for adding/removing one Cognito USERNAME. */
export function awsArgs(action, username) {
  if (action === 'list') {
    return ['cognito-idp', 'list-users-in-group', ...common(), '--group-name', GROUP, '--query', 'Users[].Attributes[?Name==`email`].Value[]', '--output', 'text']
  }
  if (action !== 'enroll' && action !== 'remove') throw new Error(`Unknown action "${action}". Use enroll, remove or list.`)
  checkUsername(username)
  const verb = action === 'enroll' ? 'admin-add-user-to-group' : 'admin-remove-user-from-group'
  return ['cognito-idp', verb, ...common(), '--username', username, '--group-name', GROUP]
}

/**
 * The AWS CLI arguments that end every Cognito session of a user and stop their refresh tokens from making new
 * ones. Run after a removal, so the learner cannot quietly sign back in with the old session. (A token that was
 * already issued still works until it expires, which is why the ID token lifetime is short.)
 */
export function signOutArgs(username) {
  checkUsername(username)
  return ['cognito-idp', 'admin-user-global-sign-out', ...common(), '--username', username]
}

/**
 * Decides which AWS commands to run. `run(args)` runs one AWS CLI call and returns its text output; it is used for
 * the email lookup only (never when `username` is given). Returns the ordered list of AWS argument arrays to run, or
 * throws an Error whose message says what to do. Nothing is changed when it throws.
 */
export function planActions({ action, email, username, all = false }, run) {
  if (action === 'list') return [awsArgs('list')]
  if (action !== 'enroll' && action !== 'remove') throw new Error(`Unknown action "${action}". Use enroll, remove or list.`)
  let usernames
  if (username !== undefined) {
    checkUsername(username)
    usernames = [username]
  } else {
    checkEmail(email, `${action} learner@example.com`)
    let found
    try {
      found = JSON.parse(run(lookupArgs(email)))
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error('The AWS CLI gave an answer this script cannot read (list-users).')
      throw err
    }
    if (!Array.isArray(found) || found.some((n) => typeof n !== 'string' || !USERNAME.test(n))) {
      throw new Error('The AWS CLI gave an answer this script cannot read (list-users).')
    }
    usernames = found
    if (usernames.length === 0) {
      throw new Error(
        `No user in the pool has the email ${email}. The learner must sign in once first; check the spelling (it must match the email on their account exactly).`,
      )
    }
    if (action === 'enroll' && usernames.length > 1 && !all) {
      throw new Error(
        `${usernames.length} users have the email ${email}: ${usernames.join(', ')}. Nothing was changed. Enrol one with --username NAME, or all of them with --all.`,
      )
    }
  }
  return usernames.flatMap((name) =>
    action === 'enroll' ? [awsArgs('enroll', name)] : [awsArgs('remove', name), signOutArgs(name)],
  )
}

/** The Cognito usernames a list of planned commands acts on (each appears once, in order). */
export function usernamesIn(commands) {
  const names = commands.map((args) => args[args.indexOf('--username') + 1]).filter((n, i, all) => n !== undefined && all.indexOf(n) === i)
  return names
}

function parseArgs(argv) {
  const flags = { dryRun: false, all: false, username: undefined }
  const words = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dry-run') flags.dryRun = true
    else if (a === '--all') flags.all = true
    else if (a === '--username') {
      i += 1
      flags.username = argv[i] ?? ''
    } else if (a.startsWith('--')) throw new Error(`Unknown option ${a}.`)
    else words.push(a)
  }
  return { ...flags, action: words[0], email: words[1] }
}

const show = (args) => ['aws', ...args].join(' ')
const awsRun = (args) => execFileSync('aws', args, { encoding: 'utf8' })

function main(argv) {
  let opts
  let commands
  try {
    opts = parseArgs(argv)
    if (opts.dryRun && opts.action !== 'list' && opts.username === undefined) {
      // A dry run makes no AWS call, so it cannot know the username: show the lookup, then the steps with a placeholder.
      if (opts.action !== 'enroll' && opts.action !== 'remove') throw new Error(`Unknown action "${opts.action}". Use enroll, remove or list.`)
      console.log(show(lookupArgs(opts.email)))
      console.log('Then, for each Username it returns (enroll stops if there are several, unless --all is given):')
      for (const args of planActions({ action: opts.action, username: 'USERNAME' })) console.log(show(args))
      return
    }
    commands = planActions(opts, awsRun)
  } catch (err) {
    console.error(String(err.stderr ?? err.message).trim())
    process.exitCode = 1
    return
  }
  if (opts.dryRun) {
    for (const args of commands) console.log(show(args))
    return
  }
  if (opts.action === 'list') {
    // Unchanged behaviour: a failed list shows the AWS error as it is.
    try {
      const out = awsRun(commands[0])
      console.log(out.trim() ? out.trim().split(/\s+/).join('\n') : '(nobody is enrolled yet)')
    } catch (err) {
      console.error(String(err.stderr ?? err.message).trim())
      process.exitCode = 1
    }
    return
  }
  const failed = []
  for (const args of commands) {
    try {
      awsRun(args)
    } catch (err) {
      // Carry on: a removal must still reach the other users with the email.
      failed.push(`${show(args)}\n  ${String(err.stderr ?? err.message).trim()}`)
    }
  }
  if (failed.length > 0) {
    console.error(`Some steps failed:\n${failed.join('\n')}`)
    process.exitCode = 1
    return
  }
  const who = usernamesIn(commands).join(', ')
  if (opts.action === 'enroll') console.log(`Enrolled: ${opts.email ?? who} (${who}). They need to sign in again before starting a lab.`)
  else console.log(`Removed: ${opts.email ?? who} (${who}). Signed out of every session. Any token already issued stops working within two hours.`)
}

if (process.argv[1]?.endsWith('lab-enrollment.mjs')) main(process.argv.slice(2))
