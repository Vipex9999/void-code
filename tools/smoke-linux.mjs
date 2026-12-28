// Starts a packaged Void Code on Linux (the AppImage, or the program of the installed .deb) against throwaway folders and
// checks what a user would see (tools/lib/smoke-core.mjs has the walk and what it leaves in <out dir>). Here: its links
// in mimeapps.list, its start entry, and the end by process group. Wants a screen: xvfb-run and dbus-run-session.
//   node tools/smoke-linux.mjs <exe> <seed statev2.sqlite> <out dir> [de|en]
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { endCopy } from './lib/isolated-app.mjs'
import { smoke, smokeArguments } from './lib/smoke-core.mjs'

const OWN_ENTRY = 'dev.vpex.voidcode.desktop'

/** @type {Parameters<typeof smoke>[1]} */
const linux = {
  platform: 'linux',
  paintSwitches: [],
  spawnOptions: { detached: true },
  async stop(child, root) {
    if (!(await endCopy(child, path.join(root, 'home')))) console.log('INFO something of the copy is still running')
  },
  traces({ outDir, env }) {
    // What opens a link, as the desktop itself answers in the copy's folders.
    const opens = scheme => {
      try {
        return execFileSync('xdg-mime', ['query', 'default', `x-scheme-handler/${scheme}`], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      } catch (error) {
        return `xdg-mime: ${error.code ?? error.status}`
      }
    }
    const read = file => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
    const before = opens('t3code')
    return {
      check(check) {
        const applications = path.join(env.XDG_DATA_HOME, 'applications')
        const entries = fs.existsSync(applications) ? fs.readdirSync(applications).sort() : []
        const lists = [path.join(env.XDG_CONFIG_HOME, 'mimeapps.list'), path.join(applications, 'mimeapps.list')]
        fs.writeFileSync(path.join(outDir, 'links.txt'), [entries.join('\n'), read(path.join(applications, OWN_ENTRY)), ...lists.map(file => `${path.basename(path.dirname(file))}/mimeapps.list\n${read(file)}`)].join('\n----\n'))
        check('voidcode:// belongs to this app', opens('voidcode') === OWN_ENTRY, opens('voidcode'))
        // Void Code only borrows t3code:// for a sign-in in the browser (void/desktop/links-linux.cjs).
        check('t3code:// is left as it was', opens('t3code') === before && !lists.some(file => /x-scheme-handler\/t3code/.test(read(file))), opens('t3code'))
        // xdg-open and xdg-mime read the path only up to its first space, and the .deb lies in "/opt/Void Code".
        check('xdg-open can start the app', /^Exec=[^\s"]+ %U$/m.test(read(path.join(applications, OWN_ENTRY))), /^Exec=.*$/m.exec(read(path.join(applications, OWN_ENTRY)))?.[0])
        check('its start entries carry its own name', entries.includes(OWN_ENTRY) && !entries.some(name => /t3tools|t3code/i.test(name)), entries.join(', '))
      },
    }
  },
}

process.exitCode = (await smoke(smokeArguments(), linux)) ? 0 : 1
