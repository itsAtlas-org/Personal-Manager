// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a few words mean while PM waits for an answer: yes, no, "the first one", or the end of the talk. All of
// PM's languages at once, because the one a person speaks needn't be the one of PM's texts.
//
// Only what is said alone counts. "Yes" presses a button; "yes, and add a task for Friday" is a line for the
// assistant, like everything this doesn't know. So nothing is ever done for a word inside a sentence.

const list = (words: string): string[] => words.split(",").map((w) => w.trim());

const SAID = {
  yes: list(
    "yes, yeah, yep, yup, sure, ok, okay, go ahead, do it, do that, yes do, that's right, right, correct, " +
      "all right, alright, that's all right, great, perfect, confirm, sounds good, of course, ja, jap, jawohl, jo, klar, genau, gerne, mach das, mach es, " +
      "in ordnung, passt, richtig, einverstanden, natürlich, हाँ, हां, जी हाँ, जी हां, जी, ठीक है, ठीक, कर दो, " +
      "कर दीजिए, कर दीजिये, बिल्कुल, बिलकुल, सही है, 是, 是的, 好, 好的, 对, 对的, 可以, 行, 没问题, 确认, 当然",
  ),
  no: list(
    "no, nope, nah, cancel, don't, do not, don't do it, don't do that, never mind, nevermind, forget it, " +
      "leave it, not now, nein, nö, nee, ne, lieber nicht, doch nicht, abbrechen, lass es, lass das, " +
      "nicht jetzt, vergiss es, नहीं, जी नहीं, ना, मत करो, मत कीजिए, रहने दो, रहने दीजिए, रद्द करो, रद्द करें, " +
      "不, 不要, 不用, 不用了, 不是, 取消, 算了, 不行, 不可以, 别",
  ),
  undo: list(
    "undo, undo it, undo that, take it back, take that back, rückgängig, mach das rückgängig, " +
      "mach es rückgängig, rückgängig machen, nimm das zurück, वापस लो, वापस लीजिए, पूर्ववत करें, 撤销, 撤回, 撤销吧",
  ),
  /** The end of the talk. */
  bye: list(
    "bye, bye bye, goodbye, good bye, that's all, that is all, that's it, we're done, stop listening, " +
      "end the talk, tschüss, tschüs, auf wiedersehen, das war's, das wars, das war alles, ende, " +
      "अलविदा, बस इतना ही, सुनना बंद करो, 再见, 拜拜, 就这样, 就这些, 结束",
  ),
  /** Be quiet. */
  stop: list(
    "stop, stop it, be quiet, quiet, enough, stopp, hör auf, ruhe, sei still, genug, रुको, रुकिए, बस, चुप, " +
      "停, 停止, 停下, 别说了, 安静",
  ),
  /** Go on listening. */
  wait: list(
    "wait, hold on, one moment, just a moment, just a second, one second, let me think, hm, hmm, um, uh, " +
      "warte, warte mal, warte kurz, moment, moment mal, einen moment, äh, ähm, hmm, ज़रा रुको, एक मिनट, एक सेकंड, " +
      "等一下, 等等, 稍等, 我想想, 呃, 嗯",
  ),
  thanks: list(
    "thanks, thank you, thank you very much, thanks a lot, many thanks, danke, danke schön, dankeschön, " +
      "vielen dank, धन्यवाद, शुक्रिया, 谢谢, 谢谢你, 多谢",
  ),
};

export type Meant = keyof typeof SAID;

/** Politeness, which changes nothing. */
const FILLING = new Set(
  list("please, then, so, well, pm, bitte, mal, dann, na, कृपया, तो, 请, 吧, 了, 呢, 啊"),
);

/** The words of `text`, without its marks and in small letters. Chinese is written without spaces, so there
 *  each sign is a word. */
function wordsOf(text: string): string[] {
  const spaced = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\p{Script=Han}/gu, " $& ")
    .replace(/[^\p{L}\p{M}\p{N}' ]/gu, " ");
  return spaced.split(/\s+/).filter((w) => w.replace(/'/g, "") !== "");
}

const PHRASES = (Object.keys(SAID) as Meant[]).map((meant) => ({
  meant,
  phrases: SAID[meant].map(wordsOf).sort((a, b) => b.length - a.length),
}));

/** Whether `words` are nothing but `phrases`, one after the other: "yes, go ahead". Each that fits is tried:
 *  "yes, do it" isn't "yes do" and something more. */
function consistsOf(words: string[], phrases: string[][]): boolean {
  const ends = new Set([0]);
  for (let at = 0; at < words.length; at += 1) {
    if (!ends.has(at)) continue;
    for (const p of phrases) if (p.every((w, i) => words[at + i] === w)) ends.add(at + p.length);
    if (at > 0 && FILLING.has(words[at])) ends.add(at + 1);
  }
  return words.length > 0 && ends.has(words.length);
}

const phrasesOf = (...which: Meant[]) =>
  PHRASES.flatMap(({ meant, phrases }) => (which.includes(meant) ? phrases : []));

/** What `text` means, when it is nothing but that. */
export function meant(text: string): Meant | null {
  const words = wordsOf(text);
  const from = words.findIndex((w) => !FILLING.has(w));
  if (from < 0) return null;
  const said = words.slice(from);
  const found = PHRASES.find(({ phrases }) => consistsOf(said, phrases));
  if (found) return found.meant;
  // "No, thank you" and "okay, thanks".
  for (const { meant } of PHRASES) {
    if (meant !== "thanks" && consistsOf(said, phrasesOf(meant, "thanks"))) return meant;
  }
  // "Yes, no" is neither, but "okay, bye" and "no, that's all" are the end.
  if (consistsOf(said, phrasesOf("yes", "no", "thanks"))) return null;
  const ends = (["bye", "stop"] as const).find((meant) =>
    consistsOf(said, phrasesOf(meant, "yes", "no", "thanks")),
  );
  return ends ?? null;
}

const ORDINALS = [
  "first, 1st, one, 1, erste, ersten, erster, erstes, eins, पहला, पहली, पहले, एक, 一",
  "second, 2nd, two, 2, zweite, zweiten, zweiter, zweites, zwei, दूसरा, दूसरी, दूसरे, दो, 二, 两",
  "third, 3rd, three, 3, dritte, dritten, dritter, drittes, drei, तीसरा, तीसरी, तीसरे, तीन, 三",
  "fourth, 4th, four, 4, vierte, vierten, vierter, viertes, vier, चौथा, चौथी, चौथे, चार, 四",
  "fifth, 5th, five, 5, fünfte, fünften, fünfter, fünftes, fünf, पाँचवाँ, पांचवां, पाँचवीं, पाँचवें, पाँच, पांच, 五",
].map((words) => new Set(list(words)));
const LAST = new Set(list("last, letzte, letzten, letzter, letztes, आखिरी, आख़िरी, 最"));
/** With one of these a number is a time of day. */
const CLOCK = new Set(list("at, o'clock, um, uhr, बजे, 点, 點"));

/** What goes with a name or a number and says nothing of its own. */
const AROUND = new Set(
  list(
    "the, a, an, it, that, this, to, from, at, on, in, with, for, of, and, number, option, i, mean, take, der, die, " +
      "das, den, dem, ein, eine, einen, mit, am, im, an, in, um, von, vom, für, und, nummer, ich, meine, nimm, " +
      "वाला, वाली, वाले, को, का, की, के, में, पर, से, नंबर, 第, 个, 的, 那, 这, 选",
  ),
);

const sameWord = (said: string, there: string): boolean =>
  said === there ||
  (Math.min(said.length, there.length) >= 3 && (said.startsWith(there) || there.startsWith(said)));

/** Which of the things on offer is meant: by its place, or by words that only it has. Null when that doesn't
 *  say which. Only the first `places` of them are counted: nobody means the way out with "the last one". */
export function picked(
  text: string,
  labels: readonly string[],
  places = labels.length,
): number | null {
  const all = wordsOf(text);
  // "PM, the second one" calls it, and "from PM" is an answer.
  const words = all.filter((w, i) => (w === "pm" ? i > 0 : !FILLING.has(w) && !AROUND.has(w)));
  // "The second one", and not the one.
  const wanted = words.length > 1 ? words.filter((w) => w !== "one" && w !== "一") : words;
  if (wanted.length === 0 || wanted.length > 8) return null;
  if (places > 0 && LAST.has(wanted[0]) && wanted.length <= 2) return places - 1;
  if (places > 0 && wanted.length === 1 && !all.some((w) => CLOCK.has(w))) {
    const place = ORDINALS.findIndex((each) => each.has(wanted[0]));
    if (place >= 0) return place < places ? place : null;
  }
  const fits = labels.flatMap((label, at) => {
    const there = wordsOf(label);
    return wanted.every((w) => there.some((t) => sameWord(w, t))) ? [at] : [];
  });
  return fits.length === 1 ? fits[0] : null;
}
