// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One of PM's own pictures (../pictures.ts) on the editor's page.

import type { Node as PMNode } from "prosemirror-model";

import { type Picture, pictureMarkdown } from "../pictures";
import { docSchema as S } from "./schema";

export const isPicture = (n: PMNode | null | undefined): boolean => n?.type === S.nodes.picture;

const spelledOut = new WeakMap<PMNode, PMNode>();

/** A text block with each picture in it as its Markdown, the way any other image is on the page: what
 *  writes and compares a block needs to know of one kind only. Its children keep their places. */
export function spelled(block: PMNode): PMNode {
  const kids = block.children;
  if (!kids.some(isPicture)) return block;
  let out = spelledOut.get(block);
  if (!out) {
    out = block.type.create(
      block.attrs,
      kids.map((k, i) => {
        if (!isPicture(k)) return k;
        const mark = S.marks.raw.create({ kind: "image", n: `picture ${i}` });
        return S.text(pictureMarkdown(k.attrs as Picture), mark.addToSet(k.marks));
      }),
    );
    spelledOut.set(block, out);
  }
  return out;
}
