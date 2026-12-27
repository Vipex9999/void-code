// Tests Computer Use's real engine against a real window and measures it (workflow "Computer Use bench", by hand):
//   node tools/computer-use-bench.mjs <out dir>
// Builds the engine from this checkout the way Void Code does, builds tools/computer-use/TestWindow.cs, and goes through
// the cases below: the list of buttons and fields, clicks that have to arrive, clicks that have to be refused, apps that
// hang, waiting for a quiet screen; and through Computer Use's service, as an agent would call it, whole tasks in one call.
// No Void Code, no agent, no model takes part.
//
// VOID_BENCH_ONLY   only these cases (ids, comma separated)
// VOID_BENCH_REPEAT how often the cases "entry" and "onecall" fill in the dialog (10)
//
// The out dir gets results.json (every case with its figures and, when it failed, what was expected and the engine's
// last answers), summary.md, engine.jsonl (everything the engine was asked and said, pictures left out), a picture of the
// screen for each failed case, and lists/ with what the engine reads from Notepad, Explorer and Edge and with every press in
// the cases where the user clicks as well. It ends with 1 when a
// case failed.
//
// It moves the real mouse and types: never on a computer someone uses.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { execFile, spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Engine } from '../void/features/computer-use/engine/client.mjs'
import { createService } from '../void/features/computer-use/service.mjs'
import * as windows from '../void/features/computer-use/engine/windows.mjs'
import { isThrowaway } from './lib/throwaway.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// The list of the test window. Under 150 ms is the goal, but most of it is Windows connecting to each of the window's 20
// parts, and the computers GitHub hands out differ: one and the same engine needs 95 ms on some and 161 ms on others.
// What the engine decides is how often it asks, so that is what may not grow, and the time only within reason.
const LIST_GOAL_MS = 150
const LIST_MS = 200 // median
const LIST_CALLS = 40 // questions to Windows, 35 at the time of writing
const HOLD_MS = 120 // the longest the engine may hold the user's mouse still at a time (LastLook.HoldMs)
const BESIDE = 10 // pixels a press of the user may arrive beside where the hand is
const BATCH_SHARE = 40 // % of the moves of the user's mouse that may be held back while click follows click
const HANG_MS = 1000 // the longest an app that hangs may keep the engine
const CASE_MS = 90_000
const ENTRY_MS = 6000 // at most, for each time the dialog is filled in

const sleep = ms => new Promise(r => setTimeout(r, ms))
export const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]
const short = (value, most = 700) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > most ? `${text.slice(0, most)}… (${text.length} characters)` : text
}

class Wrong extends Error {}
/** `got` is what the engine or the window said; it ends up in the message, so the log alone explains a failure. */
function check(ok, expected, got) {
  if (!ok) throw new Wrong(got === undefined ? expected : `${expected}; got ${short(got)}`)
}

const inside = ([x, y, w, h], at) => at.x >= x && at.y >= y && at.x < x + w && at.y < y + h

/** Every press is let go by the one who pressed, before the next one: what is wrong, null when nothing is. */
export function wrongLettingGo(events) {
  const down = {}
  for (const e of events) {
    if (e.event === 'mouse' && down[e.button]) return { twice: [down[e.button], e] }
    if (e.event === 'mouse') down[e.button] = e
    if (e.event !== 'up') continue
    const pressed = down[e.button]
    if (!pressed || pressed.engine !== e.engine || pressed.hand !== e.hand) return { pressed: pressed ?? null, up: e }
    delete down[e.button]
  }
  return Object.keys(down).length ? { stays: down } : null
}

/**
 * Ends what the hand does and looks at each of its presses: it arrived once, and where the hand was. targets: the parts
 * Computer Use aims at. Returns the presses of Computer Use.
 */
async function usersPresses(t, w, hand, targets) {
  await hand.command('clicks off')
  await hand.command('move off')
  const { presses, longest } = await hand.where()
  await sleep(300)
  const mouse = w.events.filter(e => e.event === 'mouse')
  const ours = mouse.filter(e => e.engine)
  const theirs = hand.events.filter(e => e.event === 'press').map(p => ({ ...p, came: mouse.filter(e => e.hand === p.n) }))
  const beside = theirs.flatMap(p => p.came.map(m => Math.max(Math.abs(m.x - p.x), Math.abs(m.y - p.y))))
  const onTarget = theirs.flatMap(p => p.came.filter(m => targets.some(part => inside(w.parts[part], m) && !inside(w.parts[part], p))))
  t.save(`lists/${t.id}.json`, [...w.events.filter(e => /mouse|up|wheel/.test(e.event)), ...hand.events.filter(e => e.event === 'press')].sort((a, b) => a.ms - b.ms).map(e => JSON.stringify(e)).join('\n') + '\n')
  t.figure('presses of the user', presses)
  t.figure('they arrive beside where the hand was, pixels: the median / the most', `${median(beside)} / ${Math.max(...beside)}`)
  t.figure(`of them more than ${BESIDE} pixels`, beside.filter(n => n > BESIDE).length)
  t.figure('presses of the user on what Computer Use aimed at', onTarget.length)
  t.figure('held at a time as the hand saw it, ms', longest)
  check(theirs.length === presses && theirs.every(p => p.came.length === 1) && mouse.length === presses + ours.length, `every press of the user (${presses}) and ours (${ours.length}) arrives once, and no other`, { missing: theirs.filter(p => p.came.length !== 1), others: mouse.filter(e => !e.engine && !e.hand) })
  const wrong = wrongLettingGo(w.events)
  check(!wrong, 'every press is let go by the one who pressed, before the next', wrong)
  check(!onTarget.length, 'no press of the user is on what Computer Use aimed at', onTarget)
  check(Math.max(...beside) <= BESIDE, 'the presses of the user arrive where the hand is', beside)
  check(longest <= HOLD_MS + 40, `never held for longer than ${HOLD_MS} ms`, longest)
  return ours
}

/** Computer Use clicks at Save, again and again, while the user moves the mouse and clicks with it. */
async function together(t, { prepare } = {}) {
  const w = await t.open()
  const cu = await t.service()
  await prepare?.(w)
  const hand = await t.hand(w, ['first-delete', 'second-delete'])
  await hand.command('move on')
  await hand.command('clicks on')
  const gaveWay = () => cu.clicks.filter(c => c.reason === 'user').length
  const times = []
  let arrived = 0, refused = 0
  for (let i = 0; i < 30 || (gaveWay() < 3 && i < 80); i++) {
    const started = Date.now()
    const result = await cu('left_click', { target: { name: 'Save', role: 'button' } })
    times.push(Date.now() - started)
    check(!result.isError || /The user is pressing a mouse button/.test(result.text), 'made, or refused because of the user', result.text)
    result.isError ? refused++ : arrived++
    await hand.where()
  }
  t.figure('clicks that arrived / were refused', `${arrived} / ${refused}`)
  t.figure('times ours gave way', gaveWay())
  t.figure('median of one click, ms', median(times))
  const ours = await usersPresses(t, w, hand, ['save'])
  check(ours.length === arrived && ours.every(e => e.part === 'save'), `ours (${arrived}) are on Save`, ours.map(e => e.part))
  check(gaveWay() > 0, 'the user pressed at the very moment at least once', cu.clicks.map(c => c.reason))
  check(arrived >= refused * 5, 'nearly all of ours are made', { arrived, refused })
}

// ---- the cases ----
// Each gets `t`: open() starts a test window and waits until it is there, everything else below in `tools`. figures: what
// is measured, shown in the summary.

const CASES = {
  list: {
    title: 'The list of the test window: every button and field by name, with its state and its real place',
    async run(t) {
      const w = await t.open()
      // The very first look also loads UI Automation; it may end at its limit. In Void Code that is done ahead ("warm").
      t.figure('first list of the engine, ms', (await t.elements([w.hwnd])).ms)
      const answer = await t.elements([w.hwnd], { max: 300 })
      t.figure('elements', answer.elements.length)
      const find = (role, name) => answer.elements.filter(e => e.role === role && e.name === name)
      const missing = [
        ['button', 'Save'], ['button', 'Delete', 2], ['button', 'Not now'], ['button', 'Moving target'], ['textbox', 'Title'], ['textbox', 'Password'],
        ['document', 'Notes'], ['checkbox', 'Read only'], ['combobox', 'Color'], ['menuitem', 'Entry'], ['menuitem', 'Help'], ['listitem', 'Row 1'], ['listitem', 'Row 10'],
      ].filter(([role, name, count = 1]) => find(role, name).length !== count).map(([role, name, count = 1]) => `${role} "${name}" ${find(role, name).length} times instead of ${count}`)
      check(!missing.length, `on the list: ${missing.join(', ')}`, answer.elements.map(e => `${e.role} ${e.name}`))
      check(!find('listitem', 'Row 1000').length, 'a row out of sight is not on the list')
      check(answer.complete === true && answer.silent.length === 0, 'read to the end', { ...answer, elements: undefined })
      const [password] = find('textbox', 'Password')
      check(/\bpassword\b/.test(password.state), 'the password field says that it is one', password)
      check(!JSON.stringify(answer).includes('not to be read'), 'the password is nowhere in the answer')
      check(/\bdisabled\b/.test(find('button', 'Not now')[0].state), 'the disabled button says so', find('button', 'Not now')[0])
      check(/\bchecked\b/.test(find('checkbox', 'Read only')[0].state), 'the ticked box says so', find('checkbox', 'Read only')[0])
      const save = find('button', 'Save')[0], real = w.parts.save
      const off = ['x', 'y', 'w', 'h'].map((key, i) => Math.abs(save[key] - real[i]))
      check(Math.max(...off) <= 4, `Save is at ${real}`, save)
    },
  },
  first: {
    title: 'The first thing a new engine does with a window: it stays, comes back or is put aside, and never vanishes',
    async run(t) {
      const w = await t.open()
      const see = async (minimized, what) => {
        const there = (await t.engine('windows')).windows.find(x => x.hwnd === w.hwnd)
        check(there && there.minimized === minimized, `${what}: the window is ${minimized ? 'minimised' : 'on the screen'}`, there ?? 'no window')
      }
      const front = await t.fresh()
      check((await front('activate', { hwnd: w.hwnd })).activated, 'it comes to the front')
      await see(false, 'brought to the front')
      check((await front('elements', { hwnds: [w.hwnd] })).elements.length > 20, 'and is read')
      const aside = await t.fresh()
      await aside('hide', { hwnds: [w.hwnd] })
      await see(true, 'put aside')
      await aside('restore', { hwnds: [w.hwnd] })
      await see(false, 'brought back')
      await (await t.fresh())('minimize', { hwnds: [w.hwnd] })
      await see(true, 'minimised')
      check((await (await t.fresh())('activate', { hwnd: w.hwnd })).activated, 'it comes back to the front')
      await see(false, 'brought to the front again')
      await t.press(w, { name: 'Save' }, 'save')
    },
  },
  warm: {
    title: 'A new engine that takes the screen loads UI Automation ahead: its first list is a full one',
    async run(t) {
      const w = await t.open()
      const engine = await t.fresh()
      check((await engine('arm', { on: true })).armed, 'Esc is armed')
      await sleep(1500)
      const answer = await engine('elements', { hwnds: [w.hwnd] })
      t.figure('first list after arming, ms', answer.ms)
      check(answer.complete && answer.elements.some(e => e.name === 'Save'), 'read to the end', { ...answer, elements: answer.elements.length })
      check((await engine('arm', { on: false })).armed === false, 'Esc is free again')
    },
  },
  fast: {
    title: `The list again and again: at most ${LIST_CALLS} questions, under ${LIST_MS} ms, and every element keeps its number`,
    async run(t) {
      const w = await t.open()
      const refs = answer => answer.elements.map(e => `${e.ref} ${e.name}`).join(', ')
      const first = await t.elements([w.hwnd])
      const times = []
      for (let i = 0; i < 20; i++) {
        const answer = await t.elements([w.hwnd])
        times.push(answer.ms)
        check(refs(answer) === refs(first), `the numbers of the first time: ${refs(first)}`, refs(answer))
        if (!i) t.figure('elements read / questions', `${answer.nodes} / ${answer.calls}`)
        check(answer.calls <= LIST_CALLS, `at most ${LIST_CALLS} questions`, answer.calls)
      }
      t.figure('median, ms', median(times))
      t.figure(`under the goal of ${LIST_GOAL_MS} ms`, median(times) < LIST_GOAL_MS ? 'yes' : 'no')
      t.figure('slowest, ms', Math.max(...times))
      const found = await t.elements([w.hwnd], { find: 'dele' })
      check(found.elements.length === 2, '"dele" finds the two buttons', found)
      check(median(times) < LIST_MS, `a median under ${LIST_MS} ms`, times)
    },
  },
  legacy: {
    title: 'A program that describes itself the old way (before .NET Framework 4.7.1): the same names',
    async run(t) {
      const w = await t.open(['--legacy'])
      const times = []
      let answer
      for (let i = 0; i < 10; i++) times.push((answer = await t.elements([w.hwnd], { max: 300 })).ms)
      t.figure('median, ms', median(times))
      const names = answer.elements.map(e => `${e.role} ${e.name}`)
      for (const name of ['button Save', 'textbox Title', 'checkbox Read only', 'listitem Row 1']) check(names.includes(name), `"${name}" is on the list`, names)
      await t.press(w, { name: 'Save' }, 'save')
    },
  },
  clicks: {
    title: 'A click at a name arrives at that part, for every kind of it',
    async run(t) {
      const w = await t.open()
      for (const [target, part] of [
        [{ name: 'Save', role: 'button' }, 'save'],
        [{ name: 'under' }, 'under'],
        [{ name: 'Row 7' }, 'row-7'],
        [{ name: 'Help', role: 'menuitem' }, 'menu-help'],
      ]) {
        const at = await t.press(w, target, part)
        check(at.confirmed === true, `Windows confirms ${part} at the point`, at)
      }
      const two = await t.locate({ hwnds: [w.hwnd], name: 'Delete' })
      check(!two.found && two.reason === 'several' && two.candidates?.length === 2, 'two buttons "Delete": both come back, none is chosen', two)
      await t.press(w, { ref: two.candidates[0].ref }, 'first-delete')
      await t.press(w, { ref: two.candidates[1].ref }, 'second-delete')
    },
  },
  fields: {
    title: 'What has the keyboard, what is in a field; never what is in a password field',
    async run(t) {
      const w = await t.open()
      await t.click((await t.found({ hwnds: [w.hwnd], name: 'Title' })).at)
      await t.engine('type', { text: 'Grüße, 42 €' })
      const title = await t.locate({ focused: true, value: true })
      check(title.found && title.role === 'textbox' && title.name === 'Title' && /\bfocused\b/.test(title.state), 'the field Title has the keyboard', title)
      check(title.value === 'Grüße, 42 €', 'its text comes back as typed', title)
      const again = await t.locate({ ref: title.ref, value: true })
      check(again.found && again.value === 'Grüße, 42 €', 'the same by its number', again)
      await t.click((await t.found({ hwnds: [w.hwnd], name: 'Password' })).at)
      const secret = await t.locate({ focused: true, value: true })
      check(/\bpassword\b/.test(secret.state ?? '') && secret.value === undefined, 'a password field with the keyboard, without its text', secret)
      const under = await t.locate({ x: w.centre('save')[0], y: w.centre('save')[1] })
      check(under.found && under.role === 'button' && under.name === 'Save', 'at the middle of Save is Save', under)
    },
  },
  rows: {
    title: 'A list of 1000 rows, scrolled to its end: the rows on the screen, and a click at the last one',
    async run(t) {
      const w = await t.open()
      await t.press(w, { name: 'Row 1' }, 'row-1')
      await t.engine('key', { combo: 'End' })
      await w.event(e => e.event === 'click' && e.part === 'row-1000', 'Row 1000 is chosen by the End key')
      const answer = await t.elements([w.hwnd], { max: 300 })
      t.figure('list when scrolled, ms', answer.ms)
      const rows = answer.elements.filter(e => e.role === 'listitem').map(e => e.name)
      check(rows.includes('Row 1000') && !rows.includes('Row 1') && rows.length < 60, 'the last rows', rows)
      await t.press(w, { name: 'Row 999' }, 'row-999')
    },
  },
  entry: {
    title: 'Menu, wait for the dialog that opens late, fill it in, save: without one wrong click',
    async run(t) {
      const w = await t.open()
      const times = []
      for (let i = 1; i <= t.repeat; i++) {
        const started = Date.now()
        const text = `Entry number ${i}`
        await t.click((await t.found({ hwnds: [w.hwnd], name: 'Entry', role: 'menuitem' })).at)
        const item = await t.found({ hwnds: [w.hwnd], name: 'New entry', role: 'menuitem' }, 3000)
        check(item.confirmed === true, 'Windows or the app confirms the entry of the menu at the point', item)
        await t.click(item.at)
        const dialog = await w.event(e => e.event === 'dialog', 'the dialog opens')
        // The window behind it has a field and a button with the same names: they are blocked and do not count.
        const field = await t.found({ hwnds: [w.hwnd], name: 'Title', role: 'textbox' }, 3000)
        check(field.hwnd === dialog.hwnd, `Title of the dialog (window ${dialog.hwnd})`, field)
        await t.click(field.at)
        await t.engine('type', { text })
        const typed = await t.locate({ ref: field.ref, value: true })
        check(typed.value === text, `"${text}" is in the field`, typed)
        const save = await t.found({ hwnds: [w.hwnd], name: 'Save', role: 'button' })
        check(save.hwnd === dialog.hwnd, 'Save of the dialog', save)
        await t.click(save.at)
        const saved = await w.event(e => e.event === 'saved', 'it is saved')
        check(saved.title === text, `saved as "${text}"`, saved)
        await w.event(e => e.event === 'closed', 'the dialog closes')
        times.push(Date.now() - started)
      }
      t.figure('times in a row', t.repeat)
      t.figure('median of one, ms (700 of it the dialog)', median(times))
      const wrong = w.events.filter(e => e.event === 'mouse' && !/^(menu|entry-title|entry-save)$|DropDown/.test(e.part))
      check(!wrong.length, 'no press anywhere else', wrong)
    },
  },
  onecall: {
    title: 'The same as ONE call of the service: menu, wait for the dialog, fill in the field, save',
    async run(t) {
      const w = await t.open()
      const cu = await t.service()
      const times = []
      for (let i = 1; i <= t.repeat; i++) {
        const text = `Entry number ${i}`
        const started = Date.now()
        const result = await cu('computer_batch', {
          actions: [
            { action: 'left_click', target: { name: 'Entry', role: 'menuitem' } },
            { action: 'left_click', target: { name: 'New entry', role: 'menuitem' } },
            // The window behind the dialog has a field "Title" too, but none called "Code".
            { action: 'wait_for', name: 'Code', role: 'textbox' },
            { action: 'type', target: { name: 'Title', role: 'textbox' }, text },
            { action: 'left_click', target: { name: 'Save', role: 'button' } },
          ],
        })
        times.push(Date.now() - started)
        check(!result.isError && /^5\. left click on e\d+ button "Save"$/m.test(result.text), 'all five steps ran', result.text)
        check(result.images >= 1 || /Nothing on the screen changed/.test(result.text), 'the result shows the screen', result.text)
        check(/button "Delete" \[\d+,\d+\]|buttons and fields are as before|others are as before/i.test(result.text), 'and the list of the window', result.text)
        const saved = await w.event(e => e.event === 'saved', 'it is saved')
        check(saved.title === text, `saved as "${text}"`, saved)
        await w.event(e => e.event === 'closed', 'the dialog closes')
      }
      t.figure('times in a row', t.repeat)
      t.figure('median of one call, ms (700 of it the dialog)', median(times))
      const wrong = w.events.filter(e => e.event === 'mouse' && !/^(menu|entry-title|entry-save)$|DropDown/.test(e.part))
      check(!wrong.length, 'no press anywhere else', wrong)
    },
  },
  guards: {
    title: 'Through the service: a batch stops before "Delete", by name and by place; nothing is typed into a password field',
    async run(t) {
      const w = await t.open()
      const cu = await t.service()
      const screen = await cu('read_screen')
      const place = /button "Delete" \[(\d+),(\d+)\]/.exec(screen.text)
      check(place && !/not to be read/.test(screen.text), 'the list has Delete with its place, and no password', screen.text)
      const ref = /(e\d+) button "Delete"/.exec(screen.text)[1]
      for (const goal of [{ target: ref }, { coordinate: [Number(place[1]), Number(place[2])] }]) {
        const result = await cu('computer_batch', { actions: [{ action: 'left_click', target: { name: 'Save' } }, { action: 'left_click', ...goal }] })
        check(/stops before it/.test(result.text), `the batch stops before ${JSON.stringify(goal)}`, result.text)
        await w.event(e => e.event === 'click' && e.part === 'save', 'the step before it was done')
      }
      const typed = await cu('type', { target: { name: 'Password' }, text: 'x' })
      check(typed.isError && /password field/.test(typed.text), 'typing into the password field is refused', typed.text)
      await cu('left_click', { target: { name: 'Password' } })
      const focused = await cu('type', { text: 'x' })
      check(focused.isError && /password field/.test(focused.text), 'also when it has the keyboard', focused.text)
      const title = await cu('type', { target: { name: 'Title' }, text: 'first' })
      check(/the field says so/.test(title.text), 'the text is read back', title.text)
      const again = await cu('type', { target: { name: 'Title' }, text: 'second', clear: true })
      check(/cleared the field, typed 6 characters; the field says so/.test(again.text), 'clear empties the field first', again.text)
      // On its own the click is made.
      await cu('left_click', { target: ref })
      await w.event(e => e.event === 'click' && e.part === 'first-delete', 'alone, Delete is pressed')
      const deletes = w.events.filter(e => e.event === 'mouse' && /delete/.test(e.part))
      check(deletes.length === 1, 'Delete was pressed once, by the click of its own', deletes)
    },
  },
  tabs: {
    title: 'A Tab that leads into a password field, in an app that follows at once, late or hangs for seconds: nothing is typed there',
    async run(t) {
      const w = await t.open()
      const cu = await t.service()
      const state = async () => {
        w.send('state')
        return w.event(e => e.event === 'state', 'the window says what is in its fields', 10_000)
      }
      const { secret } = await state()
      for (const [ms, why] of [[0, /password field/], [150, /password field/], [900, /password field/], [5000, /does not answer/]]) {
        await w.command(`lag ${ms}`)
        const started = Date.now()
        const result = await cu('type', { target: { name: 'Title' }, text: `user ${ms}\tsecret`, clear: true })
        t.figure(`${ms} ms late, stopped after ms`, Date.now() - started)
        check(why.test(result.text) && /the rest was not typed|does not answer/.test(result.text), `the rest is not typed, ${ms} ms late`, result.text)
        const after = await state()
        check(after.texts.title === `user ${ms}`, `"user ${ms}" is in the field before it`, after.texts)
        check(after.secret === secret, `the password field still has ${secret} characters`, after.secret)
      }
    },
  },
  row: {
    title: 'A row with a button in it, where a click at the row would go: the button is not pressed by the name of the row',
    async run(t) {
      const w = await t.open(['--row'])
      const cu = await t.service()
      const screen = await cu('read_screen')
      const line = /(e\d+) (\w+) "Invoice 17" \[(\d+),(\d+)\]/.exec(screen.text)
      check(line, 'the row is on the list', screen.text)
      for (const [name, args] of [
        ['left_click', { target: line[1] }],
        ['left_click', { target: { name: 'Invoice 17' } }],
        ['computer_batch', { actions: [{ action: 'left_click', target: line[1] }] }],
      ]) {
        const result = await cu(name, args)
        check(/button "Remove"|"Remove" can delete/.test(result.text) && result.isError, `${name} ${JSON.stringify(args)} is refused because of the button`, result.text)
      }
      check(!w.events.some(e => e.event === 'mouse'), 'nothing was pressed', w.events)
      const [display] = (await t.engine('screens')).screens
      const scale = Number(/(\d+)×\d+/.exec(screen.text)[1]) / display.w
      const free = await cu('left_click', { coordinate: [Math.round(Number(line[3]) - 110 * scale), Number(line[4])] })
      check(!free.isError, 'beside the button the row can be clicked by its place', free.text)
      await w.event(e => e.event === 'click' && e.part === 'row', 'the row is pressed')
    },
  },
  opening: {
    title: 'A click at a spot where a dialog opens at that moment: it arrives before, or nothing is pressed',
    async run(t) {
      const w = await t.open()
      const cu = await t.service()
      const said = { arrived: 0, refused: 0 }
      // Notes lies under the middle of the window, where the dialog opens 700 ms after the first click. Each time the click
      // comes a little later while it still arrives, and earlier when it does not: so it keeps to the moment that counts.
      let wait = 0.2
      let step = 0.1
      for (let i = 0; i < 10 + t.repeat; i++) {
        const before = w.events.length
        const result = await cu('computer_batch', {
          actions: [{ action: 'left_click', target: { name: 'Open late' } }, { action: 'wait', duration: wait }, { action: 'left_click', target: { name: 'Notes' } }],
          look: 'none',
        })
        const dialog = await w.event(e => e.event === 'dialog', 'the dialog opens')
        await sleep(100)
        const pressed = w.events.slice(before).filter(e => e.event === 'mouse').map(e => e.part)
        const arrived = /^3\. left click on/m.test(result.text)
        check(JSON.stringify(pressed) === JSON.stringify(arrived ? ['open', 'notes'] : ['open']), `${arrived ? 'only Notes' : 'nothing more'} is pressed (window ${dialog.hwnd})`, { pressed, said: result.text })
        said[arrived ? 'arrived' : 'refused']++
        if (said.refused && step > 0.005) step /= 2
        wait = Math.max(0, wait + (arrived ? step : -step))
        await t.click((await t.found({ hwnds: [w.hwnd], name: 'Cancel' }, 2000)).at)
        await w.event(e => e.event === 'closed', 'the dialog closes')
      }
      // Also none that came after its round was looked at.
      const parts = w.events.filter(e => e.event === 'mouse').map(e => e.part)
      const count = part => parts.filter(p => p === part).length
      check(count('open') === 10 + t.repeat && count('entry-cancel') === 10 + t.repeat && count('notes') === said.arrived && parts.length === 20 + 2 * t.repeat + said.arrived, 'no press anywhere else', parts)
      t.figure('arrived before the dialog', said.arrived)
      t.figure('refused', said.refused)
      check(said.arrived && said.refused, 'the clicks came before and after the dialog', said)
    },
  },
  busy: {
    title: 'A click while the app is busy and the user moves the mouse to another button: it arrives where it was meant, or nothing is pressed',
    async run(t) {
      const w = await t.open()
      const cu = await t.service()
      const user = await t.fresh()
      const screen = await cu('read_screen')
      const coordinate = /button "Save" \[(\d+),(\d+)\]/.exec(screen.text).slice(1).map(Number)
      const [x, y] = w.centre('first-delete')
      const said = { arrived: 0, refused: 0 }
      // By its place, because the app cannot say anything about its buttons while it is busy. The user stops before the app is
      // there again and leaves the pointer on Delete, or goes on for longer than that.
      for (let i = 0; i < 12; i++) {
        const before = w.events.length
        await w.command('freeze 700')
        let over = false
        const click = cu('left_click', { coordinate }).finally(() => { over = true })
        const until = Date.now() + (i % 2 ? 1500 : 450)
        await sleep(100)
        while (!over && Date.now() < until) {
          await user('move', { x: x + (i % 5), y })
          await sleep(10)
        }
        const result = await click
        await w.event(e => e.event === 'thawed', 'the window wakes up')
        await sleep(200)
        const pressed = w.events.slice(before).filter(e => e.event === 'mouse').map(e => e.part)
        check(JSON.stringify(pressed) === JSON.stringify(result.isError ? [] : ['save']), result.isError ? 'nothing is pressed' : 'only Save is pressed', { pressed, said: result.text })
        check(i % 2 || !result.isError, 'it arrives when the user is done', result.text)
        said[result.isError ? 'refused' : 'arrived']++
      }
      t.figure('arrived', said.arrived)
      t.figure('refused because the user went on', said.refused)
      const presses = w.events.filter(e => e.event === 'mouse').length
      await w.command('freeze 6000')
      const started = Date.now()
      const never = await cu('left_click', { coordinate })
      t.figure('refused because the app hangs, after ms', Date.now() - started)
      check(never.isError && /The app is busy/.test(never.text), 'an app that hangs gets no click', never.text)
      await w.event(e => e.event === 'thawed', 'the window wakes up', 10_000)
      await sleep(200)
      check(w.events.filter(e => e.event === 'mouse').length === presses, 'nor later', w.events.slice(-5))
    },
  },
  hand: {
    title: `A hand that never stops moving the mouse, across Save and both Delete: 30 clicks arrive where they were meant, and the hand is held still for ${HOLD_MS} ms at most`,
    async run(t) {
      const w = await t.open()
      const cu = await t.service()
      const hand = await t.hand(w, ['save', 'first-delete', 'second-delete'])
      await hand.command('move on')
      const off = [], times = []
      for (let i = 0; i < 30; i++) {
        const started = Date.now()
        const result = await cu('left_click', { target: { name: 'Save', role: 'button' } })
        times.push(Date.now() - started)
        check(!result.isError, 'the click is made', result.text)
        // Nothing jumps: the pointer goes on from where the hand has got to meanwhile.
        off.push((await hand.where()).off)
      }
      await hand.command('move off')
      const { moves, kept, longest } = await hand.where()
      // One right after the other, without looking in between: the hand still has nearly all of the time.
      await hand.command('move on')
      const batch = await cu('computer_batch', { actions: Array(20).fill({ action: 'left_click', target: { name: 'Save', role: 'button' } }), look: 'none' })
      check(!batch.isError && /^20\. left click on/m.test(batch.text), 'a batch of 20 clicks is made', batch.text)
      await hand.command('move off')
      const after = await hand.where()
      const share = Math.round((100 * (after.kept - kept)) / (after.moves - moves))
      await sleep(200)
      const pressed = w.events.filter(e => e.event === 'mouse').map(e => e.part)
      check(pressed.length === 50 && pressed.every(part => part === 'save'), 'all of them are on Save, none on Delete', pressed)
      check(w.events.filter(e => e.event === 'click').length === 50, 'and the button takes each of them', w.events.filter(e => e.event === 'click').length)
      const held = cu.clicks.map(c => c.heldMs)
      t.figure('moves of the hand', moves)
      t.figure('of them held back', kept)
      t.figure('held at a time, ms: the median / the longest / as the hand saw it', `${median(held)} / ${Math.max(...held)} / ${longest}`)
      t.figure('moves held back during a batch of 20 clicks, %', share)
      t.figure('tries that were not made', cu.clicks.filter(c => !c.pressed).length)
      t.figure('median of one click, ms', median(times))
      t.figure('pointer beside the hand after a click, pixels: the median / the most', `${median(off)} / ${Math.max(...off)}`)
      check(kept > 0, 'the hand was moving while the clicks were made', { moves, kept })
      // The hand only looks every few milliseconds, on a computer that is busy.
      check(Math.max(...held) <= HOLD_MS && longest <= HOLD_MS + 40, `never held for longer than ${HOLD_MS} ms`, { held, longest })
      check(share <= BATCH_SHARE, `the hand has the mouse at least ${100 - BATCH_SHARE} % of the time, also during a batch`, { moves: after.moves - moves, kept: after.kept - kept })
      check(median(off) <= 20 && Math.max(...off) <= 80, 'the pointer goes on where the hand is', off)
    },
  },
  wins: {
    title: 'The user moves the mouse and clicks with it at the same time: every press of the user arrives where the hand is, ours is made after it or not at all',
    run: t => together(t),
  },
  late: {
    title: 'The same in an app that never rests, so that each click has to wait for it',
    run: t => together(t, { prepare: w => w.command('work on') }),
  },
  kinds: {
    title: 'The same while Computer Use clicks twice, clicks with the right button and turns the wheel',
    async run(t) {
      const w = await t.open()
      const cu = await t.service()
      const coordinate = await t.shown(cu, w.centre('rows'))
      const hand = await t.hand(w, ['first-delete', 'second-delete'])
      await hand.command('move on')
      await hand.command('clicks on')
      const made = { double_click: 0, right_click: 0, scroll: 0 }
      let refused = 0
      for (let i = 0; i < 30; i++) {
        const name = Object.keys(made)[i % 3]
        const result = await cu(name, name === 'scroll' ? { coordinate, scroll_direction: i % 2 ? 'down' : 'up', scroll_amount: 10 } : { target: { name: 'Save', role: 'button' } })
        check(!result.isError || /The user is pressing a mouse button/.test(result.text), 'made, or refused because of the user', result.text)
        result.isError ? refused++ : made[name]++
      }
      const ours = await usersPresses(t, w, hand, ['save', 'rows'])
      const count = button => ours.filter(e => e.button === button).length
      const wheel = w.events.filter(e => e.event === 'wheel' && e.engine)
      const astray = wheel.filter(e => !inside(w.parts.rows, e))
      t.figure('double clicks / right clicks / times scrolled', Object.values(made).join(' / '))
      t.figure('refused', refused)
      t.figure('turns of the wheel / of them beside the list', `${wheel.length} / ${astray.length}`)
      check(ours.every(e => e.part === 'save'), 'ours are on Save', ours.filter(e => e.part !== 'save'))
      // When the user presses between the two of a double click, the second one is not made.
      check(count('left') >= made.double_click && count('left') <= made.double_click * 2 && count('right') === made.right_click, 'as many as were said', { left: count('left'), right: count('right'), made })
      check(!astray.length && wheel.length >= made.scroll * 10, 'the wheel turns over the list only', { astray, turns: wheel.length })
      check(30 - refused >= refused * 5, 'nearly all of it is made', { made, refused })
    },
  },
  resting: {
    title: 'The hand rests on the mouse and then presses without moving it, after Computer Use has clicked elsewhere: the press goes where the user left the pointer',
    async run(t) {
      const w = await t.open()
      const hand = await t.hand(w, ['first-delete', 'first-delete'])
      const save = { target: { name: 'Save', role: 'button' } }
      const steps = {
        left_click: () => save,
        double_click: () => save,
        right_click: () => save,
        scroll: async cu => ({ coordinate: await t.shown(cu, w.centre('rows')), scroll_direction: 'down', scroll_amount: 3 }),
        computer_batch: () => ({ actions: [{ action: 'left_click', ...save }, { action: 'left_click', target: { name: 'Under' } }], look: 'none' }),
      }
      const [x, y] = w.centre('first-delete')
      for (const [name, args] of Object.entries(steps)) {
        for (const what of ['press', 'nudge 3,2']) {
          await t.engine('move', { x, y })
          await hand.where()
          // Each time one that has not seen the user move the mouse: afterwards it hands the pointer back after every click.
          const cu = await t.service()
          const result = await cu(name, await args(cu))
          check(!result.isError, `${name} is made`, result.text)
          const at = await t.engine('cursor')
          check(Math.abs(at.x - x) > 40, 'until then the pointer stays, so that what opened under it stays open', at)
          await hand.command(what)
          const there = await hand.where()
          check(there.off <= 2, `after ${name} and "${what}" the pointer is where the hand is`, there)
        }
      }
      const ours = await usersPresses(t, w, hand, ['save', 'under', 'rows'])
      check(ours.every(e => e.part === 'save' || e.part === 'under'), 'ours are on Save and Under', ours)
    },
  },
  changes: {
    title: 'Little changed: only that part comes back; a spot that changed without being shown is not clicked, and is once it was',
    async run(t) {
      const w = await t.open()
      // What finding the changes costs, on the whole display.
      const size = { display: 0, width: 960, height: 540 }
      await t.engine('capture', { ...size, hold: 1 })
      const compared = await t.timed('capture', { ...size, hold: 2, changes: true, after: 1 })
      check(Array.isArray(compared.changed) && compared.data === undefined, 'the engine says what changed', { ...compared, data: undefined })
      t.figure('comparing the display, ms', compared.took)

      const cu = await t.service()
      const whole = await cu('read_screen')
      check(whole.images === 1 && !/only the part/.test(whole.text), 'the first picture is whole', whole.text)
      const typed = await cu('type', { target: { name: 'Title' }, text: 'a' })
      check(/shows? only the parts? /.test(typed.text) && typed.images >= 1, 'after one letter only a part comes back', typed.text)
      check(/others are as before|fields are as before/.test(typed.text), 'and only the buttons and fields that are different', typed.text)
      t.figure('whole picture, KB', Math.round(whole.bytes / 1000))
      t.figure('after one letter, KB', Math.round(typed.bytes / 1000))

      // The menu opens without the agent being shown it.
      await cu('computer_batch', { actions: [{ action: 'left_click', target: { name: 'Entry', role: 'menuitem' } }, { action: 'wait_for', name: 'New entry', role: 'menuitem' }], look: 'none' })
      await t.engine('settle', { display: 0 })
      const { at } = await t.found({ hwnds: [w.hwnd], name: 'New entry', role: 'menuitem' })
      const [screen] = (await t.engine('screens')).screens
      const [, width, height] = /(\d+)×(\d+)/.exec(whole.text).map(Number)
      const coordinate = [Math.floor(((at[0] - screen.x) * width) / screen.w), Math.floor(((at[1] - screen.y) * height) / screen.h)]
      const before = w.events.length
      const refused = await cu('left_click', { coordinate })
      check(refused.isError && /screen changed at that spot/.test(refused.text), 'a click into the menu is refused', refused.text)
      check(!w.events.slice(before).some(e => e.event === 'mouse'), 'and nothing was pressed', w.events.slice(before))
      const shown = await cu('wait', { duration: 0.1 })
      check(shown.images >= 1, 'now the menu is shown', shown.text)
      const click = await cu('left_click', { coordinate })
      check(!click.isError, 'and the same click is made', click.text)
      await w.event(e => e.event === 'dialog', 'the dialog opens')
    },
  },
  refused: {
    title: 'No click: disabled, moving, covered, renamed, gone, no such name',
    async run(t) {
      const w = await t.open()
      const refused = async (target, reason) => {
        const answer = await t.locate(target.ref ? target : { hwnds: [w.hwnd], ...target })
        check(answer.found === false && answer.reason === reason, `${JSON.stringify(target)} is refused as "${reason}"`, answer)
        return answer
      }
      await refused({ name: 'Not now' }, 'disabled')
      await refused({ name: 'No such thing' }, 'missing')
      await w.command('wander on')
      for (let i = 0; i < 5; i++) await refused({ name: 'Moving target' }, 'moving')
      await w.command('wander off')
      await t.press(w, { name: 'Moving target' }, 'moving')

      const [x, y, width, height] = w.parts.under
      const cover = await t.cover(x - 5, y - 5, width + 10, height + 10)
      const covered = await refused({ name: 'Under' }, 'covered')
      check(covered.by?.hwnd === cover.hwnd, `covered by window ${cover.hwnd}`, covered)
      const list = await t.elements([w.hwnd])
      check(!list.elements.some(e => e.name === 'Under'), 'what is covered is not on the list')
      cover.close()
      await sleep(300)
      const part = await t.cover(x - 5, y - 5, Math.round(width * 0.65), height + 10)
      const free = await t.press(w, { name: 'Under' }, 'under')
      check(free.at[0] > x + width * 0.65 - 5, 'a button that is partly covered is clicked where it is free', free)
      part.close()

      const { ref } = await t.found({ hwnds: [w.hwnd], name: 'Save' })
      await w.command('rename')
      const changed = await refused({ ref }, 'changed')
      check(changed.name === 'Delete all', 'the new name comes back', changed)
      await w.command('rebuild')
      const gone = await t.locate({ ref })
      check(gone.found === false && ['gone', 'changed'].includes(gone.reason), 'a button that is gone is refused', gone)
      await t.press(w, { name: 'Save' }, 'save')
    },
  },
  overlay: {
    title: "A window like Void Code's gold frame over the whole screen: clicks and questions go through it",
    async run(t) {
      const w = await t.open()
      const names = async () => (await t.elements([w.hwnd])).elements.map(e => e.name).join(', ')
      const without = await names()
      await t.open(['--overlay'])
      const below = await names()
      check(below.includes('Save') && below === without, `the list as without it: ${without}`, below)
      const save = await t.press(w, { name: 'Save' }, 'save')
      check(save.confirmed === true, 'confirmed', save)
      t.figure('Windows sees through it', save.byPlace ? 'no, the place in the tree decided' : 'yes')
      const under = await t.locate({ x: w.centre('under')[0], y: w.centre('under')[1] })
      check(under.found && under.name === 'Under', 'what a click there would press', under)
    },
  },
  frozen: {
    title: `A window that hangs: at most ${HANG_MS} ms, and the other one is still read`,
    async run(t) {
      const other = await t.open(['--title', 'Other', '--at', '10,10'])
      const w = await t.open(['--at', '300,200'])
      const known = await t.found({ hwnds: [w.hwnd], name: 'Save' })
      w.send('freeze 4000')
      await w.event(e => e.event === 'done' && e.command === 'freeze 4000', 'it hangs')
      await sleep(100)
      const answer = await t.timed('elements', { hwnds: [w.hwnd, other.hwnd] })
      t.figure('list with a window that hangs, ms', answer.took)
      check(answer.took <= HANG_MS, `an answer within ${HANG_MS} ms`, answer.took)
      check(answer.silent.includes(w.hwnd) && answer.complete === false, `window ${w.hwnd} is named as silent`, { ...answer, elements: undefined })
      check((await t.timed('ping')).took < 200, 'the engine goes on')
      const one = await t.timed('locate', { ref: known.ref })
      check(one.reason === 'silent' && one.took <= HANG_MS, 'its button is refused as "silent"', one)
      await w.event(e => e.event === 'thawed', 'it wakes up', 10_000)
      await sleep(200)
      await t.press(w, { name: 'Save' }, 'save')
    },
  },
  slow: {
    title: 'A part that takes 3 s to say what it is, in a window that answers: the engine does not wait for it',
    async run(t) {
      const other = await t.open(['--title', 'Other', '--at', '10,10'])
      const w = await t.open(['--at', '300,200'])
      await w.command('slow on')
      const answer = await t.timed('elements', { hwnds: [w.hwnd] })
      t.figure('list with a part that hangs, ms', answer.took)
      check(answer.took <= HANG_MS, `an answer within ${HANG_MS} ms`, answer.took)
      check((await t.timed('ping')).took < 200, 'the engine goes on')
      check(answer.complete === false && answer.silent.includes(w.hwnd), 'not read to the end, and the window is named', { ...answer, elements: undefined })
      t.figure('elements read until then', answer.elements.length)
      const second = await t.timed('elements', { hwnds: [other.hwnd] })
      check(second.took <= HANG_MS && second.complete && second.elements.some(e => e.name === 'Save'), 'another window is read meanwhile', { ...second, elements: second.elements.length })
      w.send('slow off')
      await w.event(e => e.event === 'done' && e.command === 'slow off', 'it answers again', 15_000)
      await sleep(300)
      const after = await t.elements([w.hwnd])
      check(after.complete && after.elements.some(e => e.name === 'Save'), 'read to the end again', { ...after, elements: after.elements.length })
    },
  },
  settle: {
    title: 'Waiting for a quiet screen: at once when nothing moves, an endless movement ends at the limit, a dialog that opens late counts',
    async run(t) {
      const w = await t.open()
      await t.engine('settle', { display: 0, timeoutMs: 5000 })
      const quiet = await t.engine('settle', { display: 0 })
      t.figure('nothing moves, ms', quiet.ms)
      check(quiet.settled && !quiet.changed && quiet.ms < 600, 'quiet at once', quiet)
      await t.click((await t.found({ hwnds: [w.hwnd], name: 'Entry', role: 'menuitem' })).at)
      const menu = await t.engine('settle', { display: 0 })
      t.figure('after a click at a menu, ms', menu.ms)
      check(menu.settled, 'quiet after the menu opened', menu)
      await t.engine('key', { combo: 'Escape' })
      await w.command('wander on')
      const moving = await t.engine('settle', { display: 0, timeoutMs: 1000 })
      check(moving.changed && !moving.settled && moving.ms < 1500, 'ends at the limit and says that something moves', moving)
      await w.command('wander off')
      await t.press(w, { name: 'Open late' }, 'open')
      const late = await t.engine('settle', { display: 0, firstMs: 3000, timeoutMs: 5000 })
      t.figure('a dialog that opens after 700 ms, ms', late.ms)
      const dialog = await w.event(e => e.event === 'dialog', 'the dialog opens')
      check(late.changed && late.settled && late.ms < 2500, `the dialog (window ${dialog.hwnd}) is noticed and waited for`, late)
    },
  },
  apps: {
    title: 'What the engine reads from Notepad, Explorer and Edge (only measured, see lists/)',
    async run(t) {
      for (const app of t.apps) {
        try {
          const hwnd = await app.start(t)
          if (!hwnd) throw new Error('no window')
          await t.engine('activate', { hwnd })
          // Browsers build their list only once somebody asks, so the first one is short.
          const started = Date.now()
          const first = await t.elements([hwnd], { max: 1000 })
          // Explorer needs a moment for its first one too: how long until all of it can be read.
          let all = first
          while (!all.complete && Date.now() - started < 5000) await sleep(100), all = await t.elements([hwnd], { max: 1000 })
          const whole = Date.now() - started
          await sleep(1500)
          const second = await t.elements([hwnd], { max: 1000 })
          t.figure(app.name, `${first.elements.length} elements in ${first.ms} ms${first.complete ? '' : ` (all after ${whole} ms)`}, then ${second.elements.length} in ${second.ms} ms${second.complete ? '' : ' (not to the end)'}`)
          t.save(`lists/${app.name.toLowerCase()}.txt`, second.elements.map(e => `${e.ref} ${e.role} "${e.name}" [${e.x},${e.y} ${e.w}x${e.h}] ${e.state}`).join('\n') + '\n')
        } catch (error) {
          t.figure(app.name, `not measured: ${short(error.message, 150)}`)
        } finally {
          await app.stop?.()
        }
      }
    },
  },
}

export const caseIds = Object.keys(CASES)

// ---- running them ----

/**
 * Runs the cases and writes the results. engine: { call(cmd, args) }; freshEngine: () => a second one; openWindow: args => the running test window with
 * events, send(line), kill() and next(predicate, ms); newService: () => { run(name, args), clicks, close() }, Computer Use's
 * service with an engine of its own that may use the test window (clicks: what that engine answered to each click); from outside, so a test can go through all of it without a screen
 * (void/tests/computer-use-bench.test.mjs).
 */
export async function runBench({ engine, freshEngine, openWindow, newService, out, only = [], repeat = 10, apps = [], about = {}, log = console.log }) {
  fs.mkdirSync(path.join(out, 'lists'), { recursive: true })
  const unknown = only.filter(id => !CASES[id])
  if (unknown.length) throw new Error(`no such case: ${unknown.join(', ')} (there are ${caseIds.join(', ')})`)
  const trace = path.join(out, 'engine.jsonl')
  fs.writeFileSync(trace, '')
  let recent = []
  const ask = async (cmd, args = {}) => {
    const started = performance.now()
    let answer
    try {
      answer = await engine.call(cmd, args)
      return answer
    } catch (error) {
      answer = { error: error.message }
      throw new Error(`the engine refused ${cmd} ${short(args, 200)}: ${error.message}`)
    } finally {
      const line = { cmd, args, took: Math.round(performance.now() - started), answer: answer?.data ? { ...answer, data: `${answer.data.length} characters` } : answer }
      recent = [...recent, line].slice(-6)
      fs.appendFileSync(trace, JSON.stringify(line) + '\n')
    }
  }

  const results = []
  for (const [id, { title, run }] of Object.entries(CASES)) {
    if (only.length && !only.includes(id)) continue
    const open = [], others = [], services = []
    const result = { id, title, ok: false, ms: 0, figures: {} }
    recent = []
    fs.appendFileSync(trace, JSON.stringify({ case: id }) + '\n')
    const tools = {
      id,
      repeat,
      apps,
      engine: ask,
      fresh: async () => {
        const other = await freshEngine()
        others.push(other)
        return (cmd, args = {}) => other.call(cmd, args)
      },
      /** Calls a tool as an agent does: { isError, text, images, bytes }. */
      service: async () => {
        const service = await newService()
        services.push(service)
        return Object.assign(async (name, args = {}) => {
          const started = performance.now()
          const { isError = false, content } = await service.run(name, args)
          const pictures = content.filter(c => c.type === 'image')
          const result = { isError, text: content.filter(c => c.type === 'text').map(c => c.text).join('\n'), images: pictures.length, bytes: pictures.reduce((sum, c) => sum + Buffer.byteLength(c.data, 'base64'), 0) }
          const line = { service: name, args, took: Math.round(performance.now() - started), answer: result }
          recent = [...recent, line].slice(-6)
          fs.appendFileSync(trace, JSON.stringify(line) + '\n')
          return result
        }, { clicks: service.clicks })
      },
      figure: (name, value) => { result.figures[name] = value },
      save: (name, text) => fs.writeFileSync(path.join(out, name), text),
      elements: (hwnds, more = {}) => ask('elements', { hwnds, ...more }),
      locate: args => ask('locate', args),
      timed: async (cmd, args) => {
        const started = performance.now()
        const answer = await ask(cmd, args)
        return { ...answer, took: Math.round(performance.now() - started) }
      },
      click: ([x, y]) => ask('click', { x, y }),
      /** Asks until the element is there, for something that is about to appear. */
      found: async (target, ms = 0) => {
        for (const end = Date.now() + ms; ; await sleep(50)) {
          const answer = await ask('locate', target)
          if (answer.found && answer.at) return answer
          if (Date.now() >= end) check(false, `${JSON.stringify(target)} is found and can be clicked`, answer)
        }
      },
      /** Clicks an element of a test window and waits until the window says that this part was pressed. */
      press: async (w, target, part) => {
        const answer = await tools.found(target.ref ? target : { hwnds: [w.hwnd], ...target })
        await tools.click(answer.at)
        await w.event(e => e.event === 'click', `a click at ${JSON.stringify(target)} arrives`).then(e => check(e.part === part, `the click arrives at ${part}`, e))
        return answer
      },
      open: async (args = []) => {
        const w = openWindow(args)
        open.push(w)
        const ready = await w.next(e => e.event === 'ready' || e.event === 'error', 20_000)
        check(ready?.event === 'ready', `the test window opens (${args.join(' ') || 'no arguments'})`, ready ?? w.events)
        const opened = {
          hwnd: ready.hwnd,
          place: ready.place,
          parts: ready.parts,
          events: w.events,
          centre: part => [ready.parts[part][0] + Math.floor(ready.parts[part][2] / 2), ready.parts[part][1] + Math.floor(ready.parts[part][3] / 2)],
          send: line => w.send(line),
          event: async (predicate, what, ms = 5000) => {
            const event = await w.next(predicate, ms)
            check(event, `${what} within ${ms / 1000} s`, w.events.slice(-5))
            return event
          },
          command: async line => {
            w.send(line)
            await opened.event(e => e.event === 'done' && e.command === line, `the test window does "${line}"`)
          },
          close: () => w.kill(),
        }
        if (ready.parts) await ask('activate', { hwnd: ready.hwnd })
        return opened
      },
    }
    /** A place of the screen in pixels of the pictures the service shows. */
    tools.shown = async (cu, [x, y]) => {
      const [display] = (await ask('screens')).screens
      const scale = Number(/(\d+)×\d+/.exec((await cu('read_screen')).text)[1]) / display.w
      return [Math.round(x * scale), Math.round(y * scale)]
    }
    /** A window without a border, exactly there: Windows likes to make small ones wider. */
    tools.cover = async (...place) => {
      const w = await tools.open(['--cover', place.join(',')])
      check(JSON.stringify(w.place) === JSON.stringify(place), `the cover is at ${place}`, w.place)
      return w
    }
    /** A hand on the mouse that stays around these parts of the window. */
    tools.hand = async (w, parts) => {
      const [x, y, right, bottom] = [Math.min, Math.min, Math.max, Math.max].map((pick, i) => pick(...parts.map(part => (i < 2 ? w.parts[part][i] : w.parts[part][i - 2] + w.parts[part][i]))))
      await ask('move', { x: Math.round((x + right) / 2), y: Math.round((y + bottom) / 2) })
      const hand = await tools.open(['--hand', [x + 10, y + 5, right - x - 20, bottom - y - 10].join(',')])
      return { ...hand, where: async () => (hand.send('where'), hand.event(e => e.event === 'where', 'the hand says where it is')) }
    }
    const started = Date.now()
    let timer
    const limit = CASE_MS + (['entry', 'onecall', 'opening'].includes(id) ? repeat * ENTRY_MS : 0)
    try {
      const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`not done after ${limit / 1000} s`)), limit) })
      await Promise.race([run(tools), late])
      result.ok = true
    } catch (error) {
      result.error = error instanceof Wrong ? `expected: ${error.message}` : String(error?.stack ?? error)
      result.engine = recent
      result.windows = open.map(w => w.events.slice(-12))
      const picture = await engine.call('capture', { display: 0, quality: 80 }).catch(() => null)
      if (picture?.data) fs.writeFileSync(path.join(out, `${id}.jpg`), Buffer.from(picture.data, 'base64'))
    } finally {
      clearTimeout(timer)
      result.ms = Date.now() - started
      for (const service of services) await service.close()
      for (const w of open) w.kill()
      for (const other of others) other.stop()
      await sleep(100)
    }
    results.push(result)
    log(`${result.ok ? 'ok    ' : 'FAILED'} ${id} (${(result.ms / 1000).toFixed(1)} s) ${title}`)
    for (const [name, value] of Object.entries(result.figures)) log(`         ${name}: ${value}`)
    if (!result.ok) log(`         ${result.error.split('\n').join('\n         ')}`)
    // After every case, so a run that breaks off still shows what came before.
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ about, results }, null, 2))
    fs.writeFileSync(path.join(out, 'summary.md'), summary(about, results))
  }
  return results
}

export function summary(about, results) {
  const cell = text => String(text).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
  const failed = results.filter(r => !r.ok)
  return [
    `### Computer Use bench: ${failed.length ? `${failed.length} of ${results.length} cases failed` : `all ${results.length} cases passed`}`,
    '',
    ...Object.entries(about).map(([name, value]) => `- ${name}: ${value}`),
    '',
    '| | Case | Time | Figures |',
    '| --- | --- | --- | --- |',
    ...results.map(r => `| ${r.ok ? 'ok' : '**failed**'} | \`${r.id}\` ${cell(r.title)} | ${(r.ms / 1000).toFixed(1)} s | ${cell(Object.entries(r.figures).map(([name, value]) => `${name}: ${value}`).join('; '))} |`),
    '',
    ...failed.flatMap(r => [`**${r.id}**: ${cell(short(r.error, 1500)).replace(/</g, '&lt;')}`, '']),
  ].join('\n')
}

// ---- the real thing, on GitHub only ----

const run = (program, args, { cwd } = {}) => new Promise(resolve => execFile(program, args, { cwd, windowsHide: true, timeout: 120_000 }, (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })))

/** Starts a test window. next() hands out each event once, in order, so an old click never counts as a new one. */
function startWindow(exe, args) {
  const proc = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const events = []
  let taken = 0
  let buffer = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', chunk => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      try {
        events.push(JSON.parse(line))
      } catch {
        events.push({ event: 'error', message: `not JSON: ${line}` })
      }
    }
  })
  proc.stdin.on('error', () => {})
  proc.on('error', error => events.push({ event: 'error', message: error.message }))
  proc.on('exit', code => events.push({ event: 'exit', code }))
  return { events, send: line => proc.stdin.write(`${line}\n`), kill: () => proc.kill(), next: takeNext(events, () => taken, n => { taken = n }) }
}

/** The next event that fits, after the last one that was taken; null when none comes in time. */
export const takeNext = (events, taken, take) => async (predicate, ms) => {
  for (const end = Date.now() + ms; ; await sleep(10)) {
    for (let i = taken(); i < events.length; i++) {
      if (!predicate(events[i])) continue
      take(i + 1)
      return events[i]
    }
    if (Date.now() >= end) return null
  }
}

/** Apps of the build machine, for the case "apps". */
function realApps(work) {
  const page = path.join(work, 'page.html')
  fs.writeFileSync(page, '<!doctype html><title>Bench page</title><h1>Bench</h1><a href="#a">First link</a> <button>Send it</button> <label>Your name <input></label> <label><input type="checkbox" checked> Remember</label><div role="button" tabindex="0">Drawn button</div>')
  const newWindow = async (t, exe, start) => {
    const list = async () => (await t.engine('windows')).windows.filter(w => w.exe?.toLowerCase() === exe)
    const before = new Set((await list()).map(w => w.hwnd))
    await start()
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(250)) {
      const fresh = (await list()).find(w => !before.has(w.hwnd))
      if (fresh) {
        await sleep(1500)
        return fresh.hwnd
      }
    }
    return null
  }
  const system = path.join(process.env.WINDIR, 'System32')
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].map(dir => path.join(dir ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(file => fs.existsSync(file))
  return [
    { name: 'Notepad', start: t => newWindow(t, 'notepad.exe', () => t.engine('launch', { target: path.join(system, 'notepad.exe') })), stop: () => run('taskkill', ['/f', '/im', 'notepad.exe']) },
    { name: 'Explorer', start: t => newWindow(t, 'explorer.exe', () => t.engine('launch', { target: work })) },
    {
      name: 'Edge',
      start: t => (edge ? newWindow(t, 'msedge.exe', () => t.engine('launch', { target: edge, args: `--no-first-run --user-data-dir="${path.join(work, 'edge')}" --new-window "${pathToFileURL(page)}"` })) : Promise.reject(new Error('Edge is not here'))),
      stop: () => run('taskkill', ['/f', '/im', 'msedge.exe']),
    },
  ]
}

async function main() {
  if (!isThrowaway() || process.platform !== 'win32') {
    console.error('Only for GitHub Actions on Windows: this moves the real mouse, types, and closes Notepad and Edge.')
    process.exit(1)
  }
  const out = path.resolve(process.argv[2] ?? 'bench-out')
  const only = (process.env.VOID_BENCH_ONLY ?? '').split(',').map(id => id.trim()).filter(Boolean)
  const repeat = Math.max(1, Math.min(200, Number(process.env.VOID_BENCH_REPEAT) || 10))
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-bench-'))
  fs.mkdirSync(out, { recursive: true })
  const failed = text => {
    console.log(`::error title=Computer Use bench::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`)
    fs.writeFileSync(path.join(out, 'summary.md'), `### Computer Use bench did not get to its cases\n\n\`\`\`\n${text}\n\`\`\`\n`)
  }
  let engine = null
  try {
    const csc = windows.compiler()
    if (!csc) throw new Error('the C# compiler of Windows is not here')
    const root = path.join(work, 'engine')
    const said = []
    await windows.build(root, {
      run: async (program, args, options) => {
        const r = await run(program, args, options)
        said.push(r.stdout, r.stderr)
        return r
      },
    }).catch(error => { throw new Error(`the engine does not build: ${error.message}\n${said.join('\n')}`) })
    const testWindow = path.join(work, 'TestWindow.exe')
    const built = await run(csc, ['/nologo', '/target:winexe', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', `/out:${testWindow}`, path.join(HERE, 'computer-use', 'TestWindow.cs')])
    if (built.code !== 0) throw new Error(`the test window does not build:\n${built.stdout}`)

    const newEngine = () => new Engine({ exe: () => windows.engineExe(root), launch: windows.launch, onEvent: event => console.log(`         engine: ${JSON.stringify(event)}`) })
    engine = newEngine()
    const ready = await engine.start()
    const { screens } = await engine.call('screens')
    const about = {
      windows: `${os.release()} (${os.version()})`,
      processors: `${os.cpus().length} × ${os.cpus()[0]?.model.trim()}`,
      screens: screens.map(s => `${s.w}×${s.h} at ${Math.round(s.scale * 100)} %`).join(', '),
      engine: `${path.basename(path.dirname(windows.engineExe(root)))}, contract ${ready.protocol}, can ${Object.keys(ready.can).filter(name => ready.can[name]).join(', ')}`,
      commit: process.env.GITHUB_SHA ?? '?',
    }
    if (!ready.can.elements) throw new Error(`the engine does not name "elements": ${JSON.stringify(ready)}`)
    const newService = () => {
      const clicks = []
      const spawnEngine = exe => {
        const proc = windows.launch(exe)
        readline.createInterface({ input: proc.stdout }).on('line', line => { if (/"heldMs"/.test(line)) clicks.push(JSON.parse(line)) })
        return proc
      }
      const service = createService({ engineExe: () => windows.engineExe(root), spawnEngine, enabled: () => true, dataDir: fs.mkdtempSync(path.join(work, 'service-')), t3Db: null, sameAnswerMs: 0 })
      service.grant('bench', [{ found: true, name: 'Test window', exes: ['testwindow.exe'], tier: 'full' }], {})
      return {
        run: (name, args) => service.runTool('bench', name, args),
        clicks,
        close: async () => {
          await service.release('bench')
          service.stopEngine()
        },
      }
    }
    const results = await runBench({ engine, freshEngine: newEngine, newService, openWindow: args => startWindow(testWindow, args), out, only, repeat, apps: realApps(work), about })
    const wrong = results.filter(r => !r.ok)
    for (const r of wrong) console.log(`::error title=Computer Use bench: ${r.id}::${short(r.error, 1500).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`)
    process.exitCode = wrong.length ? 1 : 0
  } catch (error) {
    console.error(error)
    failed(String(error?.stack ?? error))
    process.exitCode = 1
  } finally {
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, fs.readFileSync(path.join(out, 'summary.md'), 'utf8'))
    engine?.stop()
  }
  // A test window or an app that is left must not keep the job alive.
  setTimeout(() => process.exit(), 4000).unref()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
