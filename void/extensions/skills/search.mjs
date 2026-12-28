// Skills & Plugins: finding a skill by what somebody types, in German or English, on this computer alone. No model and
// no net: the list has German titles, sentences and words of its own (catalog/texts.json), a short list of words that
// mean the same leads from one language to the other, and spelling is forgiven.

/** Word beginnings that mean the same. German ones as fold() writes them. */
const SAME = [
  'zusammenfug zusammenfuhr merge combine verbind kombinier vereinig', 'trenn teil split aufteil', 'ubersetz translat dolmetsch', 'transkri transcri mitschrift abtipp verschriftlich diktat diktier', 'untertitel subtitle caption',
  'vorles tts speech sprachausgab vertont voiceover', 'sprach voice stimm', 'bild image pictur foto photo grafik', 'zeichn draw mal paint', 'video film clip', 'musik music song lied', 'ton audio sound', 'plakat poster flyer', 'webseit website homepag internetseit',
  'oberflach interfac ui', 'gestalt design aussehen layout', 'dunkel dark', 'folie slide prasentation presentation powerpoint pptx vortrag referat', 'tabell spreadsheet excel xlsx kalkulation', 'diagramm chart graph', 'dokument document', 'word docx', 'brief letter anschreib',
  'formular form', 'ausfull fill', 'vorlag template', 'notiz note', 'zusammenfass summar', 'bericht report', 'besprech meeting sitzung termin', 'tagesordnung agenda', 'recherch research nachforsch', 'aufgab task todo ticket issue', 'suche search find', 'datenbank database',
  'fehl bug error problem', 'test prufung', 'sicherheit security', 'luck vulnerabil schwachstell', 'veroffentlich deploy publish hosting', 'browser playwright', 'bildschirmfoto screenshot', 'rechnung invoice', 'bezahl pay zahl payment', 'kund customer crm', 'anmeld login auth signin',
  'handy mobil app smartphon', 'lern learn kurs', 'spiel game', 'erklar explain', 'verbesser improv optimier', 'aufraum clean refactor', 'schreib writ', 'text texterkennung ocr', 'scan gescannt', 'umwandl convert konvertier', 'automatisier automat', 'mail email', 'karte map', 'lebenslauf bewerbung resume cv',
  'maskottch mascot haustier pet', 'animation animiert animat', 'gif sticker', 'anweis prompt',
].map(group => group.split(' '))
/** Says nothing about which skill is meant. */
const EMPTY = new Set('zwei drei alle furs ans beim gern lassen lass immer etwas ich du er wir ihr man mir mich dir mein meine meinen meinem meiner dein deine kann konnen kannst soll sollen will wollen mochte moechte wurde bitte mal der die das den dem des ein eine einen einem einer und oder aber mit ohne fur von vom zu zum zur im in ins am an auf aus bei nach uber unter um wie was wo wer welche welcher ist sind hat habe haben es sich nicht auch noch nur so als wenn dass agent the a an and or of to for with without from in on at by is are be my your i you it that this how what do does can want need please'.split(' '))
/** Fits nearly every skill. */
const WEAK = new Set('skill einbau mach erstell bau schreib bearbeit hilf nutz benutz verwend neu gut einfach schnell automatisch alles datei dat make creat build use new help file edit writ'.split(' '))
/** Asked for by name, the makers' clouds are not put behind everything else. */
const CLOUDS = /^(?:azur|googl|gcp|aws|amazon|cloud|microsoft|kubernet|aks|gke|bigquery|cloudflar)/

const FIELDS = { titles: 10, name: 9, words: 7, texts: 4, by: 5, description: 1.2 }

/** One spelling for ä, ae and a, whatever somebody's keyboard has. */
const fold = text => text.toLowerCase().normalize('NFKC').replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '').replace(/(?<![aeiouq])([aou])e/g, '$1')
/** The word without its ending, German or English. */
const stem = word => {
  if (word.length < 5) return word.length === 4 && word.endsWith('s') ? word.slice(0, 3) : word
  const short = word.replace(/(?:(?<=ung)en|ern|est|ing|en|er|em|es|ed|e|n|s|t)$/, '')
  return short.length >= 3 ? short : word
}
const wordsOf = text => fold(text ?? '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** Whether one is the other with at most `most` letters wrong, missing, too many or swapped. */
function isNear(a, b, most) {
  if (Math.abs(a.length - b.length) > most) return false
  let [before, last] = [[], Array.from({ length: b.length + 1 }, (_, at) => at)]
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1)
    }
    if (Math.min(...row) > most) return false
    ;[before, last] = [last, row]
  }
  return last[b.length] <= most
}

/** How well a word of a skill answers the one that was asked for, 0 to 1; both as { word, stem }. */
function likeness(asked, there) {
  if (asked.word === there.word) return 1
  if (asked.stem === there.stem) return 0.95
  // Still being typed, or the first part of a longer word.
  if (asked.word.length >= 2 && there.word.startsWith(asked.word)) return asked.word.length >= 4 || there.word.length <= asked.word.length + 2 ? 0.8 : 0.5
  // German puts words together: "Worddokument", "Haushaltstabelle".
  const rest = asked.stem.length - there.stem.length
  if (rest >= 3 && ((there.stem.length >= 4 && asked.word.startsWith(there.stem)) || (there.stem.length >= 5 && asked.stem.endsWith(there.stem)))) return 0.6
  return asked.stem.length >= 5 && there.stem.endsWith(asked.stem) ? 0.6 : 0
}
/** The same for a word that nothing answers: maybe it is only misspelled. */
function guess(asked, there) {
  const [a, b] = [asked.word, there.word]
  const short = Math.min(a.length, b.length)
  if (a[0] !== b[0] || short < 3) return 0
  return isNear(a, b, short >= 8 ? 2 : 1) && (short > 3 || a.length === b.length) && (short > 3 || [...a].sort().join() === [...b].sort().join()) ? 0.6 : 0
}

/** `skills`: [{ id, name, titles, texts, words, by, description, category, first }]. Gives search(text) -> ids, the best first. */
export function createSearch(skills) {
  /** word -> { word, stem, at: Map(skill's number -> weight) } */
  const index = new Map()
  skills.forEach((skill, number) => {
    for (const [field, weight] of Object.entries(FIELDS)) {
      for (const word of [skill[field]].flat().flatMap(wordsOf)) {
        if (EMPTY.has(word)) continue
        if (!index.has(word)) index.set(word, { word, stem: stem(word), at: new Map() })
        const { at } = index.get(word)
        if ((at.get(number) ?? 0) < weight) at.set(number, weight)
      }
    }
  })
  const rare = count => Math.log(1 + skills.length / count) / Math.log(1 + skills.length)
  const group = ({ word, stem: short }) => SAME.filter(same => same.some(other => word === other || short === stem(other) || (other.length >= 4 && word.startsWith(other)))).flat()

  return text => {
    const all = [...new Set(wordsOf(text.slice(0, 200)).filter(word => !EMPTY.has(word)))].slice(0, 12).map(word => ({ word, stem: stem(word) }))
    const strong = all.filter(asked => !WEAK.has(asked.stem))
    const asked = strong.length > 0 ? strong : all
    if (asked.length === 0) return []
    const cloud = asked.some(({ word }) => CLOUDS.test(word))
    const scores = new Map()
    for (const word of asked) {
      const best = new Map()
      const others = group(word)
      const answers = like => {
        for (const there of index.values()) {
          const much = like(there)
          if (much > 0) for (const [number, weight] of there.at) if ((best.get(number) ?? 0) < much * weight) best.set(number, much * weight)
        }
      }
      // What means the same counts a little less than the word itself.
      answers(there => Math.max(likeness(word, there), others.some(other => there.word === other || there.stem === stem(other) || (other.length >= 5 && there.word.startsWith(other))) ? 0.75 : 0))
      if (best.size === 0) answers(there => guess(word, there))
      const much = 0.4 + 0.6 * rare(Math.max(1, best.size))
      for (const [number, worth] of best) {
        const score = worth * much
        const sum = scores.get(number) ?? { score: 0, words: 0 }
        scores.set(number, { score: sum.score + score, words: sum.words + (score >= 1 ? 1 : 0) })
      }
    }
    const ranked = [...scores]
      .map(([number, { score, words }]) => ({ number, score: score * (0.35 + (0.65 * words) / asked.length) * (skills[number].category === 'cloud' && !cloud ? 0.55 : 1) * (skills[number].first ? 1.15 : 1) }))
      .sort((a, b) => b.score - a.score || a.number - b.number)
    // A word that only comes up in the small print is no answer, and what lies far behind the best is none either.
    const least = Math.max(1.6, (ranked[0]?.score ?? 0) * 0.38)
    return ranked.filter(({ score }) => score >= least).map(({ number }) => skills[number].id)
  }
}
