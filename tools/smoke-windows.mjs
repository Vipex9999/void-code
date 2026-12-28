// Starts a packaged Void Code on Windows against throwaway folders and checks what a user would see
// (tools/lib/smoke-core.mjs has the walk and what it leaves in <out dir>). Here: its links in the registry and the end.
//   node tools/smoke-windows.mjs <exe> <seed statev2.sqlite> <out dir> [de|en]
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { smoke, smokeArguments } from './lib/smoke-core.mjs'

const reg = key => { try { return execFileSync('reg', ['query', key, '/s'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' } }
// The links first: T3 Code's, which Void Code only borrows for a sign-in in the browser, then its own.
const LINKS = ['t3code', 'voidcode']
const KEYS = [...LINKS.map(scheme => `HKCU\\Software\\Classes\\${scheme}`), 'HKCU\\Environment', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run']

/** @type {Parameters<typeof smoke>[1]} */
const windows = {
  platform: 'win32',
  paintSwitches: ['--disable-features=CalculateNativeWinOcclusion'],
  spawnOptions: {},
  // Only our own process tree, by PID; the user's running T3 Code has other PIDs.
  async stop(child) {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  },
  traces({ exe, outDir, isolatedPorts }) {
    const before = KEYS.map(reg)
    fs.writeFileSync(path.join(outDir, 'registry-before.txt'), before.join('\n----\n'))
    LINKS.forEach((scheme, i) => before[i] && execFileSync('reg', ['export', KEYS[i], path.join(outDir, `${scheme}-protocol.reg`), '/y'], { stdio: 'ignore' }))
    return {
      check(check) {
        const after = KEYS.map(reg)
        // A normal start claims voidcode://, and never t3code://, also when nothing owns it. A test copy leaves both alone
        // (void/desktop/links.cjs). An empty key that Windows creates on its own (no values) is no change.
        KEYS.forEach((k, i) => {
          const same = before[i].trim() === after[i].trim()
          if (LINKS[i] === 'voidcode' && !isolatedPorts) return check('voidcode:// belongs to this app', after[i].toLowerCase().includes(`"${exe}" "%1"`.toLowerCase()), after[i].trim())
          check(`registry unchanged: ${k}`, same)
          // Claimed by this copy anyway: it goes back to the installed app at once, and the run fails.
          if (same || !LINKS[i] || !after[i].toLowerCase().includes(exe.toLowerCase())) return
          try {
            execFileSync('reg', ['delete', k, '/f'], { stdio: 'ignore' })
            if (before[i]) execFileSync('reg', ['import', path.join(outDir, `${LINKS[i]}-protocol.reg`)], { stdio: 'ignore' })
          } catch (error) { console.log(`INFO ${k} could not be put back: ${error?.message ?? error}`) }
        })
        fs.writeFileSync(path.join(outDir, 'registry-after.txt'), after.join('\n----\n'))
      },
    }
  },
}

process.exitCode = (await smoke(smokeArguments(), windows)) ? 0 : 1
