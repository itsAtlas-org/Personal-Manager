// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The shape of the trial's document: paragraphs, headings, bold, italic. The same for Yjs and Loro, which
// take any. Automerge's binding only takes one it can map, with marks of its own on every node, so it
// brings its basic one, which has these and more.
//
// No node here has an attribute that can be null. Loro's binding (0.4.4) deletes such an attribute again
// each time a change comes in, and each deletion is a change for the other side, which answers in kind: two
// open editors never stop. PM's own documents have such attributes, so that would have to be solved first.

import { Schema } from "prosemirror-model";

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      content: "text*",
      group: "block",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0],
    },
    heading: {
      attrs: { level: { default: 2 } },
      content: "text*",
      group: "block",
      parseDOM: [1, 2, 3].map((level) => ({ tag: `h${level}`, attrs: { level } })),
      toDOM: (node) => [`h${node.attrs.level as number}`, 0],
    },
    text: {},
  },
  marks: {
    strong: { parseDOM: [{ tag: "strong" }, { tag: "b" }], toDOM: () => ["strong", 0] },
    em: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] },
  },
});
