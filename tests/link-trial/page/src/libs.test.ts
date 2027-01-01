// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { catchUp, fill, fingerprint, openEditor, paragraphs, turn, type Editor } from "./editor";
import { LIB_IDS, LIBS } from "./libs";
import { sampleText, typist } from "./script";

const settle = async () => {
  for (let n = 0; n < 5; n++) await turn();
};

async function pair(id: (typeof LIB_IDS)[number]): Promise<[Editor, Editor]> {
  const lib = await LIBS[id]();
  const a = await openEditor(lib, document.createElement("div"));
  fill(a.view, sampleText(12, 7));
  await settle();
  const b = await openEditor(lib, document.createElement("div"), a.doc.whole());
  await settle();
  await catchUp(a.doc, b.doc);
  return [a, b];
}

describe.each(LIB_IDS)("%s", (id) => {
  it("starts alike on both sides", async () => {
    const [a, b] = await pair(id);
    expect(paragraphs(b.view)).toEqual(sampleText(12, 7));
    expect(fingerprint(b.view) === fingerprint(a.view)).toBe(true);
  });

  it("is the same on both sides after typing there and here at once", async () => {
    const [a, b] = await pair(id);
    a.doc.onChange((change) => setTimeout(() => b.doc.apply(change), 3));
    b.doc.onChange((change) => setTimeout(() => a.doc.apply(change), 3));
    const [typeA, typeB] = [typist(a.view, 1), typist(b.view, 2)];
    for (let n = 0; n < 150; n++) {
      typeA();
      typeB();
      if (n % 5 === 0) await settle();
    }
    await new Promise((done) => setTimeout(done, 100));
    expect(fingerprint(b.view) === fingerprint(a.view)).toBe(true);
    expect(paragraphs(a.view)).not.toEqual(sampleText(12, 7));
  });

  it("catches up after both typed apart", async () => {
    const [a, b] = await pair(id);
    const [typeA, typeB] = [typist(a.view, 3), typist(b.view, 4)];
    for (let n = 0; n < 150; n++) {
      typeA();
      typeB();
    }
    await settle();
    await catchUp(a.doc, b.doc);
    expect(fingerprint(b.view) === fingerprint(a.view)).toBe(true);
  });
});
