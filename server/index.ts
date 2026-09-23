import { serve } from '@hono/node-server'
import { app, report } from './app.ts'
import { backup, backupDue } from './backup.ts'
import { db } from './db.ts'

const port = Number(process.env.PORT ?? 3000)
const server = serve({ fetch: app.fetch, port }, () =>
  console.log(`specdrop on http://localhost:${port}, error reporting ${URL.parse(process.env.BUGSINK_DSN ?? '') ? 'on' : 'off'}`))

const hours = Number(process.env.BACKUP_HOURS ?? 24)
const runBackup = () => backup().then(
  (file) => console.log(`backup written: ${file}${process.env.BACKUP_S3_URL ? ' (uploaded)' : ''}`),
  (err) => { console.error('backup failed', err); report(err, 'backup', 'CRON') },
)
if (hours > 0) setInterval(() => backupDue(hours) && runBackup(), 10 * 60_000).unref()

// Deploys stop the old container with SIGTERM: finish in-flight requests, close the DB, exit before Docker's SIGKILL.
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  server.close(() => { db.close(); process.exit(0) })
  setTimeout(() => process.exit(0), 8000).unref()
})
