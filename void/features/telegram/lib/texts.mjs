// Every text the Telegram bot sends, in German and English, plus the command names and their menu lines.
//
// Rules for the tables below:
// - Plain text only. render.mjs escapes every template and every value for Telegram HTML, so a text never carries
//   markup and an agent's title can never inject a tag. Emojis that start a line (❓, 🔐, ✅ …) are added by
//   render.mjs too, except on buttons, whose label is the whole text.
// - Placeholders are {name}. Both languages use the same keys and the same placeholders (a test checks it).
// - Counted texts come as key_one / key_other; tn() picks the form.
// - Button labels stay at 18 characters or less: Telegram cuts longer ones on phones (plan 4.2).
// - The app's name only where it is the instruction (pairing, taking over a bot, a setting to open) or the bot's own
//   profile: the chat is called Void Code already.
// - Short, simple, friendly; the source is the plan's mockups (sections 4.3, 4.4, 6.5, 6.8, 9).

export const LANGS = Object.freeze(['de', 'en'])
export const DEFAULT_LANG = 'de'

const de = {
  // what a message is about: line 1 of a card in the tab view, where the tab already names the thread, and the line
  // of a card that has no text of its own to show
  'intent.question': 'Frage',
  'intent.questionStep': 'Frage {n} von {total}',
  'intent.approval': 'Freigabe nötig',
  'intent.plan': 'Plan bereit',
  'intent.done': 'Fertig',
  'intent.doneAsks': 'fragt nach',
  'intent.error': 'Fehler',
  'intent.limit': 'Limit erreicht',
  'intent.message': 'Nachricht',
  'intent.details': 'Ganzer Inhalt der Freigabe',
  'intent.fullAnswer': 'Ganze Antwort',
  'intent.fullPlan': 'Ganzer Plan',
  'intent.running': 'Läuft',

  // line 1 of a card is the thread's title; this says what is going on, where the content alone does not
  'sx.step': '{n} von {total}',
  'sx.asks': 'fragt nach',
  'sx.plan': 'Plan',
  'sx.failed': 'abgebrochen',
  'sx.limit': 'Limit',
  'sx.fullAnswer': 'ganze Antwort',
  'sx.fullPlan': 'ganzer Plan',
  'sx.approval': 'Freigabe',

  // the pinned line: who the next message goes to
  'pb.to': 'Hierhin gehen deine Nachrichten.',
  'pb.none': 'Gerade an niemanden – ich frage, wohin',
  'pb.pick': 'An wen willst du schreiben?',
  'pb.now': 'Du schreibst jetzt an {who}',
  'b.switch': '⇄ Wechseln',

  // what is open (overview, reminders, morning summary)
  'what.question': 'Frage',
  'what.approval': 'Freigabe',
  'what.plan': 'Plan',
  'what.secret': 'Geheimnis',

  // questions
  'q.freeHint': 'Du kannst auch einfach frei antworten.',
  'q.textOnly': 'Antworte einfach mit Text.',
  'q.minSelect': 'Wähle mindestens {n}.',
  'q.multi': 'Mehrere Antworten möglich.',
  'q.prev': 'Frage {n}: {answer}',
  'q.moreOptions_one': '+ 1 weitere Option – am PC wählen oder als Text antworten',
  'q.moreOptions_other': '+ {n} weitere Optionen – am PC wählen oder als Text antworten',

  // a card after it was closed (edited in place, so it never rings)
  'closed.answered': 'Beantwortet',
  'closed.answeredPc': 'Am PC beantwortet',
  'closed.decidedPc': 'Am PC entschieden',
  'closed.approved': 'Erlaubt',
  'closed.declined': 'Abgelehnt',
  'closed.planAccepted': 'Wird umgesetzt',
  'closed.planRevised': 'Änderungswunsch geschickt',
  'closed.expired': 'Abgelaufen',
  'closed.cancelled': 'Abgebrochen',
  'closed.superseded': 'Durch eine neuere Anfrage ersetzt',
  'closed.restPc': 'Rest wird am PC beantwortet',
  'closed.undeliverable': 'Konnte nicht zustellen',
  'via.pc': 'am PC',

  // approvals
  'a.ask.command': 'Darf ich diesen Befehl ausführen?',
  'a.ask.file-change': 'Darf ich diese Dateien ändern?',
  'a.ask.file-read': 'Darf ich diese Datei lesen?',
  'a.ask.permission': 'Ich brauche eine Berechtigung.',
  'a.ask.mcp-elicitation': 'Ein Werkzeug fragt nach.',
  'a.ask.dynamic_tool_call': 'Darf ich dieses Werkzeug nutzen?',
  'a.ask.other': 'Ich brauche deine Freigabe.',
  'a.in': 'in',
  'a.folder': 'Ordner',
  'a.reason': 'Grund',
  'a.tool': 'Werkzeug',
  'a.noAnswer': 'Ohne Antwort passiert nichts.',
  'a.secret': 'Enthält Geheimnisse – am PC entscheiden.',
  'a.hidden': 'Enthält unsichtbare Zeichen – am PC entscheiden.',
  'a.tooLong': 'Zu lang – am PC entscheiden oder 🔎 Mehr zeigen.',
  'a.pcOnly': 'Erlauben geht hier nur am PC.',
  'a.noDetails': 'Details gibt es nur am PC – dort entscheiden.',
  'a.hint': 'Freigabe nötig in #{handle} – am PC entscheiden',
  'a.hintNoHandle': 'Freigabe nötig – am PC entscheiden',
  'a.fullAccess': 'Dieser Thread hat Vollzugriff.',
  'a.buttonsOnly': 'Freigaben gehen nur per Knopf.',
  'a.moreFiles_one': '+ 1 weitere Datei',
  'a.moreFiles_other': '+ {n} weitere Dateien',

  // plans
  'p.steps_one': '1 Schritt',
  'p.steps_other': '{n} Schritte',
  'p.hint': 'Plan bereit in #{handle} – am PC ansehen',
  'p.hintNoHandle': 'Plan bereit – am PC ansehen',

  // finished runs
  'd.files_one': '1 Datei',
  'd.files_other': '{n} Dateien',
  'd.changed': '{what} geändert',
  'd.changedInFolder': '{what} im Ordner geändert',
  'd.and': 'und',
  'd.open': 'Noch offen: {task}',
  'd.openMore': 'Noch offen: {task} und {n} weitere',
  'd.range': '{from} bis {to}',
  'd.batch_one': '1 Thread fertig',
  'd.batch_other': '{n} Threads fertig',
  'd.more_one': '+ 1 weiterer',
  'd.more_other': '+ {n} weitere',
  'dur.lt1': 'unter 1 min',
  'dur.min': '{m} min',
  'dur.h': '{h} h',
  'dur.hmin': '{h} h {m} min',

  // errors and limits
  'e.provider_error': 'Fehler beim Anbieter.',
  'e.transport_error': 'Verbindung abgebrochen.',
  'e.permission_error': 'Keine Berechtigung.',
  'e.validation_error': 'Ungültige Eingabe.',
  'e.usage_limit': 'Limit erreicht.',
  'limit.context': 'Kontextfenster',
  'limit.hours': '{n}-Stunden-Limit',
  'limit.day': 'Tageslimit',
  'limit.week': 'Wochenlimit',
  'limit.month': 'Monatslimit',
  'limit.other': 'Limit {name}',
  'limit.short.context': 'Kontext',
  'limit.short.hours': '{n} Std.',
  'limit.short.day': 'Tag',
  'limit.short.week': 'Woche',
  'limit.short.month': 'Monat',
  'limit.short.other': '{name}',
  'limit.window_one': '1 Stunde',
  'limit.window_other': '{n} Stunden',
  'limit.percent': '{n} %',
  'limit.reset': 'neu {time}',
  'limit.asOf': 'Stand {time}',
  'l.freeAt': 'Wieder frei ca. {time}.',
  'l.autoResume': 'Läuft danach von selbst weiter.',
  'l.gaveUp': 'Macht nicht mehr von selbst weiter. Schreib etwas, dann geht es weiter.',
  'time.tomorrow': 'morgen {time}',

  // secrets and reminders
  's.notice': '{who} braucht ein Geheimnis. Bitte gib es am PC ein.',
  'r.open': 'Noch offen: {what} in {who}',

  // receipts (silent, as a reply to the user's message)
  'rc.pending': 'an {who} – {reason} · in {s} s',
  'rc.pendingPlain': 'an {who} · in {s} s',
  'rc.reason.only': 'einzige offene Frage',
  'rc.reason.handle': 'per Kürzel',
  'rc.reason.answer': 'Antwort auf die Frage',
  'rc.reason.oldest': 'älteste offene Frage',
  'rc.reason.olderCard': 'Antwort auf eine ältere Karte',
  'rc.reason.soft': 'Antwort auf seine Rückfrage',
  'rc.reason.picked': 'von dir gewählt',
  'rc.decision.accept': 'Erlauben für {who} · in {s} s',
  'rc.decision.decline': 'Ablehnen für {who} · in {s} s',
  'rc.decided.accept': 'Erlaubt für {who}',
  'rc.decided.decline': 'Abgelehnt für {who}',
  'rc.sent': 'an {who} ✓ zugestellt',
  'rc.queued': 'an {who} ✓ eingereiht',
  'rc.steered': 'an {who} ✓ zugestellt · der Agent liest es gleich mit',
  'rc.started': 'an {who} ✓ zugestellt · der Agent legt los',
  'rc.discarded': 'Verworfen.',
  'rc.recalled': 'Zurückgeholt.',
  'rc.undone': 'Rückgängig gemacht – nichts gesendet.',
  'rc.failed': 'Konnte nicht an {who} zustellen.',
  'rc.ignoreSent': '„Bitte ignorieren“ an {who} geschickt.',

  // picker (the text is held until the user taps)
  'k.title': 'Für welchen Thread ist das?',
  'k.backlog_one': 'Während ich offline war, kam 1 Nachricht. Für welchen Thread ist sie?',
  'k.backlog_other': 'Während ich offline war, kamen {n} Nachrichten. Für welchen Thread sind sie?',
  'k.none': 'Gerade wartet kein Thread auf dich. Wohin damit?',
  'k.nudge': 'Deine Nachricht wartet noch. Für welchen Thread ist sie?',
  'k.stop': 'Welchen Thread soll ich stoppen?',

  // the request was closed elsewhere: ask, never send on our own
  'x.answeredPc': '{who}: schon am PC beantwortet{detail}.',
  'x.expired': '{who}: Die Frage ist abgelaufen{detail}.',
  'x.cancelled': '{who}: Die Frage wurde abgebrochen{detail}.',
  'x.runEnded': '{who}: Der Lauf ist schon beendet{detail}.',
  'x.ask': 'Trotzdem als neue Nachricht an {who} senden?',

  // overview (/threads) and /status
  'o.offline': 'Offline seit {time}',
  'o.waiting_one': '1 wartet auf dich',
  'o.waiting_other': '{n} warten auf dich',
  'o.working_one': '1 arbeitet',
  'o.working_other': '{n} arbeiten',
  'o.doneToday': 'Heute fertig: {n}',
  'o.quietUntil': 'Ruhezeit bis {time}',
  'o.progress': '{done} von {total} fertig',
  'o.nothing': 'Gerade läuft nichts.',
  'o.more_one': '+ 1 weitere',
  'o.more_other': '+ {n} weitere',
  // Live card (D1): the progress of a running thread.
  'lv.step': 'Schritt {n} von {total}',
  'lv.allDone': 'Alle {total} Schritte erledigt',
  'lv.earlier_one': '1 erledigt',
  'lv.earlier_other': '{n} erledigt',
  // Image cards (C1, C2): text inside the picture.
  'img.hours': '{h} Std.',
  'img.hoursMin': '{h} Std. {m} min',
  'img.open': 'Offen: {task}',
  'img.waiting': 'Wartet auf dich',
  'img.working': 'Arbeitet',
  'img.days_one': '1 Tag',
  'img.days_other': '{n} Tage',
  'img.elapsed': 'So viel Zeit ist schon um',
  'st.t3.ready': 'Verbunden',
  'st.t3.connecting': 'Verbinde …',
  'st.t3.offline': 'Nicht erreichbar',
  'st.t3.no-access': 'Kein Zugriff, bitte am PC prüfen',
  'st.pcHere': 'du bist am PC',
  'st.pcAway': 'du bist weg',
  'st.mode.always': 'Meldet sich immer',
  'st.mode.followed': 'Meldet nur gefolgte Threads',
  'st.quiet': 'Ruhezeit {from}–{to}',
  'st.openNone': 'Nichts offen',
  'st.waiting_one': '1 wartet',
  'st.waiting_other': '{n} warten',
  'st.doneToday': '{n} heute fertig',
  'st.mutedUntil': 'Stumm bis {time}',
  'st.locked': 'Gesperrt – entsperren geht nur am PC.',

  // strangers (the owner gets one silent notice per stranger and day)
  'sg.notice': 'Jemand anderes hat deinem Bot geschrieben: {name}. Ignoriert – nur du kannst ihn nutzen.',
  'sg.noticeCount': 'Jemand anderes hat deinem Bot geschrieben: {name} ({n} Versuche). Ignoriert – nur du kannst ihn nutzen.',
  'sg.unknown': 'unbekannt',

  // welcome after pairing
  'w.title': 'Verbunden mit {pc}',
  'w.l1': 'Ab jetzt melde ich mich hier, wenn ein Agent dich braucht.',
  'w.l2': 'Oben steht der Thread, unten Agent und Kürzel.',
  'w.l3': 'Antworte direkt auf eine Nachricht – oder schreib einfach, ich ordne es zu.',
  'w.l4': 'Tippe auf ein Kürzel wie #K7, um alle Nachrichten dieses Threads zu sehen.',
  'w.l5': 'Fotos und Dateien gehen auch. Sprachnachrichten kommen vorerst als Datei an.',
  'w.cmds': '/threads · /status · /hilfe',

  // /hilfe: six lines
  'h.l1': 'Antworte direkt auf eine Nachricht – oder schreib einfach, ich ordne es zu.',
  'h.l2': '#K7 am Anfang schickt deine Nachricht an diesen Thread.',
  'h.l3': '/threads – Übersicht · /status – Stand',
  'h.l4': '/stopp – Thread stoppen (als Antwort auf seine Nachricht)',
  'h.l5': '/stumm 1h, /stumm morgen, /stumm aus – Ruhe',
  'h.l6': '/sperren – alles sperren, entsperren geht nur am PC',

  // command menu (setMyCommands) and command answers
  'cmd.threads': 'Übersicht: was wartet, was läuft',
  'cmd.status': 'Verbindung, PC und Ruhezeit',
  'cmd.stop': 'Thread stoppen',
  'cmd.mute': 'Stumm schalten (1h, morgen, aus)',
  'cmd.lock': 'Telegram Remote sperren, bis am PC entsperrt',
  'cmd.help': 'Kurze Hilfe',
  'cmd.start': 'Starten',
  'c.unknown': 'Kenne ich nicht · /hilfe',
  'c.locked': 'Gesperrt. Entsperren geht nur am PC.',
  'c.lockDone': 'Gesperrt. Ich ignoriere alle Eingaben, bis du am PC entsperrst.',
  'c.muted': 'Stumm bis {time}. Karten kommen weiter, nur leise.',
  'c.mutedThread': '{who} ist stumm bis {time}.',
  'c.unmuted': 'Wieder laut.',
  'c.muteUsage': 'So geht’s: /stumm 1h, /stumm morgen oder /stumm aus',
  'c.stopSent': 'Stopp an {who} geschickt.',
  'c.stopNothing': 'Gerade läuft nichts.',
  'c.tooMany': 'Zu viele Nachrichten auf einmal – kurz warten, dann geht es weiter.',
  'c.fullOffline': 'Die ganze Antwort ist gerade nicht erreichbar. Versuch es gleich noch einmal.',
  'c.fullUnavailable': 'Die ganze Antwort gibt es nur am PC.',
  'c.startPaired': 'Schon verbunden. /hilfe zeigt, wie es geht.',

  // media and other input the bot cannot pass on yet (never stay silent)
  'm.sticker': 'Sticker kann ich nicht weitergeben – schreib kurz, was du meinst.',
  'm.unsupported': 'Das kann ich nicht weitergeben – schreib kurz, was du meinst.',
  'm.tooBig': 'Über 20 MB kann ein Bot nicht laden – leg die Datei in den Projektordner oder schick einen Link.',
  'm.voice': 'Sprachnachricht gespeichert. Das Abtippen ist in den Einstellungen von Telegram Remote aus – der Thread bekommt sie als Datei.',
  'm.voiceNoModel': 'Abtippen geht noch nicht: In Void Code fehlt ein Modell zur Spracherkennung (Einstellungen → Allgemein, beim Diktieren unter „Transkription“). Der Thread bekommt die Sprachnachricht als Datei.',
  'm.voiceUnsupported': 'Auf diesem PC gibt es keine Spracherkennung. Der Thread bekommt die Sprachnachricht als Datei.',
  'm.voiceEmpty': 'In der Sprachnachricht war nichts zu verstehen. Der Thread bekommt sie als Datei.',
  'm.voiceFailed': 'Konnte die Sprachnachricht nicht abtippen. Der Thread bekommt sie als Datei.',
  'm.edited': 'Bearbeitung nicht übernommen – die Nachricht ist schon raus. Neu senden?',

  // ForceReply prompts (own message without buttons, after a tap)
  'fr.answer': 'Deine Antwort an {who}:',
  'fr.note': 'Deine Notiz zur Ablehnung an {who}:',
  'fr.reply': 'Deine Nachricht an {who}:',
  'fr.ph.answer': 'Antwort an #{handle} …',
  'fr.ph.note': 'Notiz an #{handle} …',
  'fr.ph.reply': 'Nachricht an #{handle} …',
  'fr.ph.plain': 'Deine Antwort …',

  // Void Code goes away and comes back
  'off.suspend': 'PC schläft. Deine Nachrichten warten.',
  'off.quit': 'Am PC beendet. Deine Nachrichten warten.',
  'off.disabled': 'Telegram Remote ist ausgeschaltet.',
  'on.back': 'Wieder da.',
  'on.caughtUp_one': 'Wieder da – 1 Nachricht nachgeholt.',
  'on.caughtUp_other': 'Wieder da – {n} Nachrichten nachgeholt.',
  'on.expired': 'Ältere Nachrichten sind bei Telegram verfallen.',
  'away.running_one': 'Du bist weg · 1 Thread läuft',
  'away.running_other': 'Du bist weg · {n} Threads laufen',

  // end of quiet hours
  'mo.title': 'Über Nacht: {parts}',
  'mo.q_one': '1 Frage offen',
  'mo.q_other': '{n} Fragen offen',
  'mo.a_one': '1 Freigabe offen',
  'mo.a_other': '{n} Freigaben offen',
  'mo.p_one': '1 Plan offen',
  'mo.p_other': '{n} Pläne offen',
  'mo.d_one': '1 fertig',
  'mo.d_other': '{n} fertig',
  'mo.nothing': 'nichts Neues',

  // taking over a bot that another program used (plan 9)
  'to.title': 'Void Code möchte diesen Bot übernehmen',
  'to.l1': 'Ab jetzt schreiben dir hier deine Void-Code-Agents.',
  'to.l2': 'Alte Befehle gibt es nicht mehr – schreib einfach.',

  // pairing answers in the chat
  'pair.ok': 'Fast fertig – bestätige die Kopplung jetzt in Void Code.',
  'pair.badCode': 'Der Code passt nicht. Prüf ihn in Void Code und schick ihn noch einmal.',
  'pair.blocked': 'Zu viele Versuche. Probier es in einer Stunde wieder.',
  'pair.expired': 'Der Link ist abgelaufen – starte die Kopplung in Void Code neu.',
  'pair.done': 'Gekoppelt.',

  // bot profile (setMyDescription ≤ 512, setMyShortDescription ≤ 120)
  'bot.description': 'Hier melden sich deine Agents aus Void Code. Antwortet nur, solange Void Code läuft. Keine Antwort? /status zeigt den letzten Stand.',
  'bot.shortActive': 'Void Code · aktiv auf {pc}',
  'bot.shortInactive': 'Void Code ist gerade nicht aktiv (seit {time})',

  // long texts
  'long.asFile': 'Zu lang für eine Nachricht – alles steht in der Datei.',

  // what goes to the agent together with the user's text (plan 5.7, 7.1, 7.3)
  'ag.hint': '[per Telegram, unterwegs – bitte kurz antworten]',
  'ag.photo': '[Foto vom Nutzer: {path}]',
  'ag.file': '[Datei vom Nutzer: {path}]',
  'ag.voice': '[Sprachnachricht: {path}, {duration} – nicht transkribiert]',
  'ag.voiceText': '[Sprachnachricht, transkribiert] „{text}“',
  'ag.voiceAudio': '(Audio: {path})',
  'ag.ignore': 'Bitte ignoriere meine letzte Nachricht.',
  'ag.planAccept': 'Setze den Plan um.',

  // buttons (≤ 18 characters)
  'b.allowOnce': '✅ Einmal erlauben',
  'b.deny': '⛔ Ablehnen',
  'b.denyNote': '💬 Ablehnen + Notiz',
  'b.more': '🔎 Mehr zeigen',
  'b.stop': '■ Stopp',
  'b.own': '✏️ Eigene Antwort',
  'b.next': 'Weiter ›',
  'b.send': 'Senden',
  'b.back': '‹ Zurück',
  'b.restPc': 'Rest am PC',
  'b.implement': '✅ Umsetzen',
  'b.revise': '✏️ Ändern …',
  'b.fullPlan': '📄 Ganzer Plan',
  'b.reply': '💬 Antworten',
  'b.fullAnswer': '📄 Ganze Antwort',
  'b.overview': 'Übersicht',
  'b.otherThread': 'Anderer Thread',
  'b.discard': 'Verwerfen',
  'b.discardIcon': '🗑 Verwerfen',
  'b.recall': '↩ Zurückholen',
  'b.ignore': '✋ Doch nicht',
  'b.undo': '↩ Rückgängig',
  'b.retry': 'Erneut',
  'b.newThread': '➕ Neuer Thread …',
  'b.moreThreads': 'Mehr …',
  'b.yesMe': '✓ Ja, das bin ich',
  'b.no': '✗ Nein',
  'b.sendAgain': 'Neu senden',
}

const en = {
  'intent.question': 'Question',
  'intent.questionStep': 'Question {n} of {total}',
  'intent.approval': 'Approval needed',
  'intent.plan': 'Plan ready',
  'intent.done': 'Done',
  'intent.doneAsks': 'has a question',
  'intent.error': 'Error',
  'intent.limit': 'Usage limit reached',
  'intent.message': 'Message',
  'intent.details': 'Full approval request',
  'intent.fullAnswer': 'Full answer',
  'intent.fullPlan': 'Full plan',
  'intent.running': 'Running',

  'sx.step': '{n} of {total}',
  'sx.asks': 'has a question',
  'sx.plan': 'Plan',
  'sx.failed': 'stopped',
  'sx.limit': 'Limit',
  'sx.fullAnswer': 'full answer',
  'sx.fullPlan': 'full plan',
  'sx.approval': 'approval',

  'pb.to': 'Your messages go here.',
  'pb.none': 'Not writing to anyone – I will ask where',
  'pb.pick': 'Who do you want to write to?',
  'pb.now': 'You are now writing to {who}',
  'b.switch': '⇄ Switch',

  'what.question': 'question',
  'what.approval': 'approval',
  'what.plan': 'plan',
  'what.secret': 'secret',

  'q.freeHint': 'You can also just reply in your own words.',
  'q.textOnly': 'Just reply with text.',
  'q.minSelect': 'Pick at least {n}.',
  'q.multi': 'You can pick several.',
  'q.prev': 'Question {n}: {answer}',
  'q.moreOptions_one': '+ 1 more option – pick it on the PC or reply with text',
  'q.moreOptions_other': '+ {n} more options – pick them on the PC or reply with text',

  'closed.answered': 'Answered',
  'closed.answeredPc': 'Answered on the PC',
  'closed.decidedPc': 'Decided on the PC',
  'closed.approved': 'Allowed',
  'closed.declined': 'Denied',
  'closed.planAccepted': 'Being implemented',
  'closed.planRevised': 'Change request sent',
  'closed.expired': 'Expired',
  'closed.cancelled': 'Cancelled',
  'closed.superseded': 'Replaced by a newer request',
  'closed.restPc': 'The rest is answered on the PC',
  'closed.undeliverable': 'Could not deliver',
  'via.pc': 'on the PC',

  'a.ask.command': 'May I run this command?',
  'a.ask.file-change': 'May I change these files?',
  'a.ask.file-read': 'May I read this file?',
  'a.ask.permission': 'I need a permission.',
  'a.ask.mcp-elicitation': 'A tool is asking.',
  'a.ask.dynamic_tool_call': 'May I use this tool?',
  'a.ask.other': 'I need your approval.',
  'a.in': 'in',
  'a.folder': 'Folder',
  'a.reason': 'Reason',
  'a.tool': 'Tool',
  'a.noAnswer': 'Nothing happens without an answer.',
  'a.secret': 'Contains secrets – decide on the PC.',
  'a.hidden': 'Contains invisible characters – decide on the PC.',
  'a.tooLong': 'Too long – decide on the PC or 🔎 Show more.',
  'a.pcOnly': 'Only the PC can allow this one.',
  'a.noDetails': 'The details are only on the PC – decide there.',
  'a.hint': 'Approval needed in #{handle} – decide on the PC',
  'a.hintNoHandle': 'Approval needed – decide on the PC',
  'a.fullAccess': 'This thread has full access.',
  'a.buttonsOnly': 'Approvals only work with the buttons.',
  'a.moreFiles_one': '+ 1 more file',
  'a.moreFiles_other': '+ {n} more files',

  'p.steps_one': '1 step',
  'p.steps_other': '{n} steps',
  'p.hint': 'Plan ready in #{handle} – look at it on the PC',
  'p.hintNoHandle': 'Plan ready – look at it on the PC',

  'd.files_one': '1 file',
  'd.files_other': '{n} files',
  'd.changed': '{what} changed',
  'd.changedInFolder': '{what} changed in the folder',
  'd.and': 'and',
  'd.open': 'Still open: {task}',
  'd.openMore': 'Still open: {task} and {n} more',
  'd.range': '{from} to {to}',
  'd.batch_one': '1 thread done',
  'd.batch_other': '{n} threads done',
  'd.more_one': '+ 1 more',
  'd.more_other': '+ {n} more',
  'dur.lt1': 'under 1 min',
  'dur.min': '{m} min',
  'dur.h': '{h} h',
  'dur.hmin': '{h} h {m} min',

  'e.provider_error': 'The provider reported an error.',
  'e.transport_error': 'Connection lost.',
  'e.permission_error': 'No permission.',
  'e.validation_error': 'Invalid input.',
  'e.usage_limit': 'Usage limit reached.',
  'limit.context': 'Context window',
  'limit.hours': '{n}-hour limit',
  'limit.day': 'Daily limit',
  'limit.week': 'Weekly limit',
  'limit.month': 'Monthly limit',
  'limit.other': '{name} limit',
  'limit.short.context': 'Context',
  'limit.short.hours': '{n} h',
  'limit.short.day': 'Day',
  'limit.short.week': 'Week',
  'limit.short.month': 'Month',
  'limit.short.other': '{name}',
  'limit.window_one': '1 hour',
  'limit.window_other': '{n} hours',
  'limit.percent': '{n}%',
  'limit.reset': 'resets {time}',
  'limit.asOf': 'as of {time}',
  'l.freeAt': 'Free again around {time}.',
  'l.autoResume': 'It continues on its own then.',
  'l.gaveUp': 'It no longer continues on its own. Write something and it goes on.',
  'time.tomorrow': 'tomorrow {time}',

  's.notice': '{who} needs a secret. Please enter it on the PC.',
  'r.open': 'Still open: {what} in {who}',

  'rc.pending': 'to {who} – {reason} · in {s} s',
  'rc.pendingPlain': 'to {who} · in {s} s',
  'rc.reason.only': 'the only open question',
  'rc.reason.handle': 'by its tag',
  'rc.reason.answer': 'answer to the question',
  'rc.reason.oldest': 'the oldest open question',
  'rc.reason.olderCard': 'answer to an older card',
  'rc.reason.soft': 'answer to its question',
  'rc.reason.picked': 'your choice',
  'rc.decision.accept': 'Allowing for {who} · in {s} s',
  'rc.decision.decline': 'Denying for {who} · in {s} s',
  'rc.decided.accept': 'Allowed for {who}',
  'rc.decided.decline': 'Denied for {who}',
  'rc.sent': 'to {who} ✓ delivered',
  'rc.queued': 'to {who} ✓ queued',
  'rc.steered': 'to {who} ✓ delivered · the agent reads it right away',
  'rc.started': 'to {who} ✓ delivered · the agent starts working',
  'rc.discarded': 'Discarded.',
  'rc.recalled': 'Taken back.',
  'rc.undone': 'Undone – nothing was sent.',
  'rc.failed': 'Could not deliver to {who}.',
  'rc.ignoreSent': '“Please ignore” sent to {who}.',

  'k.title': 'Which thread is this for?',
  'k.backlog_one': 'While I was offline, 1 message came in. Which thread is it for?',
  'k.backlog_other': 'While I was offline, {n} messages came in. Which thread are they for?',
  'k.none': 'No thread is waiting for you right now. Where should this go?',
  'k.nudge': 'Your message is still waiting. Which thread is it for?',
  'k.stop': 'Which thread should I stop?',

  'x.answeredPc': '{who}: already answered on the PC{detail}.',
  'x.expired': '{who}: The question has expired{detail}.',
  'x.cancelled': '{who}: The question was cancelled{detail}.',
  'x.runEnded': '{who}: The run has already ended{detail}.',
  'x.ask': 'Send it to {who} as a new message anyway?',

  'o.offline': 'Offline since {time}',
  'o.waiting_one': '1 waiting for you',
  'o.waiting_other': '{n} waiting for you',
  'o.working_one': '1 working',
  'o.working_other': '{n} working',
  'o.doneToday': 'Done today: {n}',
  'o.quietUntil': 'Quiet hours until {time}',
  'o.progress': '{done} of {total} done',
  'o.nothing': 'Nothing is running right now.',
  'o.more_one': '+ 1 more',
  'o.more_other': '+ {n} more',
  'lv.step': 'Step {n} of {total}',
  'lv.allDone': 'All {total} steps done',
  'lv.earlier_one': '1 done',
  'lv.earlier_other': '{n} done',
  'img.hours': '{h} h',
  'img.hoursMin': '{h} h {m} min',
  'img.open': 'Open: {task}',
  'img.waiting': 'Waiting for you',
  'img.working': 'Working',
  'img.days_one': '1 day',
  'img.days_other': '{n} days',
  'img.elapsed': 'This much time has passed',
  'st.t3.ready': 'Connected',
  'st.t3.connecting': 'Connecting …',
  'st.t3.offline': 'Not reachable',
  'st.t3.no-access': 'No access, please check on the PC',
  'st.pcHere': 'you are at the PC',
  'st.pcAway': 'you are away',
  'st.mode.always': 'Always writes',
  'st.mode.followed': 'Only writes about threads you follow',
  'st.quiet': 'Quiet hours {from}–{to}',
  'st.openNone': 'Nothing open',
  'st.waiting_one': '1 waiting',
  'st.waiting_other': '{n} waiting',
  'st.doneToday': '{n} done today',
  'st.mutedUntil': 'Muted until {time}',
  'st.locked': 'Locked – only the PC can unlock it.',

  'sg.notice': 'Someone else wrote to your bot: {name}. Ignored – only you can use it.',
  'sg.noticeCount': 'Someone else wrote to your bot: {name} ({n} attempts). Ignored – only you can use it.',
  'sg.unknown': 'unknown',

  'w.title': 'Connected to {pc}',
  'w.l1': 'From now on I’ll write here when an agent needs you.',
  'w.l2': 'The thread is at the top, the agent and the tag at the bottom.',
  'w.l3': 'Reply to a message directly – or just write, I’ll sort it out.',
  'w.l4': 'Tap a tag like #K7 to see all messages of that thread.',
  'w.l5': 'Photos and files work too. Voice messages arrive as files for now.',
  'w.cmds': '/threads · /status · /help',

  'h.l1': 'Reply to a message directly – or just write, I’ll sort it out.',
  'h.l2': '#K7 at the start sends your message to that thread.',
  'h.l3': '/threads – overview · /status – state',
  'h.l4': '/stop – stop a thread (as a reply to its message)',
  'h.l5': '/mute 1h, /mute tomorrow, /mute off – quiet',
  'h.l6': '/lock – lock everything, only the PC can unlock',

  'cmd.threads': 'Overview: what waits, what runs',
  'cmd.status': 'Connection, PC and quiet hours',
  'cmd.stop': 'Stop a thread',
  'cmd.mute': 'Mute (1h, tomorrow, off)',
  'cmd.lock': 'Lock Telegram Remote until unlocked on the PC',
  'cmd.help': 'Short help',
  'cmd.start': 'Start',
  'c.unknown': 'Don’t know that one · /help',
  'c.locked': 'Locked. Only the PC can unlock it.',
  'c.lockDone': 'Locked. I’ll ignore all input until you unlock on the PC.',
  'c.muted': 'Muted until {time}. Cards still arrive, just silently.',
  'c.mutedThread': '{who} is muted until {time}.',
  'c.unmuted': 'Sound is back on.',
  'c.muteUsage': 'Like this: /mute 1h, /mute tomorrow or /mute off',
  'c.stopSent': 'Stop sent to {who}.',
  'c.stopNothing': 'Nothing is running right now.',
  'c.tooMany': 'Too many messages at once – wait a moment, then it goes on.',
  'c.fullOffline': 'The full answer cannot be reached right now. Try again in a moment.',
  'c.fullUnavailable': 'The full answer is only available on the PC.',
  'c.startPaired': 'Already connected. /help shows how it works.',

  'm.sticker': 'I can’t pass on stickers – write briefly what you mean.',
  'm.unsupported': 'I can’t pass this on – write briefly what you mean.',
  'm.tooBig': 'A bot can’t download more than 20 MB – put the file in the project folder or send a link.',
  'm.voice': 'Voice message saved. Transcribing is off in the Telegram Remote settings – the thread gets it as a file.',
  'm.voiceNoModel': 'Can’t transcribe yet: Void Code has no speech recognition model (Settings → General → Voice → Transcription). The thread gets the voice message as a file.',
  'm.voiceUnsupported': 'This PC has no speech recognition. The thread gets the voice message as a file.',
  'm.voiceEmpty': 'Nothing to understand in that voice message. The thread gets it as a file.',
  'm.voiceFailed': 'Couldn’t transcribe the voice message. The thread gets it as a file.',
  'm.edited': 'Edit not applied – the message was already sent. Send it again?',

  'fr.answer': 'Your answer to {who}:',
  'fr.note': 'Your note for the denial to {who}:',
  'fr.reply': 'Your message to {who}:',
  'fr.ph.answer': 'Answer to #{handle} …',
  'fr.ph.note': 'Note to #{handle} …',
  'fr.ph.reply': 'Message to #{handle} …',
  'fr.ph.plain': 'Your answer …',

  'off.suspend': 'PC is asleep. Your messages will wait.',
  'off.quit': 'Closed on the PC. Your messages will wait.',
  'off.disabled': 'Telegram Remote is switched off.',
  'on.back': 'Back again.',
  'on.caughtUp_one': 'Back again – caught up on 1 message.',
  'on.caughtUp_other': 'Back again – caught up on {n} messages.',
  'on.expired': 'Older messages expired at Telegram.',
  'away.running_one': 'You are away · 1 thread is running',
  'away.running_other': 'You are away · {n} threads are running',

  'mo.title': 'Overnight: {parts}',
  'mo.q_one': '1 question open',
  'mo.q_other': '{n} questions open',
  'mo.a_one': '1 approval open',
  'mo.a_other': '{n} approvals open',
  'mo.p_one': '1 plan open',
  'mo.p_other': '{n} plans open',
  'mo.d_one': '1 done',
  'mo.d_other': '{n} done',
  'mo.nothing': 'nothing new',

  'to.title': 'Void Code would like to take over this bot',
  'to.l1': 'From now on your Void Code agents write to you here.',
  'to.l2': 'The old commands are gone – just write.',

  'pair.ok': 'Almost done – confirm the pairing in Void Code now.',
  'pair.badCode': 'That code doesn’t match. Check it in Void Code and send it again.',
  'pair.blocked': 'Too many attempts. Try again in an hour.',
  'pair.expired': 'The link has expired – start pairing again in Void Code.',
  'pair.done': 'Paired.',

  'bot.description': 'Your agents from Void Code write to you here. It only answers while Void Code is running. No answer? /status shows the last state.',
  'bot.shortActive': 'Void Code · active on {pc}',
  'bot.shortInactive': 'Void Code is not active right now (since {time})',

  'long.asFile': 'Too long for one message – it’s all in the file.',

  'ag.hint': '[via Telegram, on the go – please keep it short]',
  'ag.photo': '[Photo from the user: {path}]',
  'ag.file': '[File from the user: {path}]',
  'ag.voice': '[Voice message: {path}, {duration} – not transcribed]',
  'ag.voiceText': '[Voice message, transcribed] “{text}”',
  'ag.voiceAudio': '(audio: {path})',
  'ag.ignore': 'Please ignore my last message.',
  'ag.planAccept': 'Implement the plan.',

  'b.allowOnce': '✅ Allow once',
  'b.deny': '⛔ Deny',
  'b.denyNote': '💬 Deny + note',
  'b.more': '🔎 Show more',
  'b.stop': '■ Stop',
  'b.own': '✏️ Own answer',
  'b.next': 'Next ›',
  'b.send': 'Send',
  'b.back': '‹ Back',
  'b.restPc': 'Rest on the PC',
  'b.implement': '✅ Implement',
  'b.revise': '✏️ Revise …',
  'b.fullPlan': '📄 Full plan',
  'b.reply': '💬 Reply',
  'b.fullAnswer': '📄 Full answer',
  'b.overview': 'Overview',
  'b.otherThread': 'Other thread',
  'b.discard': 'Discard',
  'b.discardIcon': '🗑 Discard',
  'b.recall': '↩ Take back',
  'b.ignore': '✋ Never mind',
  'b.undo': '↩ Undo',
  'b.retry': 'Retry',
  'b.newThread': '➕ New thread …',
  'b.moreThreads': 'More …',
  'b.yesMe': '✓ Yes, that’s me',
  'b.no': '✗ No',
  'b.sendAgain': 'Send again',
}

/** The text tables, frozen. Exported for tests and for tools that list texts; code uses t()/tn(). */
export const TEXTS = Object.freeze({ de: Object.freeze(de), en: Object.freeze(en) })

/**
 * The bot language for a UI or Telegram language code: 'de-DE' → 'de', 'en_US' → 'en'. Anything else falls back
 * to German, the default of the plan (bot texts follow the Void Code UI, which is German or English).
 * @param {unknown} lang
 * @returns {'de'|'en'}
 */
export function resolveLang(lang) {
  const code = String(lang ?? '').trim().toLowerCase()
  if (/^en(?:$|[-_])/.test(code)) return 'en'
  return DEFAULT_LANG
}

/**
 * The raw template of a text. Throws for an unknown key: keys are fixed in code, so a miss is a bug that the tests
 * catch (every builder is rendered in both languages there), not something to paper over at runtime.
 * @param {string} lang
 * @param {string} key
 */
export function template(lang, key) {
  const table = TEXTS[resolveLang(lang)]
  const value = Object.hasOwn(table, key) ? table[key] : undefined
  if (typeof value !== 'string') throw new Error(`telegram texts: unknown key "${key}"`)
  return value
}

/**
 * Fills {name} placeholders. A value missing at runtime becomes '' rather than a crash: a notice with a gap is
 * better than no notice at all. `mapValue` lets render.mjs escape values for HTML.
 * @param {string} tpl
 * @param {Record<string, unknown>} [params]
 * @param {(value: unknown) => string} [mapValue]
 */
export function format(tpl, params = {}, mapValue = v => String(v)) {
  return tpl.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_, name) => {
    const value = params[name]
    return value === undefined || value === null ? '' : mapValue(value)
  })
}

/** The placeholder names of a template, for the tests that keep both languages in step. */
export function placeholders(tpl) {
  return [...tpl.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(m => m[1]).sort()
}

/** The key of the counted form: key_one for exactly 1, key_other otherwise (same rule in German and English). */
export function pluralKey(key, n) {
  return `${key}_${Number(n) === 1 ? 'one' : 'other'}`
}

/**
 * A text as plain string (for places without HTML: bot profile, command menu, agent prefixes, logs).
 * @param {string} lang
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 */
export function t(lang, key, params) {
  return format(template(lang, key), params)
}

/** A counted text: tn('de', 'd.batch', 3) → '3 Threads fertig'. {n} is filled in automatically. */
export function tn(lang, key, n, params = {}) {
  return t(lang, pluralKey(key, n), { n, ...params })
}

/** Quotation marks of the language: „…“ in German, “…” in English. */
export function quote(lang, text) {
  return resolveLang(lang) === 'en' ? `“${text}”` : `„${text}“`
}

// ---- commands ----------------------------------------------------------------------------------------------------

/**
 * The bot commands. Both alias sets work in either language (plan 4.4: /neu also on an English phone), so the
 * lookup below ignores the language; only the menu differs. /start is handled but not listed (Telegram adds it).
 * /neu (new thread from Telegram, plan 5.8) is not part of Phase 1, so it is unknown on purpose.
 */
export const COMMANDS = Object.freeze([
  Object.freeze({ id: 'threads', de: 'threads', en: 'threads', menu: true }),
  Object.freeze({ id: 'status', de: 'status', en: 'status', menu: true }),
  Object.freeze({ id: 'stop', de: 'stopp', en: 'stop', menu: true }),
  Object.freeze({ id: 'mute', de: 'stumm', en: 'mute', menu: true }),
  Object.freeze({ id: 'lock', de: 'sperren', en: 'lock', menu: true }),
  Object.freeze({ id: 'help', de: 'hilfe', en: 'help', menu: true }),
  Object.freeze({ id: 'start', de: 'start', en: 'start', menu: false }),
])

const COMMAND_BY_NAME = new Map(COMMANDS.flatMap(c => [[c.de, c.id], [c.en, c.id]]))

/**
 * The command id for a command word: '/Stopp@my_bot' → 'stop', 'mute' → 'mute', '/neu' → null.
 * Only the first word counts; arguments are the caller's business.
 * @param {unknown} word
 * @returns {string|null}
 */
export function commandId(word) {
  const m = /^\/?([A-Za-z0-9_]{1,32})(?:@[A-Za-z0-9_]{1,64})?$/.exec(String(word ?? '').trim().split(/\s/, 1)[0])
  return m ? COMMAND_BY_NAME.get(m[1].toLowerCase()) ?? null : null
}

/** The command name to show for an id in a language: ('stop', 'de') → 'stopp'. */
export function commandName(id, lang) {
  const cmd = COMMANDS.find(c => c.id === id)
  return cmd ? cmd[resolveLang(lang)] : null
}

/**
 * The menu for setMyCommands in one language: [{ command, description }]. Registered for de, en and without
 * language_code (then in the UI language), as plan 4.4 says.
 * @param {string} lang
 */
export function commandMenu(lang) {
  const l = resolveLang(lang)
  return COMMANDS.filter(c => c.menu).map(c => ({ command: c[l], description: t(l, `cmd.${c.id}`) }))
}
