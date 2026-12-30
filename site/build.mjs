// Builds the web page of Void Code, in English (/) and German (/de/), into build/site. Nothing to install.
//   node site/build.mjs [out dir]        then open <out dir>/index.html, or serve the folder
//
// Version, downloads and news come from release.json and void/whats-new.json, so a release brings its own. A new
// feature gets a line in features.mjs; the figures and Telegram cards come from tools/site-material.mjs.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { page, privacy, REPO } from './page.mjs'

const SITE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(SITE, '..')

export function releaseData() {
  const release = JSON.parse(fs.readFileSync(path.join(ROOT, 'release.json'), 'utf8'))
  const news = JSON.parse(fs.readFileSync(path.join(ROOT, 'void/whats-new.json'), 'utf8')).released.find(r => r.version === release.version)
  const from = `${REPO}/releases/download/v${release.version}/`
  return {
    version: release.version, date: release.released, news: (news?.items ?? []).slice(0, 3),
    files: { windows: `${from}Void-Code-${release.version}-x64.exe`, deb: `${from}Void-Code-${release.version}-amd64.deb`, appimage: `${from}Void-Code-x86_64.AppImage` },
  }
}

/** The figures move as in the app: the end of its own style sheet. */
export function figureMotion() {
  const css = fs.readFileSync(path.join(ROOT, 'void/web/apps/web/src/components/void/voidTokenBar.css'), 'utf8')
  const start = css.indexOf('/* Motion of the figures')
  if (start < 0) throw new Error('voidTokenBar.css: the motion of the figures has moved')
  return css.slice(start)
}

export function build() {
  const files = {
    'style.css': `${fs.readFileSync(path.join(SITE, 'style.css'), 'utf8')}\n${figureMotion()}`,
    'main.js': fs.readFileSync(path.join(SITE, 'main.js'), 'utf8'),
  }
  const stamp = createHash('sha256').update(files['style.css'] + files['main.js']).digest('hex').slice(0, 8)
  const data = releaseData()
  for (const lang of ['en', 'de']) {
    const at = lang === 'de' ? 'de/' : ''
    files[`${at}index.html`] = page(lang, data).replaceAll('{stamp}', stamp)
    files[`${at}privacy/index.html`] = privacy(lang).replaceAll('{stamp}', stamp)
  }
  return files
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const usual = path.join(ROOT, 'build/site')
  const out = path.resolve(process.argv[2] ?? usual)
  if (out === usual) fs.rmSync(out, { recursive: true, force: true })
  else if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`)
  for (const [name, content] of Object.entries(build())) {
    fs.mkdirSync(path.dirname(path.join(out, name)), { recursive: true })
    fs.writeFileSync(path.join(out, name), content)
  }
  fs.cpSync(path.join(SITE, 'fonts'), path.join(out, 'fonts'), { recursive: true })
  fs.mkdirSync(path.join(out, 'clawd'), { recursive: true })
  fs.copyFileSync(path.join(SITE, 'clawd/LICENSE.txt'), path.join(out, 'clawd/LICENSE.txt'))
  fs.mkdirSync(path.join(out, 'lucide'), { recursive: true })
  fs.copyFileSync(path.join(SITE, 'lucide/LICENSE'), path.join(out, 'lucide/LICENSE.txt'))
  fs.mkdirSync(path.join(out, 'material'), { recursive: true })
  for (const name of fs.readdirSync(path.join(SITE, 'material'))) if (!name.endsWith('.json')) fs.copyFileSync(path.join(SITE, 'material', name), path.join(out, 'material', name))
  fs.copyFileSync(path.join(ROOT, 'assets/social-preview.jpg'), path.join(out, 'material/preview.jpg'))
  fs.writeFileSync(path.join(out, '.nojekyll'), '')
  console.log(out)
}
