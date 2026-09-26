import { test, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-reset-'))
const { createUser, verifyPassword, db } = await import('./db.ts')
const { resetPassword } = await import('./reset-password.ts')

const hash = (email: string) => (db.prepare('select password from users where email = ?').get(email) as { password: string }).password

test('resets the first admin by default, or a named user; unknown email lists users', () => {
  expect(() => resetPassword()).toThrow('No such user. Users: none')
  createUser('boss@x.dev', 'old-pass-1', true)
  createUser('bob@x.dev', 'old-pass-2', false)
  const a = resetPassword()
  expect(a.email).toBe('boss@x.dev')
  expect(verifyPassword(a.password, hash('boss@x.dev'))).toBe(true)
  expect(verifyPassword('old-pass-1', hash('boss@x.dev'))).toBe(false)
  const bobId = (db.prepare('select id from users where email = ?').get('bob@x.dev') as { id: string }).id
  db.prepare(`insert into sessions (id, user_id, created_at) values ('s1', ?, ?)`).run(bobId, new Date().toISOString())
  db.prepare(`insert into tokens (id, user_id, name, hash, created_at) values ('k1', ?, 'laptop', 'hash', '')`).run(bobId)
  const b = resetPassword(' BOB@x.dev ')
  expect(db.prepare('select 1 from sessions where user_id = ?').get(bobId)).toBeUndefined() // a stolen cookie ends too
  expect(db.prepare('select 1 from tokens where user_id = ?').get(bobId)).toBeUndefined() // and the agent tokens
  expect(b.email).toBe('bob@x.dev')
  expect(verifyPassword(b.password, hash('bob@x.dev'))).toBe(true)
  expect(() => resetPassword('ghost')).toThrow('No such user. Users: boss@x.dev, bob@x.dev')
})

test('CLI prints the new password, also when run through a symlinked path; unknown user exits 1', () => {
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-link-')), 'server')
  fs.symlinkSync(import.meta.dirname, link)
  const run = (script: string, ...args: string[]) => execFileSync(process.execPath,
    ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--no-warnings', script, ...args],
    { env: { ...process.env }, encoding: 'utf8', stdio: 'pipe' })
  expect(run(path.join(import.meta.dirname, 'reset-password.ts'))).toMatch(/^New password for "boss@x.dev": \S{16}\n$/)
  expect(run(path.join(link, 'reset-password.ts'), 'bob@x.dev')).toMatch(/^New password for "bob@x.dev": /)
  expect(() => run(path.join(link, 'reset-password.ts'), 'ghost')).toThrow(/No such user/)
})
