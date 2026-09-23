import { execFile } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { promisify } from 'node:util'
import { DATA_DIR, db } from './db.ts'

// Daily backup: a consistent DB snapshot (`vacuum into` works while the app runs) + uploads in one tar.gz.
// The newest BACKUP_KEEP stay in DATA_DIR/backups; that survives bad deploys and deletes, not losing the volume,
// so with BACKUP_S3_URL set each archive is also pushed to S3 / R2 / MinIO.
export const BACKUP_DIR = path.join(DATA_DIR, 'backups')
const SNAPSHOT = 'backup.db'
const DONE = path.join(BACKUP_DIR, 'last-ok')

export async function backup(now = new Date()) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  const snap = path.join(DATA_DIR, SNAPSHOT)
  fs.rmSync(snap, { force: true })
  db.prepare('vacuum into ?').run(snap)
  const file = path.join(BACKUP_DIR, `specdrop-${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}.tar.gz`)
  try {
    // written under a temp name: a failed or killed tar never looks like a finished archive
    await promisify(execFile)('tar', ['czf', `${file}.part`, '-C', DATA_DIR, SNAPSHOT, 'uploads'])
    fs.renameSync(`${file}.part`, file)
  } finally {
    fs.rmSync(snap, { force: true })
    fs.rmSync(`${file}.part`, { force: true })
  }
  const keep = Number(process.env.BACKUP_KEEP ?? 3)
  for (const old of backups().slice(0, -Math.max(1, keep))) fs.rmSync(path.join(BACKUP_DIR, old))
  if (process.env.BACKUP_S3_URL) await upload(file)
  fs.writeFileSync(DONE, file) // only a fully finished backup (incl. upload) resets the schedule; failures retry
  return file
}

const backups = () => (fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.tar.gz')).sort() : [])

// Deploys restart the app often, so "every N hours" is measured from the last finished backup, not from boot.
export function backupDue(hours: number, now = Date.now()) {
  return !fs.existsSync(DONE) || now - fs.statSync(DONE).mtimeMs >= hours * 3600_000
}

// AWS Signature V4 for one S3 request (path-style URL), payload left unsigned so big archives stream from disk.
export function sign(method: string, url: URL, headers: Record<string, string>, date: Date, keyId: string, secret: string, region: string) {
  const amzDate = date.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const scope = `${amzDate.slice(0, 8)}/${region}/s3/aws4_request`
  const h: Record<string, string> = { host: url.host, 'x-amz-date': amzDate }
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = v.trim()
  const names = Object.keys(h).sort()
  const canonical = [method, url.pathname, '', ...names.map((n) => `${n}:${h[n]}`), '', names.join(';'), h['x-amz-content-sha256']].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n')
  let key: Buffer | string = `AWS4${secret}`
  for (const part of scope.split('/')) key = createHmac('sha256', key).update(part).digest()
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  return { ...h, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }
}

function upload(file: string) {
  const url = new URL(`${process.env.BACKUP_S3_URL!.replace(/\/$/, '')}/${path.basename(file)}`)
  const headers = sign('PUT', url, { 'content-length': String(fs.statSync(file).size), 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
    new Date(), process.env.BACKUP_S3_KEY_ID ?? '', process.env.BACKUP_S3_SECRET ?? '', process.env.BACKUP_S3_REGION ?? 'auto')
  return new Promise<void>((resolve, reject) => {
    const req = (url.protocol === 'http:' ? http : https).request(url, { method: 'PUT', headers }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d)).on('end', () =>
        res.statusCode! < 300 ? resolve() : reject(new Error(`S3 upload failed: ${res.statusCode} ${body.slice(0, 300)}`)))
    })
    req.on('error', reject).setTimeout(60_000, () => req.destroy(new Error('S3 upload timed out')))
    fs.createReadStream(file).on('error', reject).pipe(req)
  })
}
