// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who spoke, in the document of a meeting: read from its text, given their names there, and guessed from what
// was said. The document has a paragraph for each time somebody speaks, `**Speaker 1** (2:07) words`, as
// `speech/minutes.rs` writes it. Nothing else says who is who, so a name the user changes in the editor is a
// name here too.

import type { Attended } from "./types";
import { say } from "../kit/lib/words";

/** A paragraph's name, at the beginning of a line. */
const LABEL = /^\*\*((?:\\.|[^\\*\n])+)\*\*(?= \((?:\d+:)?\d?\d:\d\d\) )/gm;
const TURN = /^\*\*((?:\\.|[^\\*\n])+)\*\* \(((?:\d+:)?\d?\d:\d\d)\) (.*)$/gm;
/** What PM calls the user in a document it writes now. */
export const YOU = say("You");
// The document was written in the language PM had then, and that may be another one today. These are the words
// Rust writes (`Who`, src-tauri/src/speech/speakers.rs), and a test holds them to its translations.
export const YOU_WORDS: readonly string[] = ["You", "Du", "आप", "你"];
/** Everybody the computer plays, while PM can't tell them apart. */
export const OTHERS_WORDS: readonly string[] = ["Others", "Andere", "अन्य", "其他人"];
/** "Speaker 1", before its number. */
export const SPEAKER_WORDS: readonly string[] = ["Speaker", "Person", "वक्ता", "发言者"];
const NUMBERED = new RegExp(`^(?:${SPEAKER_WORDS.join("|")}) \\d+$`);

/** Whether that is the user, by PM's name for them. */
export const isYou = (who: string): boolean => YOU_WORDS.includes(who);
const isOthers = (who: string): boolean => OTHERS_WORDS.includes(who);
const LONGEST = 80;

const escaped = (name: string) => name.replace(/[\\`*_[\]<>&~|$]/g, "\\$&");
const plain = (label: string) => label.replace(/\\([!-/:-@[-`{-~])/g, "$1");
const forPattern = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** Whether PM made this name up. */
export const isNameless = (who: string): boolean => isOthers(who) || NUMBERED.test(who);

export const cleanName = (typed: string): string =>
  typed.replace(/\s+/g, " ").trim().slice(0, LONGEST).trim();

/** Once somebody speaks. */
export interface Turn {
  who: string;
  /** Seconds since the recording began. */
  at: number;
  words: string;
}

export function turnsOf(text: string): Turn[] {
  return [...text.matchAll(TURN)].map(([, label, clock, words]) => ({
    who: plain(label),
    at: clock.split(":").reduce((all, part) => all * 60 + Number(part), 0),
    words: words.trim(),
  }));
}

/** Everybody who spoke, in the order they first did. */
export const speakersIn = (turns: readonly Turn[]): string[] => [
  ...new Set(turns.map((turn) => turn.who)),
];

/** A letter or a figure that a name can't stand next to. In these scripts there are no spaces between words. */
const IN_WORD =
  "(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}ー])" +
  "[\\p{L}\\p{M}\\p{N}_]";
/** `who` as a word of its own. German has "Speaker 1s", Korean "Speaker 1가". */
const asWord = (who: string) =>
  `(?<!${IN_WORD})${forPattern(escaped(who))}(?!${NUMBERED.test(who) ? "\\p{N}" : IN_WORD})`;

/** Whether a name can't be told from other words of `text`: "May", or a single letter. */
function isWord(name: string, text: string): boolean {
  const small = name.toLowerCase();
  if (name.length < 2) return true;
  if (small === name) return name.toUpperCase() !== name;
  return new RegExp(asWord(small), "u").test(text);
}

/** The text with other names. All at once, so two can be swapped. The names of the paragraphs change, and
 *  those in the summary above them, but never what somebody said. "You" stays in the summary, where it is a word
 *  like any other. So do names that might be words: `left` has those that are there. */
export function renameSpeakers(
  text: string,
  names: ReadonlyMap<string, string>,
): { text: string; left: string[] } {
  const first = text.search(LABEL);
  const changed = [...names].filter(([was, now]) => now && was !== now);
  if (first < 0 || changed.length === 0) return { text, left: [] };
  const now = new Map(changed.map(([was, name]) => [escaped(was), escaped(name)]));
  // PM's own first line names nobody. In every language it has the day and both times.
  const from =
    text.slice(0, first).match(/^\s*.*\d\d-\d\d-\d{4}.*\d\d:\d\d.*\d\d:\d\d.*/)?.[0].length ?? 0;
  let above = text.slice(from, first);
  const left = changed
    .map(([was]) => was)
    .filter((was) => !isYou(was) && !isNameless(was) && isWord(was, text))
    .filter((was) => new RegExp(asWord(was), "u").test(above));
  // Those who keep their names too: "Sam Lee" isn't Sam.
  const inWords = [...new Set([...names.keys(), ...speakersIn(turnsOf(text))])]
    .filter((who) => !isYou(who) && !left.includes(who))
    .sort((a, b) => b.length - a.length)
    .map(asWord);
  if (inWords.length > 0) {
    above = above.replace(new RegExp(inWords.join("|"), "gu"), (was) => now.get(was) ?? was);
  }
  const said = text.slice(first).replace(LABEL, (whole, label: string) => {
    const name = now.get(escaped(plain(label)));
    return name === undefined ? whole : `**${name}**`;
  });
  return { text: text.slice(0, from) + above + said, left };
}

// ---- Guessing ----

/** Why somebody might be the one who speaks. */
export type Why =
  /** They said so themselves. */
  | { kind: "said"; at: number }
  /** Somebody thanked them by this name right after. */
  | { kind: "thanked"; at: number }
  /** They spoke right after somebody called this name. */
  | { kind: "called"; at: number }
  /** Everybody else on the event has a name. */
  | { kind: "left" };

export interface Guess {
  name: string;
  why: Why;
  /** On the calendar event. Otherwise it is only a word that follows "I'm", and may be no name. */
  known: boolean;
}

/** `text` for looking up a name in it: "José" and "jose" are one. Only the accents of Latin letters go: in Hindi
 *  a mark is the vowel, and राम isn't रमा. */
const folded = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u093c]/g, "")
    .replace(/\u0901/g, "\u0902")
    .replace(/[’‘ʼ]/g, "'")
    .toLowerCase();

const calls = (people: readonly Attended[], name: string) =>
  people.some((p) => [p.name, ...p.called].some((called) => folded(called) === folded(name)));

/** Where a pattern below has the name. */
const NAME = /NAME/g;
/** How people say who they are, in some of the languages PM writes down. */
const I_AM = [
  "(?:i'm|i am|my name is|my name's|this is) NAME",
  "NAME (?:here|speaking)",
  "(?:ich bin|ich bin der|ich bin die|ich heisse|ich heiße|mein name ist|hier ist|hier spricht) NAME",
  "(?:je suis|je m'appelle|moi c'est|mon nom est) NAME",
  "(?:soy|me llamo|mi nombre es) NAME",
  "(?:sono|mi chiamo|il mio nome e) NAME",
  "(?:sou o|sou a|eu sou|me chamo|meu nome e) NAME",
  "(?:ik ben|ik heet|mijn naam is) NAME",
  "(?:मैं|मेरा नाम) NAME(?: जी)? (?:हूं|है|बोल रहा|बोल रही)",
];
const THANKS =
  "(?:thanks|thank you|cheers|danke|vielen dank|merci|gracias|grazie|obrigado|obrigada|bedankt|dank je|धन्यवाद|शुक्रिया|थैंक यू|थैंक्यू)(?: (?:so much|very much|a lot|schon|sehr|dir|beaucoup|muchas|mille))?,? NAME";
/** What stands before a name when somebody is called by it. */
const HEY =
  "(?:so|and|but|then|now|well|ok|okay|yes|no|right|hey|hi|hello|good|morning|maybe" +
  "|dann|nun|gut|genau|moin|servus|हां|अच्छा|ठीक|है|तो|और|नमस्ते|हैलो|हेलो" +
  "|hallo|guten|morgen|tag|bonjour|salut|hola|ciao|ola|also|und|et|y|e|en)";
/** A comma after a name, but not one in a list of them. */
const COMMA = ",(?! (?:and|or|und|oder|et|ou|y|e|o|en|of|NAME)(?!\\p{L}))";
/** At the beginning of a sentence, at the end of all they said, or between commas. */
const CALLED = [
  `(?:^|[.?!।] )(?:${HEY},? ){0,3}NAME(?: जी)?(?:[?]|${COMMA})`,
  "(?:,| you| think| meinst du| denkst du| sagst du) NAME(?: जी)?[.?!।]*$",
  `, NAME(?: जी)?(?:[.?!।]|${COMMA})`,
];

// Chinese has no spaces, so what stands around the name has to say that it is a name, and that it ends there:
// "我是小明的同事" is said by somebody else.
const STOP = "(?=\\s*(?:[，。！？、,.!?；;]|$))";
const I_AM_ZH = `(?:我是|我叫|我的名字是|我的名字叫|这里是)\\s?NAME${STOP}`;
const THANKS_ZH = `(?:谢谢|多谢|感谢|辛苦了)[，,]?\\s?NAME${STOP}`;
const CALLED_ZH = [
  "(?:^|[，。！？,.!?]\\s?)(?:那么?|好的?|嗯|来|对)?[，,]?\\s?NAME[，,]?\\s?(?:你|您|[？?])",
  "[，,]\\s?NAME[。？！.?!]*$",
];

const whole = (pattern: string, names: string, chinese?: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}'])${pattern}(?![\\p{L}\\p{M}\\p{N}]|'s)${chinese ? `|${chinese}` : ""}`.replace(
      NAME,
      () => `(${names})`,
    ),
    "gu",
  );
/** One of `names` anywhere, as a word of its own where there are spaces. */
const asWordOf = (names: string) => `(?<!${IN_WORD}|')(${names})(?!${IN_WORD}|'s)`;
const sentence = (pattern: string, names: string) =>
  new RegExp(
    pattern.replace(NAME, () => `(${names})`),
    "gu",
  );

/** A thanks is for whoever spoke before while it is among the first words. */
const AT_FIRST = 80;
/** Somebody called by name answers, if that was among the last words. */
const AT_LAST = 200;
/** "Hello, I'm Sam" is among the first words, and the speech model may have heard "Hello, on Sam". */
const HELLO = 30;

/** A word after "I'm", for a meeting that isn't in the calendar. */
const PERHAPS =
  /(?:\bMy name(?: i|')s|\bI(?:['’]| a)m|\b[Mm]ein Name ist|\b[Ii]ch hei(?:ß|ss)e)\s+(\p{Lu}\p{Ll}+(?:[ -]\p{Lu}\p{Ll}+)?)(?!\p{L}|['’]s)/u;
/** The same where names have no capital: only in words that say nothing but a name. */
const PERHAPS_TOO = [
  /मेरा नाम ([\p{Script=Devanagari}\p{M}]+(?: [\p{Script=Devanagari}\p{M}]+)?) है/u,
  /我的名字[是叫](\p{Script=Han}{2,4})(?=[，。！,.!]|$)/u,
  /(?:大家|你们?|您|各位)好[，。！,.!]?\s?我叫(\p{Script=Han}{2,4})(?=[，。！,.!]|$)/u,
];
const nameSaid = (words: string) =>
  [PERHAPS, ...PERHAPS_TOO].map((pattern) => words.match(pattern)?.[1]).find(Boolean);

/** What was said that tells who `people` are: for each of them, by speaker, how sure and why. */
function heard(turns: readonly Turn[], people: readonly Attended[]) {
  const whose = new Map<string, number[]>();
  people.forEach((person, i) => {
    for (const called of new Set([...person.called, person.name].map(folded))) {
      if (called.length > 1) whose.set(called, [...(whose.get(called) ?? []), i]);
    }
  });
  const found = people.map(() => new Map<string, { sure: number; best: number; why: Why }>());
  if (whose.size === 0) return found;
  const names = [...whose.keys()]
    .sort((a, b) => b.length - a.length)
    .map(forPattern)
    .join("|");
  const [iAm, thanks] = [
    whole(`(?:${I_AM.join("|")})`, names, I_AM_ZH),
    whole(THANKS, names, THANKS_ZH),
  ];
  const called = sentence([...CALLED, ...CALLED_ZH].join("|"), names);
  const any = new RegExp(asWordOf(names), "gu");

  const add = (match: RegExpMatchArray, who: string | undefined, sure: number, why: Why) => {
    const people = whose.get(match.slice(1).find((name) => name !== undefined) ?? "") ?? [];
    // Two who are called the same say nothing about either.
    if (who === undefined || people.length !== 1) return;
    const by = found[people[0]];
    const one = by.get(who) ?? { sure: 0, best: 0, why };
    by.set(who, {
      sure: one.sure + sure,
      best: Math.max(one.best, sure),
      why: sure > one.best ? why : one.why,
    });
  };
  turns.forEach(({ who, at, words }, i) => {
    const text = folded(words);
    let before = i - 1;
    while (before >= 0 && turns[before].who === who) before -= 1;
    let after = i + 1;
    while (after < turns.length && turns[after].who === who) after += 1;
    const saysWho = [...text.matchAll(iAm)];
    for (const match of saysWho) {
      // "This is Sam" may be about somebody else.
      add(match, who, /^(?:this|hier) /.test(match[0]) ? 3 : 6, { kind: "said", at });
    }
    for (const match of text.matchAll(thanks)) {
      if (match.index < AT_FIRST) add(match, turns[before]?.who, 2, { kind: "thanked", at });
    }
    const blank = (done: string) => " ".repeat(done.length);
    const rest = text.replace(iAm, blank).replace(thanks, blank);
    const others = new Set<string>();
    for (const match of rest.matchAll(called)) {
      others.add(match.slice(1).find((name) => name !== undefined) ?? "");
      if (match.index < text.length - AT_LAST) continue;
      add(match, turns[after]?.who, 2, { kind: "called", at: turns[after]?.at ?? at });
    }
    // Nobody talks about themselves by name.
    if (saysWho.length === 0) {
      const seen = new Set<string>();
      for (const match of text.matchAll(any)) {
        if (seen.has(match[1]) || (match.index < HELLO && !others.has(match[1]))) continue;
        add(match, who, -1, { kind: "called", at });
        seen.add(match[1]);
      }
    }
  });
  return found;
}

/** Names for those who have none yet. `people` are those on the calendar event, the user among them; empty
 *  when PM knows of none. A guess is only ever offered: the user says who it was. */
export function guessNames(
  turns: readonly Turn[],
  people: readonly Attended[],
): Map<string, Guess> {
  const speakers = speakersIn(turns);
  const inCall = speakers.some(isYou);
  const nameless = speakers.filter(isNameless);
  // Whoever has their name already is nobody else. In a call the user is "You".
  const free = people.filter((p) => !(p.you && inCall) && !speakers.some((who) => calls([p], who)));
  const found = heard(turns, free);
  const guesses = new Map<string, Guess>();
  const taken = new Set<number>();

  const all = free.flatMap((_, person) =>
    nameless
      .filter((who) => !isOthers(who))
      .map((who) => ({ person, who, ...found[person].get(who) })),
  );
  const sure = (one: { sure?: number }) => one.sure ?? 0;
  for (const one of [...all].sort((a, b) => sure(b) - sure(a))) {
    if (sure(one) < 2 || !one.why || taken.has(one.person) || guesses.has(one.who)) continue;
    // As likely somebody else: better none than a wrong one.
    const rival = all.some(
      (other) =>
        other !== one &&
        sure(other) >= sure(one) &&
        ((other.person === one.person && !guesses.has(other.who)) ||
          (other.who === one.who && !taken.has(other.person))),
    );
    if (rival) continue;
    taken.add(one.person);
    guesses.set(one.who, { name: free[one.person].name, why: one.why, known: true });
  }

  const [unnamed, unheard] = [
    nameless.filter((who) => !guesses.has(who)),
    free.filter((_, i) => !taken.has(i)),
  ];
  // In one room the user is there as well, and PM may not know what they are called.
  const allKnown = inCall || people.some((p) => p.you);
  if (allKnown && unnamed.length === 1 && unheard.length === 1) {
    guesses.set(unnamed[0], { name: unheard[0].name, why: { kind: "left" }, known: true });
  }
  for (const who of nameless) {
    if (guesses.has(who) || isOthers(who)) continue;
    const said = turns.find((turn) => turn.who === who && nameSaid(turn.words));
    const name = said && nameSaid(said.words);
    // One of two who are called that, both of whom the page offers.
    if (name && calls(people, name)) continue;
    if (said && name) guesses.set(who, { name, why: { kind: "said", at: said.at }, known: false });
  }
  return guesses;
}

/** Something each speaker said, for the user to know them by: long enough to tell, and early. */
export function quoteOf(turns: readonly Turn[], who: string, most = 120): string {
  const theirs = turns.filter((turn) => turn.who === who).slice(0, 8);
  const longest = theirs.reduce((a, b) => (b.words.length > a.words.length + 20 ? b : a));
  const { words } = longest;
  if (words.length <= most) return words;
  const cut = words.slice(0, most);
  const space = cut.lastIndexOf(" ");
  return `${space > most / 2 ? cut.slice(0, space) : cut}…`;
}
