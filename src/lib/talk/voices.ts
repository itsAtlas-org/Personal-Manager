// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What kind of voice somebody is looking for, among those of a company: the companies describe each in words of
// their own, which are shown in the app's language where PM knows them.

import { appLanguage, say, sayAs } from "../../kit/lib/words";
import type { VoiceOnline, VoiceOnlineChoice, VoiceOnlineModel, VoiceWanted } from "../types";

/** What a voice can be looked for by, besides its language and its name. */
export type Kind = "gender" | "age" | "accent" | "style" | "goodFor";
export type Wish = Pick<VoiceWanted, Kind | "language" | "search">;

/** The words PM knows, in the order they are offered. ElevenLabs' own. */
const KNOWN: Record<Kind, Record<string, string>> = {
  gender: { female: say("Woman"), male: say("Man"), neutral: say("Neutral") },
  age: { young: say("Young"), middle_aged: say("Middle-aged"), old: say("Old") },
  accent: {
    american: say("American"),
    british: say("British"),
    australian: say("Australian"),
    canadian: say("Canadian"),
    indian: sayAs("accent", "Indian"),
    irish: say("Irish"),
    scottish: say("Scottish"),
    african: say("African"),
    transatlantic: say("Transatlantic"),
  },
  style: {
    calm: say("Calm"),
    casual: say("Casual"),
    confident: say("Confident"),
    deep: say("Deep"),
    professional: say("Professional"),
    relaxed: say("Relaxed"),
    soft: say("Soft"),
    upbeat: say("Upbeat"),
    warm: say("Warm"),
    wise: say("Wise"),
  },
  goodFor: {
    conversational: sayAs("made for", "Conversation"),
    narrative_story: say("Telling stories"),
    informative_educational: say("Teaching"),
    entertainment_tv: say("Film and TV"),
    social_media: say("Social media"),
    advertisement: say("Adverts"),
    characters_animation: say("Characters"),
  },
};
export const KINDS = Object.keys(KNOWN) as Kind[];

/** "Middle-aged" and "middle aged" are one. */
const plain = (word: string) =>
  word
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

/** A company's word, for a person: in the app's language, or as it stands. */
export function wordFor(kind: Kind, word: string): string {
  const known = KNOWN[kind][plain(word)];
  const own = word.replace(/_/g, " ").trim();
  return known ?? own.charAt(0).toUpperCase() + own.slice(1);
}

let names: Intl.DisplayNames | null = null;
export function languageName(code: string): string {
  try {
    names ??= new Intl.DisplayNames([appLanguage()], { type: "language" });
    const name = names.of(code) ?? code;
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return code;
  }
}

/** The app's own, in two letters. */
export const ownLanguage = () => appLanguage().slice(0, 2);
/** It is at home in the app's language. */
export const speaks = (voice: { languages: string[] }) => voice.languages.includes(ownLanguage());

/** `model` in `voice`, or in the first of its voices that is at home in the app's language. */
export function chosenOf(model: VoiceOnlineModel, voice?: string): VoiceOnlineChoice | null {
  const has =
    model.voices.find((v) => v.id === voice) ?? model.voices.find(speaks) ?? model.voices[0];
  return has ? inVoice(model, has) : null;
}

export const inVoice = (model: VoiceOnlineModel, { id, name }: VoiceOnline): VoiceOnlineChoice => ({
  model: model.id,
  voice: id,
  name,
  usdPerThousand: model.usdPerThousand,
  speeds: model.speeds,
});

/** What is known of a voice, in one line. */
export const factsOf = (voice: VoiceOnline): string =>
  KINDS.flatMap((kind) => {
    const word = voice[kind];
    return word ? [wordFor(kind, word)] : [];
  }).join(" · ");

/** Whether `voice` is one that is looked for. */
export function fits(voice: VoiceOnline, wish: Wish): boolean {
  const as = (kind: Kind) => !wish[kind] || plain(voice[kind] ?? "") === plain(wish[kind]);
  const sought = (wish.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const text = [voice.name, voice.about, factsOf(voice), ...KINDS.map((kind) => voice[kind])]
    .join(" ")
    .toLowerCase();
  return (
    KINDS.every(as) &&
    (!wish.language || voice.languages.includes(wish.language)) &&
    sought.every((word) => text.includes(word))
  );
}

export interface Option {
  value: string;
  label: string;
}

const byLabel = (a: Option, b: Option) => a.label.localeCompare(b.label, appLanguage());

/** What can be chosen of `kind`: what `voices` are, or everything PM knows when they are only some of many.
 *  Those PM knows come first, in their order. */
export function optionsFor(kind: Kind, voices: VoiceOnline[], known = false): Option[] {
  const there = new Map<string, string>();
  for (const voice of voices) {
    const word = voice[kind];
    if (word && !there.has(plain(word))) there.set(plain(word), word);
  }
  const first = Object.keys(KNOWN[kind]).filter((word) => known || there.has(word));
  const others = [...there.keys()].filter((word) => !(word in KNOWN[kind]));
  const option = (word: string) => ({
    value: there.get(word) ?? word,
    label: wordFor(kind, there.get(word) ?? word),
  });
  return [...first.map(option), ...others.map(option).sort(byLabel)];
}

/** `offered` with what is `chosen` among them, as it is written there: the next page may have it otherwise, or not
 *  at all, and it can only be taken back where it is seen. */
export function withChosen(what: Kind | "language", offered: Option[], chosen?: string): Option[] {
  if (!chosen) return offered;
  const same = (o: Option) => plain(o.value) === plain(chosen);
  if (offered.some(same)) return offered.map((o) => (same(o) ? { ...o, value: chosen } : o));
  const label = what === "language" ? languageName(chosen) : wordFor(what, chosen);
  return [...offered, { value: chosen, label }];
}

export const languageOptions = (codes: string[]): Option[] =>
  [...new Set(codes)].map((value) => ({ value, label: languageName(value) })).sort(byLabel);
