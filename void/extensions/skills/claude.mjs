// Skills & Plugins, Claude's side: the switches Claude keeps itself.
//
//   a skill from claude.ai  "skillOverrides": { "anthropic-skills:<name>": "off" } in ~/.claude/settings.json. With the
//                           prefix always: the bare name means the user's own skill of that name.
//   a plugin                `claude plugin enable|disable <id>`, then a look into "enabledPlugins": the CLI answers "ok"
//                           for a plugin it does not know, too.
//
// Claude writes settings.json as well, at any moment, so only our own keys are changed in the version of right now
// (editJson in state.mjs). Claude for Desktop reads the same file: off here is off there.
import path from 'node:path'
import * as runtime from '../runtime.mjs'
import { CLOUD_PREFIX, OVERRIDES, pluginIsOn, readJson } from './library.mjs'
import { SkillsError } from './state.mjs'

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

export function createClaude({ store, places, findClaude = runtime.findClaude, claudeJson = runtime.claudeJson }) {
  const settingsFile = path.join(places.claude, 'settings.json')
  const settings = async () => {
    const value = await readJson(settingsFile)
    return isObject(value) ? value : {}
  }

  /** Puts `set` (a value, or null for no entry) into skillOverrides, only where `expected` still stands. */
  const write = (set, expected = null) =>
    store.editJson(settingsFile, value => {
      if (value.skillOverrides !== undefined && !isObject(value.skillOverrides)) throw new SkillsError('settings-unreadable', settingsFile)
      const overrides = value.skillOverrides ?? {}
      const current = key => (Object.hasOwn(overrides, key) ? overrides[key] : null)
      const todo = Object.entries(set).filter(([key, wanted]) => current(key) !== wanted && (!expected || current(key) === expected[key]))
      if (todo.length === 0) return false
      for (const [key, wanted] of todo) {
        if (wanted === null) delete overrides[key]
        else overrides[key] = wanted
      }
      if (Object.keys(overrides).length > 0) value.skillOverrides = overrides
      else delete value.skillOverrides
      return true
    })

  Object.assign(store.steps, {
    overrides: {
      async do({ set, dropEmpty }) {
        await write(set)
        if (dropEmpty) await removeEmpty()
      },
      async undo({ set, before, created }) {
        try {
          await write(before, set)
        } catch (error) {
          // Broken by someone since: there is no entry to be found in it, and it must not stand in the way of all else.
          if (error.code !== 'settings-unreadable') throw error
          store.log(`${settingsFile} is no JSON, so an entry in it could not be taken back`)
        }
        if (created) await removeEmpty()
      },
      partial: true,
    },
  })

  /** A settings.json that was not there before Void Code wrote into it, once nothing is in it any more. */
  async function removeEmpty() {
    if ((await store.fs.readFile(settingsFile, 'utf8').catch(() => null))?.replace(/\s/g, '') === '{}') await store.fs.unlink(settingsFile)
  }

  /** One step that sets these overrides, or none when they stand like that already. */
  async function overrideSteps(set) {
    const current = (await settings()).skillOverrides
    const before = Object.fromEntries(Object.keys(set).map(key => [key, isObject(current) && Object.hasOwn(current, key) ? current[key] : null]))
    if (Object.keys(set).every(key => before[key] === set[key])) return []
    if (isObject(current) && Object.entries(current).some(([key, value]) => !OVERRIDES.has(value) && set[key] === undefined)) throw new SkillsError('overrides-ignored')
    // Read above as forgivingly as Claude does. What cannot be written back without loss is refused before anything starts.
    await write({})
    return [{ do: 'overrides', set, before, created: !(await store.there(settingsFile)) }]
  }

  return {
    /** Undoes such a step later on, for the entries nobody has changed since. */
    async restoreSteps({ set, before, created }) {
      const current = (await settings()).skillOverrides
      const ours = Object.keys(set).filter(key => (isObject(current) && Object.hasOwn(current, key) ? current[key] : null) === set[key])
      const steps = await overrideSteps(Object.fromEntries(ours.map(key => [key, before[key]])))
      return steps.map(step => ({ ...step, dropEmpty: created }))
    },

    /** Switches the claude.ai copy; `previous` is what stood there before it was switched off ("name-only"). */
    async cloudSteps(name, on, previous = null) {
      const key = `${CLOUD_PREFIX}:${name}`
      if (!on) return overrideSteps({ [key]: 'off' })
      const current = (await settings()).skillOverrides
      // Off under the bare name (by hand, there is no own skill of that name): without an entry of its own it would stay off.
      const bare = isObject(current) && Object.hasOwn(current, name) && current[name] === 'off'
      return overrideSteps({ [key]: previous && previous !== 'off' ? previous : bare ? 'on' : null })
    },

    /** An own skill Claude's settings keep off ("/skills" in Claude does that): the entry goes. */
    async ownSteps(name) {
      const current = (await settings()).skillOverrides
      return isObject(current) && Object.hasOwn(current, name) && current[name] === 'off' ? overrideSteps({ [name]: null }) : []
    },

    async setPlugin(id, on) {
      const claude = findClaude()
      if (!claude) throw new SkillsError('claude-missing')
      const stands = async () => pluginIsOn((await settings()).enabledPlugins, id) === on
      if (await stands()) return
      const text = await store.fs.readFile(settingsFile, 'utf8').catch(() => null)
      if (text !== null) await store.keepFile('settings.json', text)
      try {
        await claudeJson(claude, ['plugin', on ? 'enable' : 'disable', id])
      } catch (error) {
        // It also complains when someone else was faster.
        if (await stands()) return
        store.log(`${id}: ${error.message}`)
        throw new SkillsError('claude-failed', error.message)
      }
      if (!(await stands())) throw new SkillsError('no-effect', id)
    },
  }
}
