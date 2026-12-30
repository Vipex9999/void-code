// The page itself, once per language: page('en', facts) and page('de', facts). `l(en, de)` picks the words, so both
// languages stand side by side. facts: version, date and news of the release (site/build.mjs).
import { AREAS } from './features.mjs'
import { FIGURES, TELEGRAM, agent, bar, composer, esc, file, icon, say, step, telegramCard, when, wordmark, you } from './parts.mjs'

export const REPO = 'https://github.com/Vipex9999/void-code'
export const HOME = 'https://vipex9999.github.io/void-code/'

// ---- the window at the top: four threads, three of them wait for the visitor or work ----

function sidebar(l) {
  const row = (id, kind, title, states, now) => `<button type="button" class="row" data-open="${id}" aria-pressed="${id === 'invoices'}">
    <span class="row-top"><i class="mono">SP</i>Shop<span class="state">${states.map(([state, label, tone]) => `<span ${when(id, state, now)} data-tone="${tone}">${label}</span>`).join('')}</span></span>
    <span class="row-title"><span>${title}</span>${agent(kind)}</span></button>`
  const working = ['working', l('Working', 'Arbeitet'), 'work'], done = ['done', l('Done', 'Fertig'), 'done']
  return `<div class="side">
    <div class="side-top">${icon('panel-left')}<span class="brand">${wordmark('wm-app')}Code</span>${icon('arrow-left')}${icon('arrow-right')}</div>
    <div class="side-search">${icon('search')}<span>${l('Search', 'Suchen')}</span>${icon('folder')}${icon('square-pen')}</div>
    <div class="rows" role="group" aria-label="Threads">
      ${row('invoices', 'claude', l('Invoices as PDF', 'Rechnungen als PDF'), [['approval', l('Approval', 'Freigabe'), 'wait'], working, done, ['declined', l('Stopped', 'Gestoppt'), 'quiet']], 'approval')}
      ${row('mail', 'antigravity', l('Order mail in more languages', 'Bestellmail in mehr Sprachen'), [['question', l('Question', 'Frage'), 'wait'], working, done], 'question')}
      ${row('search', 'codex', l('Faster product search', 'Schnellere Produktsuche'), [working, done], 'working')}
      ${row('cart', 'claude', l('Cart keeps items after sign-in', 'Warenkorb bleibt nach dem Anmelden'), [['idle', '6 min', 'quiet']], 'idle')}
    </div>
    <div class="side-foot">${icon('settings')}${icon('git-pull-request')}${icon('circle-dot')}${icon('chart-column')}${icon('refresh-cw')}</div>
  </div>`
}

function threads(l) {
  const head = (id, title) => `<header class="top"><i class="mono">SP</i><span>Shop</span><b>/</b><strong>${title}</strong><span class="top-icons">${icon('list-checks')}${icon('panel-bottom')}${icon('panel-right')}</span></header>`
  const thread = (id, title, body) => `<section class="thread" data-thread="${id}"${id === 'invoices' ? '' : ' hidden'} aria-label="${title}">${head(id, title)}<div class="talk">${body}</div></section>`
  return thread('invoices', l('Invoices as PDF', 'Rechnungen als PDF'), `
      ${you(l('Customers want an invoice they can print. Put a PDF next to every order.', 'Kunden wollen eine Rechnung zum Ausdrucken. Leg zu jeder Bestellung ein PDF.'))}
      ${step('eye', l('Read order.ts and 5 more files', 'order.ts und 5 weitere Dateien gelesen'))}
      ${say(l('The order page has everything an invoice needs. For the PDF I need one small library.', 'Die Bestellseite hat alles, was eine Rechnung braucht. Für das PDF brauche ich eine kleine Bibliothek.'))}
      <div class="card" ${when('invoices', 'approval', 'approval')}><p>${l('Claude wants to run a command', 'Claude möchte einen Befehl ausführen')}</p><code>npm install pdf-lib</code>
        <div class="card-row"><button type="button" class="ghost" data-do="invoices:declined">${l('Decline', 'Ablehnen')}</button><button type="button" class="primary" data-do="invoices:working">${l('Allow once', 'Einmal erlauben')}</button></div></div>
      <div ${when('invoices', 'declined', 'approval')}>${say(l('All right, no new library. I can build the page with print styles instead, and customers save it as a PDF from their browser. Shall I?', 'Gut, keine neue Bibliothek. Ich kann stattdessen eine Druckansicht bauen, und Kunden speichern sie im Browser als PDF. Soll ich?'))}<button type="button" class="ghost" data-do="invoices:working">${l('Yes, do that', 'Ja, mach das')}</button></div>
      <div ${when('invoices', 'working done', 'approval')}>${step('terminal', l('Ran a command', 'Befehl ausgeführt'))}${step('square-pen', l('Edited invoice.ts and order.ts', 'invoice.ts und order.ts bearbeitet'))}</div>
      <p class="busy" ${when('invoices', 'working', 'approval')}>${l('Running the tests', 'Tests laufen')}</p>
      <div ${when('invoices', 'done', 'approval')}>${say(l(`Done. Every order has an invoice now: ${file('invoice.ts')} draws it, ${file('invoice.test.ts')} checks totals and tax. All 52 tests pass.`, `Fertig. Jede Bestellung hat jetzt eine Rechnung: ${file('invoice.ts')} zeichnet sie, ${file('invoice.test.ts')} prüft Summen und Steuer. Alle 52 Tests sind grün.`))}</div>`)
    + thread('mail', l('Order mail in more languages', 'Bestellmail in mehr Sprachen'), `
      ${you(l('Send the order mail in the language of the customer.', 'Schick die Bestellmail in der Sprache des Kunden.'))}
      ${step('search', l('Searched the project', 'Projekt durchsucht'))}
      ${say(l('Most of your customers read German, French and Dutch. Which ones should I start with?', 'Die meisten deiner Kunden lesen Deutsch, Französisch und Niederländisch. Womit soll ich anfangen?'))}
      <div class="choices" ${when('mail', 'question', 'question')}><button type="button" data-do="mail:working">${l('All three', 'Alle drei')}<small>${l('About 10 minutes', 'Etwa 10 Minuten')}</small></button><button type="button" data-do="mail:working">${l('German first', 'Erst Deutsch')}<small>${l('Then you check the tone', 'Dann prüfst du den Ton')}</small></button></div>
      <p class="busy" ${when('mail', 'working', 'question')}>${l('Translating', 'Übersetzt')}</p>
      <div ${when('mail', 'done', 'question')}>${say(l('Done. The mail follows the language of the order, and English stays the fallback. I sent you a sample of each one as a preview.', 'Fertig. Die Mail richtet sich nach der Sprache der Bestellung, Englisch bleibt der Ersatz. Von jeder liegt eine Vorschau bereit.'))}</div>`)
    + thread('search', l('Faster product search', 'Schnellere Produktsuche'), `
      ${you(l('The search takes two seconds. Find out why and make it fast.', 'Die Suche braucht zwei Sekunden. Finde heraus, warum, und mach sie schnell.'))}
      ${step('terminal', l('Measured 20 searches: 1.9 s on average', '20 Suchen gemessen: im Schnitt 1,9 s'))}
      ${say(l('Each search reads the whole table of products. An index will help, so I am adding one and measuring again.', 'Jede Suche liest die ganze Produkttabelle. Ein Index hilft, also lege ich einen an und messe noch mal.'))}
      <p class="busy" ${when('search', 'working', 'working')}>${l('Adding the index', 'Index wird angelegt')}</p>
      <div ${when('search', 'done', 'working')}>${step('terminal', l('Measured again: 0.06 s', 'Noch mal gemessen: 0,06 s'))}${say(l('The search now answers in 60 milliseconds instead of 1.9 seconds.', 'Die Suche antwortet jetzt in 60 Millisekunden statt in 1,9 Sekunden.'))}</div>`)
    + thread('cart', l('Cart keeps items after sign-in', 'Warenkorb bleibt nach dem Anmelden'), `
      ${you(l('Guests lose their cart when they sign in. Can you fix that and add a test?', 'Gäste verlieren ihren Warenkorb, wenn sie sich anmelden. Kannst du das beheben und einen Test schreiben?'))}
      ${say(l('Fixed. The guest cart is now merged into the account’s cart on sign-in.', 'Behoben. Der Warenkorb des Gasts geht beim Anmelden jetzt in den des Kontos über.'))}
      <ul><li>${file('merge.ts')} ${l('joins the two carts', 'führt beide Warenkörbe zusammen')}</li><li>${file('session.ts')} ${l('calls it once, right after the sign-in', 'ruft das einmal auf, direkt nach dem Anmelden')}</li><li>${file('merge.test.ts')} ${l('covers an empty cart, a full one and the same item in both', 'prüft einen leeren, einen vollen und denselben Artikel in beiden')}</li></ul>
      ${say(l('All 48 tests pass.', 'Alle 48 Tests sind grün.'))}`)
}

const heroWindow = l => `<div class="app app-hero" id="try">
  ${sidebar(l)}
  <div class="main">${threads(l)}
    <form class="dock" data-ask>${composer({ l, kind: 'claude', model: 'Opus 5.6', input: `<label class="sr" for="ask">${l('Message', 'Nachricht')}</label><input id="ask" autocomplete="off" placeholder="${l('Ask anything. @ files, $ skills, / commands', 'Frag irgendwas. @ Dateien, $ Skills, / Befehle')}" />`, extra: `<div class="tokens"><span class="figure">${FIGURES['clawd-type']}</span>${bar({ l, items: [[41, '41%', l('Context', 'Kontext')], [80, '48 min', 'Cache'], [38, '38%', '5 h'], [22, '22%', l('Week', 'Woche')]] })}</div>` })}
      <p class="told" role="status" data-told data-text="${esc(l('Nice try. This window is a rebuild for the page, so no agent is listening. In the app, your message would be on its way now.', 'Netter Versuch. Dieses Fenster ist für die Seite nachgebaut, hier hört kein Agent zu. In der App wäre deine Nachricht jetzt unterwegs.'))}"></p></form>
  </div>
</div>`

// ---- one window, five moments of a task ----

export const chapters = l => [
  { id: 'start', title: l('Put three agents on it', 'Setz drei Agenten darauf an'),
    text: [l('Not sure which model is best at this? Pick several and send once. Each gets a thread and a Git worktree of its own, so nobody writes into anybody’s files. You keep the version you like.', 'Nicht sicher, welches Modell das am besten kann? Wähl mehrere und schick einmal ab. Jedes bekommt einen eigenen Thread und einen eigenen Git-Worktree, keines schreibt dem anderen in die Dateien. Du behältst die Fassung, die dir gefällt.'),
      l('Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Kiro, Pi and Muse Code all work, and so does any agent that speaks ACP.', 'Es laufen Claude Code, Codex, Antigravity, Cursor, OpenCode, Grok Build, Kiro, Pi und Muse Code, dazu jeder Agent, der ACP spricht.')] },
  { id: 'plan', title: l('Agree on the plan', 'Einigt euch auf den Plan'),
    text: [l('In plan mode the agent reads first and tells you what it is going to do. Change what you don’t like, then let it build.', 'Im Planmodus liest der Agent zuerst und sagt dir, was er vorhat. Ändere, was dir nicht passt, dann lass ihn bauen.'),
      l('How far it goes on its own is your call, from asking before every command to full access.', 'Wie weit er allein geht, bestimmst du, von der Frage vor jedem Befehl bis zum Vollzugriff.')] },
  { id: 'diff', title: l('Say it on the line', 'Sag es direkt an der Zeile'),
    text: [l('Every turn has its own diff. Mark the lines that bother you and write why. Your comments collect in the message box, across as many files as you like, and go off together.', 'Jeder Durchgang hat seinen eigenen Diff. Markiere die Zeilen, die dich stören, und schreib dazu, warum. Deine Kommentare sammeln sich im Eingabefeld, über beliebig viele Dateien, und gehen zusammen ab.')] },
  { id: 'run', title: l('Look at it running', 'Sieh es laufen'),
    text: [l('Browser, terminal and files sit beside the chat. Click the button that looks wrong and it lands in your message, with everything the agent needs to find it.', 'Browser, Terminal und Dateien liegen neben dem Chat. Klick den Knopf an, der falsch aussieht, und er landet in deiner Nachricht, mit allem, was der Agent braucht, um ihn zu finden.'),
      l('Agents use the same browser to check their own work. Android devices and emulators run in here too.', 'Agenten prüfen im selben Browser ihre eigene Arbeit. Auch Android-Geräte und Emulatoren laufen hier drin.')] },
  { id: 'ship', title: l('Let it see the pull request through', 'Lass ihn den Pull Request zu Ende bringen'),
    text: [l('The agent opens the pull request and keeps an eye on it. If a check fails or someone comments, it wakes up and takes care of it. You read, approve and merge without leaving the app.', 'Der Agent öffnet den Pull Request und behält ihn im Auge. Scheitert ein Check oder kommentiert jemand, wacht er auf und kümmert sich. Du liest, gibst frei und mergst, ohne die App zu verlassen.'),
      l('Works with GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo and Gitea.', 'Geht mit GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo und Gitea.')] },
]

function chapterWindow(l) {
  const scene = (states, html, tag = 'div', cls = '') => `<${tag} class="${cls}" ${when('scene', states, 'start')}>${html}</${tag}>`
  const model = (kind, name, on) => `<li${on ? ' class="on"' : ''}>${agent(kind)}<span>${name}</span>${on ? icon('check') : ''}</li>`
  const code = (n, sign, text, cls = '') => `<div class="line ${cls}"><i>${n}</i><i>${sign}</i><span>${text}</span></div>`
  const check = (name, states, tone, label) => `<li ${when('checks', states, 'red')} data-tone="${tone}">${tone === 'bad' ? icon('x') : tone === 'good' ? icon('check') : '<i class="spin"></i>'}<span>${name}</span><small>${label}</small></li>`
  return `<div class="app app-scenes" aria-hidden="true">
  <header class="top"><i class="mono">SP</i><span>Shop</span><b>/</b><strong><span ${when('scene', 'start', 'start')}>${l('New thread', 'Neuer Thread')}</span><span ${when('scene', 'plan diff run ship', 'start')}>${l('Search that forgives typos', 'Suche, die Tippfehler verzeiht')}</span></strong><span class="top-icons">${icon('list-checks')}${icon('panel-bottom')}${icon('panel-right')}</span></header>
  ${scene('start', `<h3>${l('What should we build in <b>Shop</b>?', 'Was sollen wir in <b>Shop</b> bauen?')}</h3>
    ${composer({ l, kind: 'claude', model: 'Opus 5.6, GPT-5.5, Gemini 3 Pro', text: l('The search should find “jaket” too. Make it forgive typos, and keep it fast.', 'Die Suche soll auch „Jake“ finden. Sie soll Tippfehler verzeihen und schnell bleiben.') })}
    <div class="under"><span>${icon('git-branch')}${l('New worktree', 'Neuer Worktree')}</span><span>${icon('lock-open')}${l('Full access', 'Vollzugriff')}</span></div>
    <ul class="menu">${model('claude', 'Opus 5.6', 1)}${model('claude', 'Sonnet 5.6')}${model('codex', 'GPT-5.5', 1)}${model('antigravity', 'Gemini 3 Pro', 1)}${model('cursor', 'Composer')}</ul>`, 'div', 'scene-start')}
  ${scene('plan', `<div class="talk">${you(l('The search should find “jaket” too. Make it forgive typos, and keep it fast.', 'Die Suche soll auch „Jake“ finden. Sie soll Tippfehler verzeihen und schnell bleiben.'))}
      ${step('eye', l('Read 9 files', '9 Dateien gelesen'))}
      <div class="plan"><p>${l('Proposed plan', 'Vorgeschlagener Plan')}</p><h4>${l('A search that forgives typos', 'Eine Suche, die Tippfehler verzeiht')}</h4><ol><li>${l('Compare words by groups of three letters, right in the database', 'Wörter in Gruppen von drei Buchstaben vergleichen, direkt in der Datenbank')}</li><li>${l('Exact hits stay on top, near ones follow', 'Genaue Treffer bleiben oben, ähnliche folgen')}</li><li>${l('Say “Did you mean jacket?” when nothing fits', '„Meintest du Jacke?“ anzeigen, wenn nichts passt')}</li><li>${l('Test 30 typos from your search log', '30 Tippfehler aus deinem Suchprotokoll testen')}</li></ol></div></div>
    ${composer({ l, kind: 'claude', model: 'Opus 5.6', text: l('Good. But no third step, just show the near ones.', 'Gut. Aber ohne Schritt drei, zeig einfach die ähnlichen.') })}`, 'div', 'scene-talk')}
  ${scene('diff', `<div class="panel-tabs"><span class="on">${icon('file-diff')}Diff</span><span>${icon('globe')}Browser</span><span>${icon('terminal')}Terminal</span></div>
    <div class="diff"><p>${file('search.ts')}<span class="plus">+18</span> <span class="minus">-6</span></p>
      ${code(41, ' ', '<em>export async function</em> search(text) {')}
      ${code(42, '-', '  <em>return</em> db.query(LIKE, [`%${text}%`])', 'del')}
      ${code(42, '+', '  <em>const</em> exact = <em>await</em> db.query(LIKE, [`%${text}%`])', 'add')}
      ${code(43, '+', '  <em>const</em> near = <em>await</em> db.query(SIMILAR, [text])', 'add mark')}
      <div class="note"><p>${l('Only ask for near ones when there are fewer than 10 exact hits. Saves a query.', 'Frag die ähnlichen nur ab, wenn es weniger als 10 genaue Treffer gibt. Spart eine Abfrage.')}</p><span>${l('Comment', 'Kommentieren')}</span></div>
      ${code(44, '+', '  <em>return</em> [...exact, ...without(near, exact)]', 'add')}
      ${code(45, ' ', '}')}</div>
    ${composer({ l, kind: 'claude', model: 'Opus 5.6', text: `<span class="chip">search.ts 43</span> <span class="chip">results.tsx 12</span> ${l('Two small things, then we are good.', 'Zwei Kleinigkeiten, dann passt es.')}` })}`, 'div', 'scene-diff')}
  ${scene('run', `<div class="panel-tabs"><span>${icon('file-diff')}Diff</span><span class="on">${icon('globe')}Browser</span><span>${icon('terminal')}Terminal</span></div>
    <div class="web"><div class="address">${icon('arrow-left')}${icon('rotate-cw')}<span>localhost:5173/search?q=${l('jaket', 'jake')}</span>${icon('mouse-pointer-2')}</div>
      <div class="shop"><div class="shop-top"><b>Nordlicht</b><span>${l('jaket', 'jake')}</span></div><div class="goods">
        <div><i class="g1"></i><b>${l('Rain jacket', 'Regenjacke')}</b><small>89 €</small></div><div class="picked"><i class="g2"></i><b>${l('Down jacket', 'Daunenjacke')}</b><small>149 €</small><span>div.card</span></div><div><i class="g3"></i><b>${l('Denim jacket', 'Jeansjacke')}</b><small>69 €</small></div></div></div></div>
    <pre class="term"><b>$</b> npm test
${l('30 typos, 30 found', '30 Tippfehler, 30 gefunden')}
<i>${l('✓ 81 tests passed (3.2 s)', '✓ 81 Tests bestanden (3,2 s)')}</i></pre>
    ${composer({ l, kind: 'claude', model: 'Opus 5.6', text: `<span class="chip">div.card</span> ${l('The price jumps to a second line on small phones.', 'Der Preis rutscht auf kleinen Handys in eine zweite Zeile.')}` })}`, 'div', 'scene-run')}
  ${scene('ship', `<div class="pr"><p class="pr-head"><span class="pr-open">${icon('git-pull-request')}${l('Open', 'Offen')}</span><span>#214</span><span class="pr-eye">${icon('eye')}${l('Watching', 'Wird beobachtet')}</span></p>
      <h4>${l('Search forgives typos', 'Suche verzeiht Tippfehler')}</h4>
      <ul class="checks">${check('build', 'red fixing green', 'good', '1:12')}${check('test', 'red fixing green', 'good', '0:48')}
        ${check('phone layout', 'red', 'bad', l('failed', 'fehlgeschlagen'))}${check('phone layout', 'fixing', 'run', l('running', 'läuft'))}${check('phone layout', 'green', 'good', '0:31')}</ul>
      <div class="wake"><div ${when('checks', 'red', 'red')}>${step('eye', l('A check failed, so the agent is back', 'Ein Check ist rot, der Agent ist wieder da'))}</div>
        <div ${when('checks', 'fixing green', 'red')}>${say(l('The price needed 4 pixels more on a small phone. Fixed and pushed.', 'Dem Preis fehlten auf einem kleinen Handy 4 Pixel. Behoben und hochgeladen.'))}</div></div>
      <div class="pr-foot"><span ${when('checks', 'red fixing', 'red')} class="merge off">${l('Squash and merge', 'Squash und Merge')}</span><span ${when('checks', 'green', 'red')} class="merge">${l('Squash and merge', 'Squash und Merge')}</span></div></div>`, 'div', 'scene-ship')}
</div>`
}

// ---- Computer Use: an old program without any interface, and the approval card of the app ----

const stock = l => `<div class="desk">
  <div class="paper"><h3>${l('Delivery note', 'Lieferschein')}</h3><p>${l('Lampe & Co., 30 December', 'Lampe & Co., 30. Dezember')}</p><table><thead><tr><th>${l('Article', 'Artikel')}</th><th>${l('Qty', 'Menge')}</th><th>${l('Shelf', 'Regal')}</th></tr></thead><tbody><tr><td>${l('Desk lamp', 'Tischlampe')}</td><td>12</td><td>B4</td></tr><tr><td>${l('Wall lamp', 'Wandlampe')}</td><td>30</td><td>C1</td></tr></tbody></table></div>
  <div class="old" data-stock><div class="old-title"><span>${l('Stock 4.2', 'Lager 4.2')}</span><i>${icon('minus')}</i><i>${icon('square')}</i><i>${icon('x')}</i></div><div class="old-menu"><span>${l('File', 'Datei')}</span><span>${l('Edit', 'Bearbeiten')}</span><span>${l('Lists', 'Listen')}</span><span>?</span></div>
    <div class="old-body"><div class="old-form"><label>${l('Article', 'Artikel')}<input data-field="article" tabindex="-1" readonly /></label><label>${l('Quantity', 'Menge')}<input data-field="quantity" tabindex="-1" readonly /></label><label>${l('Shelf', 'Regal')}<input data-field="shelf" tabindex="-1" readonly /></label><span class="old-button" data-field="save">${l('Save', 'Speichern')}</span></div>
      <table><thead><tr><th>${l('Article', 'Artikel')}</th><th>${l('Qty', 'Menge')}</th><th>${l('Shelf', 'Regal')}</th></tr></thead><tbody data-rows><tr><td>${l('Floor lamp', 'Stehlampe')}</td><td>8</td><td>A2</td></tr><tr><td>${l('Bulb E27', 'Birne E27')}</td><td>240</td><td>D3</td></tr></tbody></table></div>
    <div class="old-status" data-count data-words="${l('{n} entries', '{n} Einträge')}">${l('2 entries', '2 Einträge')}</div></div></div>`

const jobs = l => JSON.stringify({ rows: [[l('Desk lamp', 'Tischlampe'), '12', 'B4'], [l('Wall lamp', 'Wandlampe'), '30', 'C1']], names: { article: l('Article', 'Artikel'), quantity: l('Quantity', 'Menge'), shelf: l('Shelf', 'Regal'), save: l('Save', 'Speichern') }, typing: l('Typing', 'Tippt'), click: l('Click', 'Klick') })

const computerUse = l => `<section class="cu" id="computer-use" data-jobs="${esc(jobs(l))}">
  <div class="cu-text"><h2>${l('No command for it? Then it takes the mouse.', 'Kein Befehl dafür? Dann nimmt er die Maus.')}</h2>
    <p>${l('Plenty of programs have nothing but buttons. With Computer Use, agents see your screen and work in the desktop apps you allow, with a real mouse and a real keyboard.', 'Viele Programme haben nichts als Knöpfe. Mit Computer Use sehen Agenten deinen Bildschirm und arbeiten in den Programmen, die du erlaubst, mit echter Maus und echter Tastatur.')}</p>
    <p>${l('You approve app by app, and only for that thread. Everything else is hidden while it works, a gold frame shows that it is at it, and Esc stops it at once.', 'Du gibst jedes Programm einzeln frei, und nur für diesen Thread. Alles andere ist solange ausgeblendet, ein goldener Rahmen zeigt, dass er dran ist, und Esc stoppt ihn sofort.')}</p>
    <div class="card access" ${when('cu', 'ask', 'ask')}><h3>${l('Void Code wants to use Stock 4.2 on this page', 'Void Code möchte Lager 4.2 auf dieser Seite verwenden')}</h3><p>${l('Enter the delivery note, two articles.', 'Den Lieferschein eintragen, zwei Artikel.')}</p><div class="card-row"><button type="button" class="ghost" data-cu="no">${l('Decline', 'Ablehnen')}</button><button type="button" class="primary" data-cu="yes">${l('Allow for this thread', 'Für diesen Thread erlauben')}</button></div></div>
    <div class="card access" role="status"><p ${when('cu', 'work', 'ask')}>${l('It is typing. Press Esc, or the button at the top, to stop it.', 'Er tippt. Mit Esc oder dem Knopf oben hältst du ihn an.')}</p><p ${when('cu', 'done', 'ask')}>${l('Both articles are in, and nobody typed a thing.', 'Beide Artikel sind drin, und niemand hat getippt.')}</p><p ${when('cu', 'stopped', 'ask')}>${l('Stopped. What was not saved is not in the list.', 'Angehalten. Was nicht gespeichert war, steht nicht in der Liste.')}</p><p ${when('cu', 'no', 'ask')}>${l('Then it stays out of it. The agent is told no and asks you what to do instead.', 'Dann lässt er die Finger davon. Der Agent erfährt das Nein und fragt dich, wie es weitergehen soll.')}</p><button type="button" class="ghost" data-cu="again" ${when('cu', 'done stopped no', 'ask')}>${l('Once more', 'Noch mal')}</button></div>
    <p class="fine">${l('In the app this works on Windows, with Claude, Codex, Antigravity and the Gemini CLI.', 'In der App geht das unter Windows, mit Claude, Codex, Antigravity und der Gemini CLI.')}</p></div>
  ${stock(l)}
</section>`

// ---- the token bar ----

function tokens(l) {
  const at = (hour, minute) => l(`${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`, `${hour}:${String(minute).padStart(2, '0')}`)
  const week = l('Week', 'Woche'), context = l('Context', 'Kontext')
  const states = [
    { id: 'type', name: l('All is well', 'Alles gut'), items: [[41, '41%', context], [80, '48 min', 'Cache'], [38, '38%', '5 h'], [22, '22%', week]] },
    { id: 'think', name: l('Context gets full', 'Kontext wird voll'), items: [[86, '86%', context, 'caution'], [80, '48 min', 'Cache'], [44, '44%', '5 h'], [23, '23%', week]], tone: 'caution', warn: l('Context: 86% used. The fuller it is, the more gets lost.', 'Kontext: 86 % verbraucht. Je voller er ist, desto mehr geht verloren.'), action: l('Clean up', 'Aufräumen') },
    { id: 'cold', name: l('Cache goes cold', 'Cache wird kalt'), items: [[62, '62%', context], [6, '3:40', 'Cache', 'cold'], [51, '51%', '5 h'], [24, '24%', week]], tone: 'cold', warn: l('Cache drops in 3:40. Then the next message re-reads 124k tokens at full price.', 'Cache läuft in 3:40 ab. Danach liest die nächste Nachricht 124k Tokens zum vollen Preis neu.') },
    { id: 'error', name: l('Limit nearly gone', 'Limit fast weg'), items: [[58, '58%', context], [70, '41 min', 'Cache'], [94, '94%', '5 h', 'bad'], [31, '31%', week]], tone: 'bad', warn: l(`5-hour limit: 94% used. Renews ${at(16, 20)}.`, `5-Stunden-Limit: 94 % verbraucht. Erneuert sich ${at(16, 20)}.`) },
  ]
  const kinds = [['clawd', 'Claude', 'claude', 'Opus 5.6'], ['prompti', 'Codex', 'codex', 'GPT-5.5'], ['funkel', 'Gemini', 'antigravity', 'Gemini 3 Pro'], ['voidf', l('Any other', 'Alle anderen'), 'cursor', 'Composer']]
  const pick = (name, label, list, first) => `<fieldset><legend>${label}</legend>${list.map(([value, words]) => `<label><input type="radio" name="${name}" value="${value}"${value === first ? ' checked' : ''} /><span>${words}</span></label>`).join('')}</fieldset>`
  return `<section class="limits" id="limits">
  <div class="limits-text"><h2>${l('It tells you before the limit does', 'Es warnt dich, bevor das Limit es tut')}</h2>
    <p>${l('The bar on the message box shows how full the context is, how long the cache stays warm and what is left of your plan. When something gets tight, the figure speaks up and says what helps.', 'Die Leiste am Eingabefeld zeigt, wie voll der Kontext ist, wie lange der Cache warm bleibt und was von deinem Abo übrig ist. Wird etwas knapp, meldet sich die Figur und sagt, was hilft.')}</p></div>
  <div class="limits-pick">${pick('situation', l('What happens', 'Was passiert'), states.map(s => [s.id, s.name]), 'think')}${pick('figure', l('Who is working', 'Wer arbeitet'), kinds, 'clawd')}</div>
  <div class="limits-show"><div class="stage-bar">
    ${states.map((s, i) => s.warn ? `<div class="bubble" data-tone="${s.tone}" ${when('situation', s.id, 'think')}><span>${s.warn}</span>${s.action ? `<b>${s.action}</b>` : ''}</div>` : '').join('')}
    <div class="figures">${kinds.map(([kind]) => states.map(s => `<span ${when('figure', `${kind}-${s.id}`, 'clawd-think')}>${FIGURES[`${kind}-${s.id}`]}</span>`).join('')).join('')}</div>
    ${states.map(s => `<div ${when('situation', s.id, 'think')} class="pill-place">${bar({ l, items: s.items })}</div>`).join('')}
    <div class="composer"><p class="hint">${l('Ask anything. @ files, $ skills, / commands', 'Frag irgendwas. @ Dateien, $ Skills, / Befehle')}</p><div class="composer-row">${icon('paperclip')}${kinds.map(([kind, , mark, name]) => `<span class="model" ${when('kind', kind, 'clawd')}>${agent(mark)}${name}</span>`).join('')}${icon('mic')}<span class="send">${icon('arrow-up')}</span></div></div>
  </div></div>
</section>`
}

// ---- the night ----

function night(l, lang) {
  const cards = TELEGRAM[lang]
  // 24 hours in both languages, as the bot writes them on the phone beside it.
  const time = (hour, minute) => `${hour}:${String(minute).padStart(2, '0')}${l('', ' Uhr')}`
  const hours = [
    ['close', time(22, 14), l('You close the window', 'Du schließt das Fenster'), l('Your agents don’t mind. Void Code stays next to the clock, and as long as the PC is on, they keep working.', 'Deine Agenten stört das nicht. Void Code bleibt neben der Uhr, und solange der PC an ist, arbeiten sie weiter.')],
    ['ask', time(22, 19), l('One of them needs your OK', 'Einer braucht dein OK'), l('The question comes to your phone on Telegram. Tap Allow once on the phone here and see.', 'Die Frage kommt per Telegram aufs Handy. Tipp hier am Handy auf „Einmal erlauben“ und sieh, was passiert.')],
    ['done', time(22, 31), l('Finished', 'Fertig'), l('How long it took, what it changed, what is left of your limits. Reply by text or voice and the thread goes on.', 'Wie lange es gedauert hat, was sich geändert hat, was von deinen Limits übrig ist. Antworte mit Text oder Stimme, und der Thread geht weiter.')],
    ['nightly', time(2, 0), l('The nightly task starts', 'Die nächtliche Aufgabe startet'), l('You planned it once: check the dependencies, update what is safe. The phone stays quiet, these are your quiet hours.', 'Du hast sie einmal eingeplant: Pakete prüfen, aktualisieren, was sicher ist. Das Handy bleibt still, es ist deine Ruhezeit.')],
    ['build', time(3, 10), l('A build turns red on GitHub', 'Auf GitHub wird ein Build rot'), l('A webhook wakes an agent. It finds the cause and opens a pull request for you to look at.', 'Ein Webhook weckt einen Agenten. Er findet die Ursache und öffnet einen Pull Request, den du dir ansehen kannst.')],
    ['morning', time(7, 0), l('Good morning', 'Guten Morgen'), l('One message with everything that happened, instead of ten.', 'Eine Nachricht mit allem, was war, statt zehn.')],
  ]
  const picture = `<img src="{root}material/telegram-done-${lang}.png" width="${cards.done.width}" height="${cards.done.height}" alt="${l('Card of the bot: 12 minutes, 6 files changed, context window, 5-hour limit and weekly limit', 'Karte des Bots: 12 Minuten, 6 Dateien geändert, Kontextfenster, 5-Stunden-Limit und Wochenlimit')}" loading="lazy" />`
  return `<section class="night" id="night">
  <h2>${l('Go to bed. It goes on.', 'Geh schlafen. Es geht weiter.')}</h2>
  <div class="night-grid"><ol class="hours">${hours.map(([id, clock, title, text]) => `<li data-hour="${id}"><time>${clock}</time><h3>${title}</h3><p>${text}</p></li>`).join('')}</ol>
    <div class="phone-place"><div class="phone"><div class="phone-top"><span data-clock>22:14</span></div><div class="phone-head"><img src="{root}material/icon-192.png" width="34" height="34" alt="" /><p><b>Void Code</b><small>bot</small></p></div>
      <div class="phone-chat" data-chat>
        ${telegramCard(cards.away, { attrs: 'data-from="close"' })}
        ${telegramCard(cards.approval, { attrs: 'data-from="ask" data-card="approval"' })}
        ${telegramCard(cards.approved, { attrs: 'data-from="done" data-card="approved"' })}
        ${telegramCard(cards.done, { attrs: 'data-from="done" data-card="done"', picture })}
        ${telegramCard(cards.morning, { attrs: 'data-from="morning"', buttons: false })}
      </div></div></div></div>
</section>`
}

// ---- by day: everything, the facts, the download ----

function everything(l) {
  const areas = AREAS(l)
  return `<section class="all" id="everything">
  <div class="all-head"><h2>${l('And everything else it can do', 'Und was es sonst noch alles kann')}</h2><p>${l('Say it in your own words, the settings in the app are searched the same way.', 'Sag es mit deinen Worten, so sucht man auch in den Einstellungen der App.')}</p>
    <div class="find">${icon('search')}<label class="sr" for="find">${l('Search the features', 'Funktionen durchsuchen')}</label><input id="find" type="search" autocomplete="off" placeholder="${l('phone, costs, undo, dark mode', 'Handy, Kosten, rückgängig, dunkel')}" /></div>
    <label class="only"><input type="checkbox" data-only /><span>${l('Only what Void Code adds to T3 Code', 'Nur, was Void Code gegenüber T3 Code neu macht')}</span></label></div>
  <div class="areas">${areas.map(a => `<div class="area"><h3>${a.name}</h3><dl>${a.items.map(f => `<div class="feat" data-words="${esc(`${f.t} ${f.d} ${f.k}`.toLowerCase())}"${f.own ? ' data-own' : ''}><dt>${esc(f.t)}${f.beta ? ` <span class="beta">Beta</span>` : ''}</dt><dd>${esc(f.d)}</dd></div>`).join('')}</dl></div>`).join('')}</div>
  <p class="none" role="status" data-none hidden>${l(`Nothing by that name. If you miss it, <a href="${REPO}/issues/new/choose">tell us</a>.`, `Dazu gibt es nichts. Fehlt es dir, <a href="${REPO}/issues/new/choose">sag uns Bescheid</a>.`)}</p>
</section>`
}

const facts = l => `<section class="facts" id="facts"><h2>${l('Before you install it', 'Bevor du es installierst')}</h2><div>
  ${[
    [l('What does it cost?', 'Was kostet es?'), l('Nothing, at home and at work. You use the agents you already have, with your own subscription or key. One part has narrower terms: Token Optimizer is for noncommercial use.', 'Nichts, privat wie im Beruf. Du nutzt die Agenten, die du schon hast, mit deinem eigenen Abo oder Schlüssel. Nur für einen Teil gilt mehr: Der Token Optimizer ist für nicht kommerzielle Nutzung.')],
    [l('Who sees my code?', 'Wer sieht meinen Code?'), l('Your threads stay on your PC and Void Code sends no usage data. Your agents talk to their makers, just as they do in the terminal.', 'Deine Threads bleiben auf deinem PC, und Void Code sendet keine Nutzungsdaten. Deine Agenten sprechen mit ihren Herstellern, genau wie im Terminal.')],
    [l('Is this T3 Code?', 'Ist das T3 Code?'), l('It is built on it. Threads, reviews, the browser and much more come from T3 Code, which is open source by T3 Tools, Inc. Void Code adds Computer Use, Telegram Remote, Cloud Sync, the token bar and more, and goes its own way from there. It is unofficial: not affiliated with, endorsed by or maintained by T3 Tools. Both apps can run side by side.', 'Es baut darauf auf. Threads, Durchsicht, Browser und vieles mehr stammen aus T3 Code, das T3 Tools, Inc. als Open Source veröffentlicht. Void Code ergänzt Computer Use, Telegram Remote, Cloud Sync, die Token-Leiste und mehr und geht von da an eigene Wege. Es ist inoffiziell: nicht verbunden mit T3 Tools, nicht von T3 Tools unterstützt oder betreut. Beide Apps laufen nebeneinander.')],
    [l('Why does Windows warn me?', 'Warum warnt mich Windows?'), l('The installer isn’t signed yet, so Windows shows “Windows protected your PC” once. Click More info, then Run anyway. Every version is built in public on GitHub, with checksums next to it. With Smart App Control on, Windows blocks it completely.', 'Der Installer ist noch nicht signiert, darum zeigt Windows einmal „Der Computer wurde durch Windows geschützt“. Klick auf „Weitere Informationen“, dann auf „Trotzdem ausführen“. Jede Version entsteht öffentlich auf GitHub, mit Prüfsummen daneben. Ist Smart App Control an, blockiert Windows ihn ganz.')],
    [l('Can I read the source?', 'Kann ich den Quellcode lesen?'), l(`Yes, all of it is <a href="${REPO}">on GitHub</a>. Void Code is free to use but not open source.`, `Ja, er liegt vollständig <a href="${REPO}">auf GitHub</a>. Void Code ist kostenlos nutzbar, aber nicht Open Source.`)],
    [l('Linux? Mac?', 'Linux? Mac?'), l('Linux is there as a beta, still without Computer Use. There is no Mac version yet.', 'Für Linux gibt es eine Beta, noch ohne Computer Use. Eine Mac-Version gibt es noch nicht.')],
  ].map(([q, a]) => `<details><summary>${q}${icon('chevron-down')}</summary><p>${a}</p></details>`).join('')}</div></section>`

function get(l, lang, { version, date, news, files }) {
  return `<section class="get" id="download">
  <img class="mark" src="{root}material/icon-192.png" width="96" height="96" alt="" loading="lazy" />
  <h2>${l('Your turn', 'Du bist dran')}</h2>
  <p>${l('Install it, connect an agent, type what you have in mind.', 'Installieren, einen Agenten verbinden, eintippen, was du vorhast.')}</p>
  <div class="ways"><a class="button" href="${files.windows}">${l('Download for Windows', 'Für Windows herunterladen')}</a><p>${l('Windows 10 or 11, 64-bit', 'Windows 10 oder 11, 64 Bit')}</p>
    <p>${l('Linux beta:', 'Linux-Beta:')} <a href="${files.deb}">${l('.deb for Ubuntu and Debian', '.deb für Ubuntu und Debian')}</a>${l(' or ', ' oder ')}<a href="${files.appimage}">${l('AppImage for the rest', 'AppImage für alle anderen')}</a></p></div>
  <div class="news"><h3>${l(`New in ${version}`, `Neu in ${version}`)}</h3><p><time datetime="${date}">${new Date(date).toLocaleDateString(l('en-GB', 'de-DE'), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</time></p><ul>${news.map(n => `<li><b>${esc(n.title[lang])}</b> ${esc(n.text[lang])}</li>`).join('')}</ul><a href="${REPO}/releases">${l('All versions', 'Alle Versionen')}</a></div>
</section>`
}

// ---- the whole document ----

function shell(lang, l, { title, description, path, body, script = true, cls = '' }) {
  const root = path.split('/').filter(Boolean).map(() => '../').join('')
  const other = lang === 'de' ? path.replace(/^de\//, '') : `de/${path}`
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<meta name="description" content="${esc(description)}" />
<meta name="color-scheme" content="dark light" />
<meta name="theme-color" content="#000000" />
<link rel="canonical" href="${HOME}${path}" />
<link rel="alternate" hreflang="${lang}" href="${HOME}${path}" />
<link rel="alternate" hreflang="${lang === 'de' ? 'en' : 'de'}" href="${HOME}${other}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:image" content="${HOME}material/preview.jpg" />
<meta property="og:url" content="${HOME}${path}" />
<meta property="og:type" content="website" />
<meta name="twitter:card" content="summary_large_image" />
<link rel="icon" href="{root}material/favicon-32.png" type="image/png" />
<link rel="preload" href="{root}fonts/archivo.woff2" as="font" type="font/woff2" crossorigin />
<link rel="stylesheet" href="{root}style.css?{stamp}" />
${script ? '<script defer src="{root}main.js?{stamp}"></script>' : ''}
</head>
<body class="${cls}">
<a class="skip" href="#content">${l('Skip to content', 'Zum Inhalt')}</a>
<header class="bar"><a class="logo" href="{root}${lang === 'de' ? 'de/' : ''}" aria-label="Void Code">${wordmark('wm-top')}<span>Code</span></a>
  <nav aria-label="${l('Main', 'Hauptmenü')}"><a href="{home}#everything">${l('Features', 'Funktionen')}</a><a href="${REPO}">GitHub</a><a href="{root}${other}" hreflang="${lang === 'de' ? 'en' : 'de'}" lang="${lang === 'de' ? 'en' : 'de'}">${lang === 'de' ? 'English' : 'Deutsch'}</a><a class="button small" href="{home}#download">${l('Download', 'Herunterladen')}</a></nav></header>
<main id="content">
${body}
</main>
<footer><p>${l('Void Code is an unofficial app built on T3 Code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. Names, logos and mascots of the agents belong to their makers. The drawings of Clawd come from <a href="{root}clawd/LICENSE.txt">Token Optimizer</a> by Alex Greenshpun.', 'Void Code ist eine inoffizielle App auf Basis von T3 Code. Sie ist nicht mit T3 Tools, Inc. verbunden und wird von T3 Tools weder unterstützt noch betreut. Namen, Logos und Maskottchen der Agenten gehören ihren Herstellern. Die Zeichnungen von Clawd stammen aus dem <a href="{root}clawd/LICENSE.txt">Token Optimizer</a> von Alex Greenshpun.')}</p>
  <nav aria-label="${l('More', 'Mehr')}"><a href="${REPO}/issues/new/choose">${l('Report a problem', 'Problem melden')}</a><a href="${REPO}/blob/void/LICENSE">${l('License', 'Lizenz')}</a><a href="{root}${lang === 'de' ? 'de/' : ''}privacy/">${l('Privacy', 'Datenschutz')}</a></nav></footer>
</body>
</html>
`.replaceAll('{home}', path.endsWith('privacy/') ? '../' : '').replaceAll('{root}', root || './')
}

export function page(lang, data) {
  const l = (en, de) => (lang === 'de' ? de : en)
  const list = chapters(l)
  return shell(lang, l, {
    title: l('Void Code: the desktop app for your coding agents', 'Void Code: die Desktop-App für deine Coding-Agenten'),
    description: l('Claude Code, Codex and other coding agents, side by side in one free desktop app. Review their work, let them use your apps and answer them from your phone.', 'Claude Code, Codex und andere Coding-Agenten, nebeneinander in einer kostenlosen Desktop-App. Sieh ihre Arbeit durch, lass sie deine Programme bedienen und antworte ihnen vom Handy.'),
    path: lang === 'de' ? 'de/' : '',
    body: `<section class="hero">
  <h1>${l('You have the idea.<br />Your agents write the code.', 'Du hast die Idee.<br />Deine Agenten schreiben den Code.')}</h1>
  <div class="lead"><p>${l('Void Code is the desktop app for Claude Code, Codex and all the others. They work side by side, you stay in charge.', 'Void Code ist die Desktop-App für Claude Code, Codex und all die anderen. Sie arbeiten nebeneinander, du behältst das Sagen.')}</p>
    <div class="cta"><a class="button" href="${data.files.windows}" data-get>${l('Download for Windows', 'Für Windows herunterladen')}</a><a href="#download">${l('Linux and more', 'Linux und mehr')}</a></div>
    <p class="fine">${l('Free. An unofficial app, built on T3 Code.', 'Kostenlos. Eine inoffizielle App auf Basis von T3 Code.')}</p></div>
  <div class="rise" aria-hidden="true"><div class="horizon"></div></div>
  ${heroWindow(l)}
  <p class="caption" role="status"><span ${when('left', 'two', 'two')}>${l('This is not a picture. Two threads are waiting for your answer.', 'Das ist kein Bild. Zwei Threads warten auf deine Antwort.')}</span><span ${when('left', 'one', 'two')}>${l('One more is waiting for you.', 'Einer wartet noch auf dich.')}</span><span ${when('left', 'none', 'two')}>${l('Nobody is waiting any more. The rest is their job.', 'Keiner wartet mehr. Der Rest ist ihre Arbeit.')}</span></p>
</section>
<section class="story" id="story"><h2>${l('From a thought to a merged pull request', 'Vom Gedanken bis zum gemergten Pull Request')}</h2>
  <div class="story-grid"><div class="story-window">${chapterWindow(l)}</div>
    <div class="story-text">${list.map(c => `<article data-chapter="${c.id}"><h3>${c.title}</h3>${c.text.map(t => `<p>${t}</p>`).join('')}</article>`).join('')}</div></div></section>
${computerUse(l)}
${tokens(l)}
${night(l, lang)}
<div class="day"><div class="sunrise" aria-hidden="true"></div>
${everything(l)}
${facts(l)}
<div class="dusk" aria-hidden="true"></div></div>
${get(l, lang, data)}
<div class="takeover" hidden data-takeover><div class="edge"></div><button type="button" class="stop" data-cu="stop"><i></i><span><b>Void Code</b> ${l('is controlling this page', 'steuert diese Seite')}</span><span class="by-key"><kbd>Esc</kbd> ${l('to stop', 'zum Stoppen')}</span><span class="by-touch">${l('Tap to stop', 'Tippen stoppt')}</span></button><svg class="pointer" viewBox="0 0 26 30" aria-hidden="true"><path d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13 17 L21 17 Z" fill="#e0a74e" stroke="#1a1408" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="tag"></span></div>`,
  })
}

export function privacy(lang) {
  const l = (en, de) => (lang === 'de' ? de : en)
  return shell(lang, l, {
    title: l('Privacy on this page', 'Datenschutz auf dieser Seite'), description: l('What happens with your data on the page of Void Code.', 'Was auf der Seite von Void Code mit deinen Daten passiert.'),
    path: lang === 'de' ? 'de/privacy/' : 'privacy/', script: false, cls: 'plain',
    body: `<section class="text"><h1>${l('Privacy on this page', 'Datenschutz auf dieser Seite')}</h1>
  <p>${l('This page sets no cookies, counts no visitors and loads nothing from other companies. Fonts and pictures come from the same place as the page. What you type into the window at the top or into the search stays in your browser.', 'Diese Seite setzt keine Cookies, zählt keine Besucher und lädt nichts von anderen Firmen. Schriften und Bilder kommen vom selben Ort wie die Seite. Was du oben in das Fenster oder in die Suche tippst, bleibt in deinem Browser.')}</p>
  <h2>${l('Who delivers it', 'Wer sie ausliefert')}</h2>
  <p>${l('The page is hosted by GitHub Pages, a service of GitHub, Inc. in the USA. GitHub logs and stores the IP address of every visitor for security purposes. What GitHub does with it is written in the <a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">GitHub Privacy Statement</a>.', 'Die Seite liegt bei GitHub Pages, einem Dienst der GitHub, Inc. in den USA. GitHub protokolliert und speichert zur Sicherheit die IP-Adresse jedes Besuchers. Was GitHub damit macht, steht in der <a href="https://docs.github.com/de/site-policy/privacy-policies/github-general-privacy-statement">Datenschutzerklärung von GitHub</a>.')}</p>
  <h2>${l('Downloads and links', 'Downloads und Links')}</h2>
  <p>${l('The downloads come from GitHub too. Links lead to GitHub; from there on, its rules apply.', 'Auch die Downloads kommen von GitHub. Links führen zu GitHub, ab dort gelten die Regeln von GitHub.')}</p>
  <h2>${l('Questions', 'Fragen')}</h2><p>${l(`Write to us <a href="${REPO}/issues">on GitHub</a>.`, `Schreib uns <a href="${REPO}/issues">auf GitHub</a>.`)}</p></section>`,
  })
}
