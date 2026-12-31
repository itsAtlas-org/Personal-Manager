# PM's words in other languages

PM is written in English and shown in English, German, Hindi or Simplified Chinese. The person chooses, for this
computer, and every window loads again in the new language.

The translations are being tested, so the choice is behind a switch: Settings > Developer > Test more languages.
With it on, the choice is there, under Settings > General and at the start of the setup. Off, PM is in English.

## Correcting a translation

Each file here is a list of `"English": "translation"`. Change the right-hand side, keep the left. Then run
`just words`.

- `{name}` is a place PM fills in, and `<b>…</b>` marks a part that looks or acts differently, such as a link. A
  translation keeps all of them, in whatever order the language wants.
- `"{n} file|{n} files"` has one form for one and one for many. German and Hindi have two, Chinese one.
- `"level::Day"` is a word that needs a translation of its own in one place. What stands before `::` says where
  and is never shown.

**Without a code editor.** `just words-list <folder>` writes a table per language with every text, its English
and where it stands. It opens in any spreadsheet program. The reader puts a better text in the column
`Better`, and `just words-take <language> <file.csv>` brings the corrections back and says which it
couldn't use, for example one that lost a `{name}`.

| File                               | What is in it                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `<language>/app.json`              | PM's own screens                                                                   |
| `src/kit/locales/<language>.json`  | what PM and its mods share: dates, buttons, menus                                  |
| `mods/<id>/src/locales/…`          | one mod's screens. It is part of the mod, so a change needs a new version of it    |
| `<language>/mods.json`             | what the mods' `manifest.json` say: names, descriptions, help                      |
| `<language>/errors.json`           | what the Rust side answers the page with: refusals, reports, a model's description |
| `<language>/system.json`           | what the Rust side says without a page: notifications, file windows, tray, mails   |

`{0}` in `errors.json` is a value in a sentence that Rust put together. Some keys there are only pieces of a
sentence, and start small.

## A new text

In the page or a mod, by what is in it (`src/kit/lib/words.ts` explains each):

```tsx
say("Copied {name}", { name })
sayCount(n, "{n} file", "{n} files")
sayWith("Read <b>this</b> first", { b: (c) => <strong>{c}</strong> })
sayAs("level", "Day") // when one English word needs two translations
sayCommas(["Anna", "2 files"]) // a row of values: ", " or "、"
sayQuoted(title) // “…” or „…“
```

- The text is a whole sentence. Never build one of pieces: other languages order them differently.
- `say` takes the text itself, never a variable, so that `just words` can find it.
- Look a text up by what it _means_ in the code, never by what it says: `label === "Done"` is false in German.
- What PM keeps (in the database, a file, a setting) isn't in a language, or is the English word: translate it
  where it is shown (`src/lib/projectName.ts`). Where a text PM wrote is read again, like the speakers of a
  meeting's document, know the words of every language: the document may be older than the choice.
- An English word can have two meanings: "Archive" is a place and something to do, "From" stands before a day,
  a place or a sender. Before you use a short text again, look at its translations, and give it a `sayAs` of
  its own if they don't fit.
- Dates, numbers, money: `src/kit/lib/format.ts`, as before.

In Rust a sentence that goes to the page stays English, and the page translates it (`src/lib/said.ts`): so a
log and a test have one text for one thing. A sentence the page never sees goes through `app_language::say`.

Then:

1. `just words` says what is missing. `just words-mark <file>` puts `say(…)` round texts that have none.
2. `just words-tidy` writes the files anew, with an empty text for each new one.
3. Fill those in, in all three languages, with the words of the list below.

A name, a command or a text only a developer sees stays English: `scripts/words/stays.json` lists them by file.
`scripts/words/rust.json` does the same for Rust, and has a list of small pieces (`also`) that are shown and
can't be recognised as sentences. A text without a translation is shown in English.

What stays English on purpose: What's new, licence texts, the developer's pages, logs, and what goes into a
report to PM's makers.

## Tone and words

Address the person as "du" in German, "आप" in Hindi and "你" in Chinese. Short, plain, friendly, no
exclamation marks. German quotes are „…“ and an ellipsis has a space before it ( …). Hindi ends a sentence with ।
Chinese uses full-width punctuation and “…”. No long dashes.

| English         | German              | Hindi              | Chinese  |
| --------------- | ------------------- | ------------------ | -------- |
| Settings        | Einstellungen       | सेटिंग             | 设置     |
| project         | Projekt             | प्रोजेक्ट          | 项目     |
| document        | Dokument            | दस्तावेज़          | 文档     |
| Focus           | Fokus               | फ़ोकस              | 专注     |
| Calendar, event | Kalender, Termin    | कैलेंडर, इवेंट     | 日历, 活动 |
| guest           | Gast                | मेहमान             | 受邀者   |
| People (tab)    | Personen            | लोग                | 联系人   |
| Mail, a mail    | Mail, E-Mail        | मेल                | 邮件     |
| Chat            | Chat                | चैट                | 聊天     |
| conversation    | Unterhaltung        | बातचीत             | 对话     |
| assistant       | Assistent           | असिस्टेंट          | 助手     |
| To review       | Zu prüfen           | समीक्षा के लिए     | 待审阅   |
| task            | Aufgabe             | काम                | 任务     |
| deadline        | Frist               | समय-सीमा           | 截止日期 |
| milestone       | Meilenstein         | पड़ाव              | 里程碑   |
| timeline        | Zeitleiste          | टाइमलाइन           | 时间线   |
| note            | Notiz               | नोट                | 便签     |
| Pinboard        | Pinnwand            | पिनबोर्ड           | 图钉板   |
| mod             | der Mod             | मॉड                | 模组     |
| vault           | Tresor              | वॉल्ट              | 保险库   |
| passphrase      | Passphrase          | पासफ़्रेज़         | 口令     |
| keychain        | Schlüsselbund       | कीचेन              | 钥匙串   |
| key (service)   | Schlüssel           | कुंजी              | 密钥     |
| local AI        | lokale KI           | लोकल AI            | 本地 AI  |
| connector       | Konnektor           | कनेक्टर            | 连接器   |
| sync            | synchronisieren     | सिंक               | 同步     |
| index           | indizieren          | इंडेक्स            | 索引     |
| backup          | Backup              | बैकअप              | 备份     |
| briefing        | Briefing            | ब्रीफ़िंग          | 简报     |
| meeting         | Besprechung         | मीटिंग             | 会议     |
| undo            | rückgängig          | पूर्ववत            | 撤销     |
| delete, remove  | löschen, entfernen  | मिटाएँ, हटाएँ      | 删除, 移除 |
| default         | Standard            | सामान्य            | 默认     |
