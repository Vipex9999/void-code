// The name agents see for our MCP server, the command, and links (void/names-source.mjs). The parts that run inside T3
// Code are tested there: void/web/**/void*.test.ts.
//   node --test void/tests/names.test.mjs        with T3_CHECKOUT=<patched checkout> it also reads the real files
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { OURS_TOO, T3_ONLY } from '../identity-source.mjs'
import { applyNames, leftoverServerNames, MCP_SERVER, renameTests } from '../names-source.mjs'

const collect = () => {
  const files = new Map()
  applyNames((file, ...pairs) => files.set(file, [...(files.get(file) ?? []), ...pairs]))
  return files
}

const checkoutWith = files => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-names-'))
  fs.mkdirSync(path.join(root, 'packages'))
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  return root
}

test('every edit changes something, and none is written twice', () => {
  const seen = new Set()
  for (const [file, pairs] of collect()) for (const [from, to] of pairs) {
    assert.notEqual(from, to, file)
    assert.ok(!seen.has(`${file}\n${from}`), `${file}: ${from}`)
    seen.add(`${file}\n${from}`)
  }
})

test('a registration under T3 Code\'s name is found', () => {
  const root = checkoutWith({
    'packages/provider-new/src/server/adapter.ts': 'const servers = [{\n  name: "t3-code",\n  url,\n}]\n',
    'packages/provider-new/src/server/allow.ts': 'export const ALLOWED = ["mcp__t3-code__t3_thread_list"];\n',
    'packages/provider-new/src/server/id.ts': 'if (request.serverId !== "t3-code") {\n',
    'apps/server/src/rule.ts': 'const T3_MCP_SERVER = "t3-code";\nreturn `t3-code-${digest}`;\n',
  })
  assert.deepEqual(leftoverServerNames(root).map(l => l.split(': ')[0]).sort(), [
    'apps/server/src/rule.ts:1', 'apps/server/src/rule.ts:2', 'packages/provider-new/src/server/adapter.ts:2',
    'packages/provider-new/src/server/allow.ts:1', 'packages/provider-new/src/server/id.ts:1',
  ])
  fs.rmSync(root, { recursive: true, force: true })
})

test('what keeps the old name on purpose is not reported', () => {
  const root = checkoutWith({
    'packages/provider-pi/src/server/mcpExtensionSource.ts': 'registered.has("mcp__t3-code__" + name)\n',
    'packages/provider-acp/src/server/adapter.ts': 'clientInfo: { name: "t3-code", version: "0.0.0" },\n',
    'packages/provider-acp/src/server/runtimeModel.ts': 'return { server: "t3-code", tool: knownTool };\n',
    'packages/provider-acp/src/server/adapter.test.ts': 'serverId: "t3-code"\n',
    'apps/server/src/both.ts': `// mcp__t3-code__ was the name\nraw === "${MCP_SERVER}" || rawInput?.ServerName === "t3-code"\n`,
  })
  assert.deepEqual(leftoverServerNames(root), [])
  fs.rmSync(root, { recursive: true, force: true })
})

test("T3 Code's tests get our wording, and the test of a command we do not have goes", () => {
  const triage = 'apps/server/src/cli/triage.test.ts'
  const login = 'apps/server/src/cloud/CliTokenManager.test.ts'
  const root = checkoutWith({ [triage]: 'x', [login]: 'includes("t3 connect login")' })
  const missing = renameTests(root)
  assert.ok(!fs.existsSync(path.join(root, triage)))
  assert.equal(fs.readFileSync(path.join(root, login), 'utf8'), 'includes("void connect login")')
  assert.ok(!missing.includes(triage) && !missing.some(m => m.startsWith(login)))
  // Gone from T3 Code as well: said, not a failure.
  assert.ok(renameTests(root).includes(triage))
  fs.rmSync(root, { recursive: true, force: true })
})

test('the launcher of `void` drops the same variables of T3 Code as the app', () => {
  const { cleanEnvironment } = createRequire(import.meta.url)('../desktop/home.cjs')
  const dropped = [], taken = []
  cleanEnvironment(new Proxy({}, {
    deleteProperty: (_, name) => (dropped.push(name), true),
    get: (_, name) => (taken.push(name), undefined),
  }))
  assert.deepEqual(dropped.sort(), [...T3_ONLY, ...OURS_TOO].map(name => `T3CODE_${name}`).sort())
  assert.deepEqual(taken.sort(), OURS_TOO.map(name => `VOIDCODE_${name}`).sort())
})

const T3 = process.env.T3_CHECKOUT
test('the patched checkout', { skip: !T3 && 'T3_CHECKOUT is not set' }, () => {
  const read = file => fs.readFileSync(path.join(T3, file), 'utf8')
  assert.deepEqual(leftoverServerNames(T3), [])
  // OpenCode: the rule that keeps each thread to its own server matches the names we register, and the old ones.
  const openCode = read('packages/provider-opencode/src/server/v2/adapter.ts')
  for (const name of [MCP_SERVER, 't3-code']) assert.ok(openCode.includes(`{ action: "${name}-*", resource: "*", effect: "deny" as const }`), name)
  assert.ok(openCode.includes(`return \`${MCP_SERVER}-\${`))
  // Wherever a process learns T3 Code's thread id it also learns ours; port discovery and `workflow` only read it.
  const readers = new Set(['apps/server/src/cli/workflow.ts', 'apps/server/src/preview/PortScanner.ts', 'packages/provider-core/src/server/ProviderHost.ts'])
  const sets = /T3CODE_THREAD_ID|\[PortScanner\.AGENT_THREAD_ENV\]|set\.\$\{PortScanner\.AGENT_THREAD_ENV\}`\]/g
  const ours = /VOID_THREAD_ID|\[PortScanner\.VOID_THREAD_ENV\]|set\.\$\{PortScanner\.VOID_THREAD_ENV\}`\]/g
  const code = text => text.split('\n').filter(l => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n')
  const walk = dir => fs.readdirSync(path.join(T3, dir), { withFileTypes: true }).flatMap(e => e.isDirectory()
    ? (e.name === 'node_modules' ? [] : walk(`${dir}/${e.name}`)) : /(?<!\.test)\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : [])
  for (const file of [...walk('apps/server/src'), ...fs.readdirSync(path.join(T3, 'packages')).filter(p => fs.existsSync(path.join(T3, 'packages', p, 'src'))).flatMap(p => walk(`packages/${p}/src`))]) {
    if (readers.has(file)) continue
    const text = code(read(file))
    assert.equal(text.match(ours)?.length ?? 0, text.match(sets)?.length ?? 0, file)
  }
  // Links of an app that cannot start, or wants an update, lead to our releases.
  for (const file of ['apps/web/src/lib/bootError.ts', 'apps/web/src/branding.ts', 'apps/desktop/src/app/DesktopStartupRecovery.ts', 'apps/web/src/components/desktopUpdate.logic.ts', 'apps/web/src/components/GitHubStarPrompt.tsx']) {
    assert.doesNotMatch(read(file), /pingdotgg\/t3code|t3\.codes\/download/, file)
  }
  assert.match(read('apps/server/src/environment/ServerEnvironment.ts'), /\btriage: false,/)
  // "Use in another app" tells our servers from T3 Code's by that field: the version they report never has -void.N.
  assert.match(read('apps/web/src/components/mcp/UseInAnotherAppDialog.tsx'), /command=\{voidConnectCommand\(environment\.serverConfig\?\.environment\.capabilities\)\}/)
  // Only our launcher turns VOIDCODE_LAN into what the server reads, so the help names that one.
  assert.match(read('apps/server/src/cli/config.ts'), /equivalent to VOIDCODE_LAN\b/)
  assert.match(read('apps/server/src/cli/up.ts'), /`VOIDCODE_HOST=\$\{shellHost\} in this shell/)
  assert.match(read('apps/server/src/cli/automaticPort.ts'), /set VOIDCODE_PORT to a port/)
  assert.ok(!fs.existsSync(path.join(T3, 'apps/server/src/cli/triage.test.ts')))
  assert.doesNotMatch(read('apps/server/src/binCli.ts'), /triageCommand|"t3"/)
})
