import { serve } from '@hono/node-server'
import { app, report } from './app.ts'
import { backup, backupDue } from './backup.ts'
import { autoArchive, db } from './db.ts'

const port = Number(process.env.PORT ?? 3000)
const server = serve({ fetch: app.fetch, port }, () =>
  console.log(`specdrop on http://localhost:${port}, error reporting ${URL.parse(process.env.BUGSINK_DSN ?? '') ? 'on' : 'off'}`))

const hours = Number(process.env.BACKUP_HOURS ?? 24)
// ponytail: in-process guard only; two containers could both back up in the few seconds a deploy overlaps them
let running = false
const runBackup = () => {
  running = true
  backup().then(
    (file) => console.log(`backup written: ${file}${process.env.BACKUP_S3_URL ? ' (uploaded)' : ''}`),
    (err) => { console.error('backup failed', err); report(err, 'backup', 'CRON') },
  ).finally(() => { running = false })
}
if (hours > 0) setInterval(() => !running && backupDue(hours) && runBackup(), 10 * 60_000).unref()

// project settings → auto-archive: done tasks leave their project's list after N days
const archiveDone = () => { try { autoArchive() } catch (err) { report(err as Error, 'auto-archive', 'CRON') } }
archiveDone()
setInterval(archiveDone, 10 * 60_000).unref()

// Deploys stop the old container with SIGTERM: finish in-flight requests, close the DB, exit before Docker's SIGKILL.
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  server.close(() => { db.close(); process.exit(0) })
  setTimeout(() => process.exit(0), 8000).unref()
})
