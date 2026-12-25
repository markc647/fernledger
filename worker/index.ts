import { app } from './app'
import { BACKUP_CARRY_ON_CRON, BACKUP_CRON, continueBackup, startBackup } from './backup'
import { logEvent } from './log'
import { BACKUP_CHUNKS, continueRerun, CRON_CHUNKS } from './rule-rerun'
import { SYNC_CRON, syncAll } from './sync'

export default {
  fetch: app.fetch,

  async scheduled(controller, env) {
    logEvent('cron.run')
    // Akahu Sync has the morning cron to itself: its Accounts can spend most of the invocation's 50 D1 queries (MAX_QUERIES), so
    // nothing else runs beside it. It does nothing at all unless both Akahu tokens are set and an Account is linked (ADR 0008), so
    // a deployment that imports CSVs costs no query here. A failed Sync is not retried by a cron: it waits for
    // tomorrow's, or the Admin's "Run a Sync now".
    if (controller.cron === SYNC_CRON) {
      await syncAll(env, new Date(controller.scheduledTime))
      return
    }
    // The weekly cron starts a backup, and the carry-on cron only carries on an unfinished one (one R2 read when there is none).
    // The daily 15:00 cron carries on both a backup and a Rules re-run that is running. Each costs one query when there is nothing
    // to do. A re-run does fewer chunks in a run that is carrying a backup on too, which already has the invocation's encoding and hashing to do.
    if (controller.cron === BACKUP_CRON) {
      await startBackup(env, controller.scheduledTime)
    } else if (controller.cron === BACKUP_CARRY_ON_CRON) {
      await continueBackup(env)
    } else {
      const carriedOn = await continueBackup(env)
      await continueRerun(env.DB, carriedOn ? BACKUP_CHUNKS : CRON_CHUNKS)
    }
  },
} satisfies ExportedHandler<Env>
