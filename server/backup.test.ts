import { test, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-backup-'))
process.env.DATA_DIR = DATA_DIR
const { db, UPLOADS } = await import('./db.ts')
const { BACKUP_DIR, backup, backupDue, sign } = await import('./backup.ts')

test('archive holds a restorable DB snapshot and the uploads; old archives are pruned', async () => {
  db.prepare(`insert into users (id, email, password, admin, created_at) values ('u1', 'a@x', 's:h', 0, '')`).run()
  fs.mkdirSync(path.join(UPLOADS, 't1', 'f1'), { recursive: true })
  fs.writeFileSync(path.join(UPLOADS, 't1', 'f1', 'a.txt'), 'hello')
  expect(backupDue(24)).toBe(true)
  for (const day of [1, 2, 3, 4]) await backup(new Date(`2026-01-0${day}T10:00:00Z`))
  expect(fs.readdirSync(BACKUP_DIR).filter((f) => f !== 'last-ok')).toEqual(['specdrop-20260102T100000.tar.gz', 'specdrop-20260103T100000.tar.gz', 'specdrop-20260104T100000.tar.gz'])
  expect(fs.existsSync(path.join(DATA_DIR, 'backup.db'))).toBe(false)
  expect(backupDue(24)).toBe(false)
  expect(backupDue(24, Date.now() + 25 * 3600_000)).toBe(true)

  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'specdrop-restore-'))
  execFileSync('tar', ['xzf', path.join(BACKUP_DIR, 'specdrop-20260104T100000.tar.gz'), '-C', out])
  expect(fs.readFileSync(path.join(out, 'uploads', 't1', 'f1', 'a.txt'), 'utf8')).toBe('hello')
  expect(new DatabaseSync(path.join(out, 'backup.db')).prepare('select email from users').all()).toEqual([{ email: 'a@x' }])
})

// Example from the AWS docs: "Example: GET Object" in "Signature Calculations for the Authorization Header".
test('SigV4 matches the AWS reference example', () => {
  const h = sign('GET', new URL('https://examplebucket.s3.amazonaws.com/test.txt'), {
    Range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  }, new Date('2013-05-24T00:00:00Z'), 'AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'us-east-1')
  expect(h.authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, '
    + 'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
})

test('uploads each archive to BACKUP_S3_URL, fails loudly on an error status', async () => {
  const got: { url?: string; auth?: string; bytes: number }[] = []
  let status = 200
  const s3 = http.createServer((req, res) => {
    const hit = { url: req.url, auth: req.headers.authorization, bytes: 0 }
    req.on('data', (d) => (hit.bytes += d.length)).on('end', () => { got.push(hit); res.writeHead(status).end('<Error>denied</Error>') })
  })
  await new Promise<void>((r) => s3.listen(0, r))
  Object.assign(process.env, { BACKUP_S3_URL: `http://127.0.0.1:${(s3.address() as any).port}/bucket/specdrop/`, BACKUP_S3_KEY_ID: 'KEY', BACKUP_S3_SECRET: 'S' })
  try {
    const file = await backup(new Date('2026-02-01T00:00:00Z'))
    expect(got[0]).toMatchObject({ url: '/bucket/specdrop/specdrop-20260201T000000.tar.gz', bytes: fs.statSync(file).size })
    expect(got[0].auth).toMatch(/^AWS4-HMAC-SHA256 Credential=KEY\/20\d{6}\/auto\/s3\/aws4_request, SignedHeaders=content-length;host;/)
    status = 403
    expect(backupDue(24)).toBe(false)
    fs.utimesSync(path.join(BACKUP_DIR, 'last-ok'), 0, 0)
    await expect(backup(new Date('2026-02-02T00:00:00Z'))).rejects.toThrow('S3 upload failed: 403 <Error>denied</Error>')
    expect(backupDue(24)).toBe(true) // a failed upload is retried on the next tick, not a day later
  } finally {
    delete process.env.BACKUP_S3_URL
    s3.close()
  }
})
