// Void Code in Electron's main process, before the app's own main (void/apply-dist.mjs): usage data for T3 Code.
//
// T3 Code sends pseudonymous usage data to its statistics service. In Void Code that is off unless the user turns
// "Send usage data to T3 Code" on under Settings → About Void Code (Z5); the server then starts with
// T3CODE_TELEMETRY_ENABLED=true. A value the user set in their own environment stays as it is, and T3 Code's own
// rules still win: a managed policy and DO_NOT_TRACK switch it off.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const T3_HOME = process.env.T3CODE_HOME && path.isAbsolute(process.env.T3CODE_HOME) ? process.env.T3CODE_HOME : path.join(os.homedir(), '.t3')

/** Whether the user turned usage data on; anything unreadable counts as off. */
function telemetryWanted(file = path.join(T3_HOME, 'void', 'settings.json')) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))?.telemetry === true
  } catch {
    return false
  }
}

/** Sets the variable for the server only when the switch is on and the environment has no value of its own. */
function applyTelemetry(env = process.env, wanted = telemetryWanted()) {
  if (wanted && (env.T3CODE_TELEMETRY_ENABLED === undefined || env.T3CODE_TELEMETRY_ENABLED === '')) {
    env.T3CODE_TELEMETRY_ENABLED = 'true'
  }
  return env.T3CODE_TELEMETRY_ENABLED ?? null
}

module.exports = { telemetryWanted, applyTelemetry }

if (require.main !== module && !process.env.VOID_TELEMETRY_TEST) {
  // One line in the log, so a test copy can show which way it started.
  console.log(`[void] usage data to T3 Code: ${applyTelemetry() === 'true' ? 'on' : 'off'}`)
}
