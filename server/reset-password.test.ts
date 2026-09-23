import { test, expect } from 'vitest'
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
  const b = resetPassword(' BOB@x.dev ')
  expect(b.email).toBe('bob@x.dev')
  expect(verifyPassword(b.password, hash('bob@x.dev'))).toBe(true)
  expect(() => resetPassword('ghost')).toThrow('No such user. Users: boss@x.dev, bob@x.dev')
})
