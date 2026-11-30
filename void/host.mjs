// Runs inside Void Code's own server and starts every feature. One failing feature never stops the app.
import fs from 'node:fs'

const features = JSON.parse(fs.readFileSync(new URL('./features.json', import.meta.url), 'utf8'))
for (const f of features) {
  if (!f.server) continue
  import(new URL(`./features/${f.id}/${f.server}`, import.meta.url).href).catch(e => console.error(`[void] ${f.id}:`, e))
}
