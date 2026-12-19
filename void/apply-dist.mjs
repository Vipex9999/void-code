// Step 2, after `vp run build:desktop`, before packaging: adds the extension host and the extensions.
//   node void/apply-dist.mjs <checkout>
// Adding an extension = adding a folder under void/features with a feature.json (contract: extensions/host.mjs).
// Nothing here changes for it. A feature.json "build" names a script whose default export runs once on the
// copy that goes into the app (Token Optimizer draws Clawd's pictures there).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.join(path.resolve(process.argv[2] ?? ''), 'apps/server/dist')
const MARK = 'void code feature host'

const features = fs.readdirSync(path.join(HERE, 'features'), { withFileTypes: true })
  .filter(e => e.isDirectory())
  .map(e => ({ id: e.name, ...JSON.parse(fs.readFileSync(path.join(HERE, 'features', e.name, 'feature.json'), 'utf8')) }))

// Server: only the server the desktop window runs starts the features.
// The hook goes right under the shebang: it is one statement of its own, so where it sits among the (hoisted)
// imports does not matter. Since T3 Code 0.1.15 the server is minified and bin.mjs is a single long line;
// up to 0.1.14 the hook sat under the "node:fs" import, which stays as the fallback.
const bin = path.join(DIST, 'bin.mjs')
const binText = fs.readFileSync(bin, 'utf8')
if (binText.includes(MARK)) throw new Error('bin.mjs already carries the feature host; build from a clean dist')
const shebang = '#!/usr/bin/env node\n'
const anchor = binText.startsWith(shebang) ? shebang
  : binText.includes('import * as NodeFS from "node:fs";\n') ? 'import * as NodeFS from "node:fs";\n'
  : null
if (!anchor) throw new Error('bin.mjs changed shape: no shebang or "node:fs" import line to anchor on')
const hook = `// ${MARK}\nif (process.argv.includes("--bootstrap-fd")) import(new URL("./void/host.mjs", import.meta.url).href).catch((e) => console.error("[void]", e));\n`

// Window: one inline loader per feature with a client script; a missing service changes nothing.
const page = path.join(DIST, 'client/index.html')
const html = fs.readFileSync(page, 'utf8')
const end = html.lastIndexOf('</body>')
if (end < 0) throw new Error('client/index.html changed shape: no </body>')
// A test copy of the app hands its own port block to the window (window.voidPorts, void/desktop/ports.cjs).
const loaders = features.filter(f => f.client).map(f => {
  const offset = f.port - 24860
  if (!Number.isInteger(offset) || offset < 0 || offset > 3) throw new Error(`${f.id}: feature.json "port" must be one of 24860-24863`)
  const url = `(window.voidPorts?"http://127.0.0.1:"+(window.voidPorts.base+${offset}):${JSON.stringify(`http://127.0.0.1:${f.port}`)})+${JSON.stringify(f.client)}`
  return `(function(){var u=${url};function go(n){fetch(u,{cache:"no-store"}).then(function(r){if(!r.ok)throw 0;return r.text()}).then(function(t){var s=document.createElement("script");s.textContent=t;document.body.appendChild(s)}).catch(function(){if(n<40)setTimeout(function(){go(n+1)},3000)})}go(0)})();`
})

const out = path.join(DIST, 'void')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.copyFileSync(path.join(HERE, 'host.mjs'), path.join(out, 'host.mjs'))
fs.cpSync(path.join(HERE, 'extensions'), path.join(out, 'extensions'), { recursive: true })
fs.cpSync(path.join(HERE, 'features'), path.join(out, 'features'), { recursive: true })
for (const f of features.filter(f => f.build)) {
  const dir = path.join(out, 'features', f.id)
  const result = await (await import(pathToFileURL(path.join(dir, f.build)).href)).default(dir)
  console.log(`Void Code: ${f.id}: build step done (${result}).`)
}
fs.writeFileSync(path.join(out, 'features.json'), JSON.stringify(features, null, 2))
// "New in Void Code": the texts of every version, stamped by the release run (tools/whats-new.mjs).
fs.copyFileSync(path.join(HERE, 'whats-new.json'), path.join(out, 'whats-new.json'))
fs.writeFileSync(bin, binText.replace(anchor, () => anchor + hook))
fs.writeFileSync(page, `${html.slice(0, end)}<script>/* ${MARK} */${loaders.join('')}</script>\n  ${html.slice(end)}`)

// Desktop app: a feature.json "desktop" names a CommonJS file for Electron's main process (Computer Use draws
// its overlay there). It is copied next to boot.cjs and required after the app's own main; a failing one
// only logs. void/desktop/ports.cjs keeps a test copy of the app away from the user's own (nothing on a normal
// start). It comes before the app's own main, so it is in place before anything there runs, and it has no try: a
// test copy that cannot keep away from the user's app must not start at all.
const desktopFeatures = features.filter(f => f.desktop)
{
  const electronDir = path.join(path.resolve(process.argv[2] ?? ''), 'apps/desktop/dist-electron')
  const boot = path.join(electronDir, 'boot.cjs')
  const bootText = fs.readFileSync(boot, 'utf8')
  const bootAnchor = /require\(["']\.\/main\.cjs["']\);?/
  if (bootText.includes(MARK)) throw new Error('boot.cjs already carries the feature host; build from a clean dist')
  if (!bootAnchor.test(bootText)) throw new Error('boot.cjs changed shape: no require("./main.cjs") to anchor on')
  fs.copyFileSync(path.join(HERE, 'desktop', 'ports.cjs'), path.join(electronDir, 'void-ports.cjs'))
  fs.copyFileSync(path.join(HERE, 'desktop', 'ports-preload.cjs'), path.join(electronDir, 'void-ports-preload.cjs'))
  // Usage data for T3 Code: off unless switched on under About Void Code (void/desktop/telemetry.cjs). Before the
  // app's own main, which starts the server with this process's environment.
  fs.copyFileSync(path.join(HERE, 'desktop', 'telemetry.cjs'), path.join(electronDir, 'void-telemetry.cjs'))
  const ports = 'require("./void-ports.cjs");\ntry { require("./void-telemetry.cjs"); } catch (e) { console.error("[void] telemetry:", e); }'
  const requires = desktopFeatures.map(f => {
    const name = `void-${f.id}.cjs`
    fs.copyFileSync(path.join(HERE, 'features', f.id, f.desktop), path.join(electronDir, name))
    return `try { require("./${name}"); } catch (e) { console.error("[void] ${f.id}:", e); }`
  })
  // Name and gold of the brand, for the Computer Use overlay (void-brand.json, next to it).
  fs.copyFileSync(path.join(HERE, 'brand.json'), path.join(electronDir, 'void-brand.json'))
  fs.writeFileSync(boot, bootText.replace(bootAnchor, m => `// ${MARK}\n${ports}\n${m}\n${requires.join('\n')}`))
}
console.log(`Void Code: features added: ${features.map(f => f.id).join(', ')}${desktopFeatures.length ? ` (desktop: ${desktopFeatures.map(f => f.id).join(', ')})` : ''}.`)
