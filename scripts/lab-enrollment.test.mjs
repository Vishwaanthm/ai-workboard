// @vitest-environment node
// Offline checks of the enrollment script. `run` is a fake AWS CLI: nothing here calls AWS.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { awsArgs, lookupArgs, planActions, signOutArgs, usernamesIn } from './lab-enrollment.mjs'

const SCRIPT = fileURLToPath(new URL('./lab-enrollment.mjs', import.meta.url))
const EMAIL = 'learner@example.com'
const reply = (...names) => vi.fn(() => JSON.stringify(names))
const verbs = (commands) => commands.map((c) => c[1])
const usernameOf = (args) => args[args.indexOf('--username') + 1]

describe('looking the user up by email', () => {
  it('asks Cognito for the usernames that have the email', () => {
    const args = lookupArgs(EMAIL)
    expect(args.slice(0, 2)).toEqual(['cognito-idp', 'list-users'])
    expect(args[args.indexOf('--filter') + 1]).toBe(`email = "${EMAIL}"`)
    expect(args[args.indexOf('--query') + 1]).toBe('Users[].Username')
    expect(args[args.indexOf('--output') + 1]).toBe('json')
  })

  it('refuses an email that could break out of the filter string', () => {
    for (const bad of ['a"b@example.com', 'a\\b@example.com', 'a@b.com" OR email = "x', 'nope', '']) {
      expect(() => lookupArgs(bad)).toThrow()
      expect(() => planActions({ action: 'enroll', email: bad }, vi.fn())).toThrow()
    }
  })
})

describe('enroll', () => {
  it('enrols the username the lookup returns for an email-and-password user', () => {
    const run = reply('b1f2c3d4-0000-4000-8000-000000000001')
    const commands = planActions({ action: 'enroll', email: EMAIL }, run)
    expect(run).toHaveBeenCalledTimes(1)
    expect(commands).toHaveLength(1)
    expect(verbs(commands)).toEqual(['admin-add-user-to-group'])
    expect(usernameOf(commands[0])).toBe('b1f2c3d4-0000-4000-8000-000000000001')
  })

  it('enrols a Google user by the Google_ username, never by the email', () => {
    const commands = planActions({ action: 'enroll', email: EMAIL }, reply('Google_109876543210'))
    expect(usernameOf(commands[0])).toBe('Google_109876543210')
    expect(commands.flat()).not.toContain(EMAIL)
  })

  it('stops with a clear message when nobody has the email, and changes nothing', () => {
    expect(() => planActions({ action: 'enroll', email: EMAIL }, reply())).toThrow(/No user in the pool has the email/)
  })

  it('refuses to guess when several users share the email, and lists them', () => {
    const run = reply('Google_1', 'native-uuid')
    expect(() => planActions({ action: 'enroll', email: EMAIL }, run)).toThrow(/Google_1, native-uuid/)
    expect(() => planActions({ action: 'enroll', email: EMAIL }, run)).toThrow(/--username/)
  })

  it('--all enrols every user with the email', () => {
    const commands = planActions({ action: 'enroll', email: EMAIL, all: true }, reply('Google_1', 'native-uuid'))
    expect(usernamesIn(commands)).toEqual(['Google_1', 'native-uuid'])
    expect(commands.map(usernameOf)).toEqual(['Google_1', 'native-uuid'])
    expect(verbs(commands)).toEqual(['admin-add-user-to-group', 'admin-add-user-to-group'])
  })

  it('--username acts on that user without any lookup', () => {
    const run = vi.fn(() => {
      throw new Error('the lookup must not run')
    })
    const commands = planActions({ action: 'enroll', username: 'Microsoft_42' }, run)
    expect(run).not.toHaveBeenCalled()
    expect(usernameOf(commands[0])).toBe('Microsoft_42')
  })

  it('rejects a --username that is not a plain Cognito username', () => {
    for (const bad of ['', 'two words', '--region', '-x']) {
      expect(() => planActions({ action: 'enroll', username: bad }, vi.fn())).toThrow(/username/i)
    }
  })

  it('rejects a lookup answer it cannot trust', () => {
    expect(() => planActions({ action: 'enroll', email: EMAIL }, () => 'not json')).toThrow(/cannot read/)
    expect(() => planActions({ action: 'enroll', email: EMAIL }, () => '{"a":1}')).toThrow(/cannot read/)
    expect(() => planActions({ action: 'enroll', email: EMAIL }, () => JSON.stringify(['--region']))).toThrow(/cannot read/)
  })
})

describe('remove', () => {
  it('takes access away from every user with the email and signs each one out', () => {
    const commands = planActions({ action: 'remove', email: EMAIL }, reply('Google_1', 'native-uuid'))
    expect(verbs(commands)).toEqual([
      'admin-remove-user-from-group',
      'admin-user-global-sign-out',
      'admin-remove-user-from-group',
      'admin-user-global-sign-out',
    ])
    expect(commands.map(usernameOf)).toEqual(['Google_1', 'Google_1', 'native-uuid', 'native-uuid'])
  })

  it('does nothing and says so when nobody has the email', () => {
    expect(() => planActions({ action: 'remove', email: EMAIL }, reply())).toThrow(/No user in the pool has the email/)
  })

  it('--username removes and signs out that user without a lookup', () => {
    const run = vi.fn()
    const commands = planActions({ action: 'remove', username: 'Google_7' }, run)
    expect(run).not.toHaveBeenCalled()
    expect(verbs(commands)).toEqual(['admin-remove-user-from-group', 'admin-user-global-sign-out'])
  })
})

describe('list and the argument builders', () => {
  it('list needs no lookup', () => {
    const run = vi.fn()
    const commands = planActions({ action: 'list' }, run)
    expect(run).not.toHaveBeenCalled()
    expect(commands).toHaveLength(1)
    expect(commands[0].slice(0, 2)).toEqual(['cognito-idp', 'list-users-in-group'])
    expect(awsArgs('list')).toEqual(commands[0])
  })

  it('builds the group and sign-out calls from a username', () => {
    expect(usernameOf(awsArgs('enroll', 'Google_1'))).toBe('Google_1')
    expect(signOutArgs('Google_1').slice(0, 2)).toEqual(['cognito-idp', 'admin-user-global-sign-out'])
    expect(() => awsArgs('delete', 'x')).toThrow(/Unknown action/)
  })
})

describe('the command line', () => {
  const cli = (...args) => {
    try {
      return { out: execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', stdio: 'pipe' }), code: 0 }
    } catch (err) {
      return { out: String(err.stdout) + String(err.stderr), code: err.status }
    }
  }

  it('--dry-run for an email prints the lookup and a placeholder, and calls no AWS', () => {
    const { out, code } = cli('enroll', EMAIL, '--dry-run')
    expect(code).toBe(0)
    expect(out).toContain('aws cognito-idp list-users')
    expect(out).toContain('admin-add-user-to-group')
    expect(out).toContain('USERNAME')
  })

  it('--dry-run with --username prints the exact commands', () => {
    const { out, code } = cli('remove', '--username', 'Google_9', '--dry-run')
    expect(code).toBe(0)
    expect(out).toContain('admin-remove-user-from-group')
    expect(out).toContain('admin-user-global-sign-out')
    expect(out).toContain('Google_9')
    expect(out).not.toContain('list-users')
  })

  it('a bad email fails before any AWS call', () => {
    const { out, code } = cli('enroll', 'a"b@example.com')
    expect(code).toBe(1)
    expect(out).toMatch(/email address/)
  })
})
