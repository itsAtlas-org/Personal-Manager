// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import de from "../locales/de/errors.json";
import modsDe from "../locales/de/mods.json";
import zh from "../locales/zh-Hans/errors.json";
import { setWords } from "../kit/lib/plainWords";
import { setRegionLocale } from "../kit/lib/region";
import { inEnglish, said, saidIn, setSaid } from "./said";

const SOME = {
  "PM couldn't read {0}.": "PM konnte {0} nicht lesen.",
  "{0} ({1})": "{0} [{1}]",
  "your backup folder": "dein Backup-Ordner",
  "Try again.": "Versuche es noch einmal.",
  "It waits until {day}.": "Es wartet bis {day}.",
  "{b} before {a}": "{a} nach {b}",
};

beforeEach(() => {
  setWords("de", {});
  setSaid(SOME);
  setRegionLocale("en-GB");
});
afterEach(() => {
  setWords("en", {});
  setSaid({});
});

describe("said", () => {
  it("translates a whole text, and one whose holes Rust has filled", () => {
    expect(said("Try again.")).toBe("Versuche es noch einmal.");
    expect(said("PM couldn't read notes.md.")).toBe("PM konnte notes.md nicht lesen.");
  });

  it("takes the text that says the most of its own, and puts each hole where the language wants it", () => {
    expect(said("PM couldn't read a (b).")).toBe("PM konnte a [b] nicht lesen.");
    expect(said("tea before milk")).toBe("milk nach tea");
  });

  it("translates what Rust put into a hole", () => {
    expect(said("PM couldn't read your backup folder.")).toBe(
      "PM konnte dein Backup-Ordner nicht lesen.",
    );
  });

  it("goes sentence by sentence, and leaves a message English when one of them isn't known", () => {
    expect(said("PM couldn't read a.txt. Try again.")).toBe(
      "PM konnte a.txt nicht lesen. Versuche es noch einmal.",
    );
    expect(said("Something else happened. Try again.")).toBe("Something else happened. Try again.");
  });

  it("finds a sentence about Outlook or iCloud by the one written for Google Calendar", () => {
    setSaid({
      "Nothing was sent to Google Calendar.": "An Google Kalender ging nichts.",
      "Google needs you to sign in again.": "Google will, dass du dich neu anmeldest.",
      "Turn it on in Settings › Connectors › Google Calendar.":
        "Schalte es unter Einstellungen › Konnektoren › Google Kalender ein.",
    });
    expect(said("Nothing was sent to Outlook.")).toBe("An Outlook ging nichts.");
    expect(said("iCloud needs you to sign in again. Nothing was sent to iCloud.")).toBe(
      "iCloud will, dass du dich neu anmeldest. An iCloud ging nichts.",
    );
    expect(said("Turn it on in Settings › Connectors › Outlook Calendar.")).toBe(
      "Schalte es unter Einstellungen › Konnektoren › Outlook Kalender ein.",
    );
    expect(said("Outlook said something new.")).toBe("Outlook said something new.");
  });

  it("writes a day as the person's region and language do", () => {
    expect(said("It waits until Thursday 31 December 2026.")).toBe(
      "Es wartet bis Donnerstag, 31. Dezember 2026.",
    );
  });

  it("remembers the English text for the places that act on it", () => {
    const shown = said("PM couldn't read a.txt.");
    expect(inEnglish(shown)).toBe("PM couldn't read a.txt.");
    expect(inEnglish("never said")).toBe("never said");
  });

  it("changes nothing in an English PM", () => {
    setWords("en", {});
    expect(said("Try again.")).toBe("Try again.");
    const answer = { error: "Try again." };
    expect(saidIn("any", answer)).toEqual({ error: "Try again." });
  });
});

describe("saidIn", () => {
  it("translates the fields that are Rust's, however deep, and nothing a person wrote", () => {
    const answer = {
      accounts: [{ name: "Try again.", live: { error: "Try again." } }],
      warnings: ["Try again.", "partly_applied"],
      notes: "Try again.",
      why: "Try again.",
    };
    expect(saidIn("list_tasks", answer)).toEqual({
      accounts: [{ name: "Try again.", live: { error: "Versuche es noch einmal." } }],
      warnings: ["Versuche es noch einmal.", "partly_applied"],
      notes: "Try again.",
      why: "Try again.",
    });
  });

  it("knows the answers in which a word like why is Rust's", () => {
    expect(saidIn("meeting://status", { why: "Try again." })).toEqual({
      why: "Versuche es noch einmal.",
    });
  });
});

// Every message with its holes filled comes back in the language's words, not in those of a looser text.
describe.each([
  ["de", de],
  ["zh-Hans", zh],
] as const)("the messages in %s", (language, texts) => {
  it("each finds its own translation", () => {
    setWords(language, {});
    setSaid(texts);
    const wrong: string[] = [];
    for (const [english, text] of Object.entries(texts as Record<string, string>)) {
      const filled = (s: string) => s.replace(/\{(\w+)\}/g, (_, name: string) => `X${name}X`);
      if (said(filled(english)) !== filled(text))
        wrong.push(`${filled(english)} -> ${said(filled(english))}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe("what Atlas's mods say of themselves", () => {
  const listed = () => [
    {
      id: "atlas.quotes",
      tier: "first",
      name: "Daily quote",
      navTab: "Daily quote",
      permissions: [{ id: "storage", why: "Keeps your quotes." }],
      help: [
        { id: "quotes-day", title: "The quote of the day", body: "An older version's words." },
      ],
    },
    {
      id: "somebody.quotes",
      tier: "third",
      name: "Daily quote",
      description: "Keeps your quotes.",
    },
  ];

  it("is in PM's language, in the list and before it is installed", () => {
    setWords("de", {});
    setSaid({}, modsDe);
    const [ours] = saidIn("list_mods", listed());
    expect(ours).toMatchObject({
      name: "Zitat des Tages",
      navTab: "Zitat des Tages",
      permissions: [{ id: "storage", why: "Bewahrt deine Zitate auf." }],
      help: [{ title: "Das Zitat des Tages", body: "An older version's words." }],
    });
  });

  it("leaves somebody else's mod alone, also one that has a name of ours", () => {
    setWords("de", {});
    setSaid({}, modsDe);
    expect(saidIn("list_mods", listed())[1]).toEqual(listed()[1]);
    const theirs = { id: "atlas.quotes", tier: "third", name: "Daily quote" };
    expect(saidIn("load_test_mod", { ...theirs })).toEqual(theirs);
  });
});
