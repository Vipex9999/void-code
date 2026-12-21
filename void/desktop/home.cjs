// Which data folder and profile Void Code uses, decided before anything of the app runs (see apply-dist.mjs).
const os = require('node:os')
const path = require('node:path')

const voidHome = (env = process.env, home = os.homedir()) =>
  env.VOIDCODE_HOME && path.isAbsolute(env.VOIDCODE_HOME) ? env.VOIDCODE_HOME : path.join(home, '.void')

module.exports = { voidHome, profileName: process.env.VOIDCODE_PROFILE || 'void-code', moving: false, legacy: null }
