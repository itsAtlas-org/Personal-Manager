// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A document in an editor, and what can be done to it by hand or by a script.

import { baseKeymap, toggleMark } from "prosemirror-commands";
import { keymap } from "prosemirror-keymap";
import { EditorState, Plugin } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import type { Lib, SharedDoc } from "./libs";

export interface Editor {
  doc: SharedDoc;
  view: EditorView;
  destroy(): void;
}

/** A turn of the page's clock: two of the bindings take up their work in the next one. */
export const turn = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

export async function openEditor(
  lib: Lib,
  place: HTMLElement,
  start?: Uint8Array,
  plugins: Plugin[] = [],
): Promise<Editor> {
  const doc = lib.create(start);
  const { marks } = doc.schema;
  const view = new EditorView(place, {
    state: EditorState.create({
      schema: doc.schema,
      doc: doc.first?.(),
      plugins: [
        ...doc.plugins,
        keymap({ "Mod-b": toggleMark(marks.strong), "Mod-i": toggleMark(marks.em) }),
        keymap(baseKeymap),
        ...plugins,
      ],
    }),
  });
  await turn();
  await turn();
  return wrap(doc, view);
}

function wrap(doc: SharedDoc, view: EditorView): Editor {
  return {
    doc,
    view,
    destroy() {
      view.destroy();
      doc.destroy();
    },
  };
}

/** The paragraphs as plain text, in order: what two people would compare. */
export function paragraphs(view: EditorView): string[] {
  const out: string[] = [];
  view.state.doc.descendants((node) => {
    if (!node.isTextblock) return true;
    out.push(node.textContent);
    return false;
  });
  return out;
}

/** Everything that is in the document, formatting included, without the marks that Automerge's binding
 *  leaves for itself: they say where a paragraph was made, and so differ from side to side. */
export const fingerprint = (view: EditorView): string =>
  JSON.stringify(view.state.doc.toJSON(), (key, value: unknown) =>
    key === "isAmgBlock" || key === "unknownAttrs" ? undefined : value,
  );

export function fill(view: EditorView, texts: string[]): void {
  const { schema, tr, doc } = view.state;
  const nodes = texts.map((text) =>
    schema.nodes.paragraph.create(null, text ? schema.text(text) : null),
  );
  view.dispatch(tr.replaceWith(0, doc.content.size, nodes));
}

/** Both get what they are missing, until neither misses anything. Opening a document or taking a change in
 *  can itself be an edit (Loro's binding makes one), so once isn't always enough. */
export async function catchUp(a: SharedDoc, b: SharedDoc): Promise<number> {
  for (let round = 0; round < 10; round++) {
    const before = [a.version(), b.version()].join();
    const [forB, forA] = [a.since(b.version()), b.since(a.version())];
    if (!forA && !forB) return round;
    if (forB) b.apply(forB);
    if (forA) a.apply(forA);
    await turn();
    await turn();
    // Yjs can't tell whether the other side has its deletions, so it always sends them.
    if (before === [a.version(), b.version()].join()) return round;
  }
  return 10;
}
