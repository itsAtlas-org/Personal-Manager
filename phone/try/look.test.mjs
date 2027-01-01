// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every word of a list of mail reads, in every look, and unread mail stands out from what was read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCHEMES, contrast, look, mix } from "../ui/look.js";

test("mail reads in every look, and unread mail stands out", () => {
  const wrong = [];
  for (const [name, schemes] of Object.entries(SCHEMES))
    for (const [scheme] of schemes)
      for (const mode of ["light", "dark"])
        for (const high of [false, true]) {
          const L = look(name, mode, scheme, high);
          const at = `${name} ${mode} ${scheme}${high ? " high" : ""}`;
          const { read, unread, page } = L.mail;
          // Skylight's sky shines through the pane a little, and only under what was read by night.
          const grounds = (of) =>
            name === "sky" && of.bg === page
              ? [L.t.sky0, L.t.sky1, L.t.sky2].map((sky) => mix(sky, page, 0.88))
              : [of.bg];
          const least = (ink, of) => Math.min(...grounds(of).map((g) => contrast(ink, g)));
          for (const [what, got, want] of [
            ["unread", least(unread.ink, unread), 7],
            ["the words of unread", least(unread.text, unread), 4.5],
            ["read", least(read.ink, read), 4.5],
            ["the words of read", least(read.text, read), 4.5],
            [
              "the step between them",
              least(unread.ink, unread) / least(read.ink, read),
              high ? 1 : 1.3,
            ],
          ])
            if (got < want) wrong.push(`${at}: ${what} ${got.toFixed(2)}`);
        }
  assert.deepEqual(wrong, []);
});
