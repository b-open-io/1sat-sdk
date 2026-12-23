/**
 * CLI entry. Must set DOTENV_CONFIG_QUIET before any import that pulls in
 * @bsv/wallet-toolbox (Setup / MonitorDaemon call dotenv.config() at load).
 */

import { reserveStdout } from './stdout.js'

process.env.DOTENV_CONFIG_QUIET = 'true'

// Before main.ts loads the packages that log.
if (process.argv.includes('--json')) reserveStdout()

await import('./main.ts')
