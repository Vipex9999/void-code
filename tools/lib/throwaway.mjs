// Whether this is one of the machines GitHub lends for a single run. The tests that install, end and remove the real
// Void Code, click, or write to the clipboard ask here first. GITHUB_ACTIONS alone is not enough for that: it is a word
// anybody can set, for example to try a step of a release at home, and those tests would then end the Void Code in use.
// The account comes from the system itself, not from the environment.
import os from 'node:os'

const ACCOUNTS = { win32: 'runneradmin', linux: 'runner', darwin: 'runner' }

export const isThrowaway = ({ env = process.env, platform = process.platform, account = os.userInfo().username } = {}) =>
  env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' && account === ACCOUNTS[platform]
