import { config as loadEnv } from 'dotenv'
import { loadConfig } from './config'
import { startWorker } from './worker'

loadEnv({ path: ['.env.local', '.env'], quiet: true })

startWorker(loadConfig())
  .then((worker) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.on(signal, () => {
        void worker.stop().finally(() => process.exit(0))
      })
    }
  })
  .catch((error) => {
    console.error('[worker] failed to start:', error instanceof Error ? error.message : error)
    process.exit(1)
  })
