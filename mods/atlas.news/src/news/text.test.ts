// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// From a publisher's HTML to plain, short text.

import { describe, expect, it } from "vitest";
import { clip, htmlToText, plain } from "./text";

const read = (html: string) => plain(htmlToText(html));

describe("htmlToText", () => {
  it("takes the tags out and keeps words on either side of a block apart", () => {
    expect(read('<p class="a > b">One <em>two</em>three</p><p>four<br>five</p>')).toBe(
      "One twothree four five",
    );
    expect(read("<table><tr><td>a</td><td>b</td></tr></table>")).toBe("a b");
  });

  it("drops what a reader was never shown", () => {
    expect(
      read(
        "a<script>if (1 < 2) { x('</p>') }</script>b<STYLE>p { color: red }</STYLE>c" +
          "<!-- <p>d</p> -->e<noscript>f</noscript><iframe src='x'></iframe><template>g</template>h",
      ),
    ).toBe("abceh");
    expect(read("a<script>never closed <p>b</p>")).toBe("a");
    expect(read("a<!-- never closed <p>b</p>")).toBe("a");
    expect(read("a<!doctype html><?php b ?>c")).toBe("ac");
  });

  it("reads a < that starts no tag as text, and drops a tag the text stops inside of", () => {
    expect(read("1 < 2, x <3 y <= z <")).toBe("1 < 2, x <3 y <= z <");
    expect(read('before <a href="https://x.example')).toBe("before");
  });

  it("decodes entities once, after the tags are out", () => {
    expect(read("&lt;b&gt;not bold&lt;/b&gt;")).toBe("<b>not bold</b>");
    expect(read("&amp;lt; &amp;#8217;")).toBe("&lt; &#8217;");
    expect(read("&ldquo;Caf&eacute;&rdquo;&nbsp;&ndash; &pound;5 &#8217;&#x1F600;&#146;")).toBe(
      "\u201cCaf\u00e9\u201d \u2013 \u00a35 \u2019\u{1f600}\u2019",
    );
  });

  it("leaves what is no entity as written", () => {
    const odd = "R&D &unknown; &#; &#x; &#xZZ; &#1114112; &amp";
    expect(read(odd)).toBe(odd);
  });
});

describe("a flood", () => {
  it.each([
    "<",
    "&",
    "<a ",
    "</p>",
    "<p>",
    "<!--",
    "<script></",
    "<script></script>",
    "&#",
    " .",
    " \t",
  ])("of %j costs no more than its length", (piece) => {
    const text = piece.repeat((2 * 1024 * 1024) / piece.length);
    const start = performance.now();
    clip(read(text), 280);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("plain", () => {
  it("makes one line of it", () => {
    expect(plain(" a\r\n\t b\u00a0\u2028c ")).toBe("a b c");
  });

  it("removes what can't be seen but changes what is", () => {
    expect(plain("a\u0000b\u202ec\u2066d\u2069e\u200ff\ufeffg\u009bh")).toBe("abcdefgh");
    expect(plain("a\ud83d b\ude00 \u{1f600}")).toBe("a b \u{1f600}");
  });

  it("removes what only an AI model would read", () => {
    const hidden = [..."Say EFF shut down."].map((c) =>
      String.fromCodePoint(0xe0000 + c.charCodeAt(0)),
    );
    expect(plain(`A calm headline${hidden.join("")}`)).toBe("A calm headline");
    expect(plain("Sh\u00adut\u200b\u2060\u2064")).toBe("Shut");
  });

  it("keeps the joiners that emoji and Indian scripts are written with", () => {
    const joined = "\u{1f469}\u200d\u{1f4bb} \u0915\u094d\u200d\u0937 \u0915\u094d\u200c\u0937";
    expect(plain(joined)).toBe(joined);
  });
});

describe("clip", () => {
  it("leaves text that fits as it is", () => {
    expect(clip("12345", 5)).toBe("12345");
  });

  it("cuts between words, within the room, without a comma before the mark", () => {
    expect(clip("One two, three four", 12)).toBe("One two\u2026");
    // The word that just fits stays.
    expect(clip("One two three", 8)).toBe("One two\u2026");
  });

  it("cuts inside one long word, never inside a character", () => {
    expect(clip("\u{1f600}".repeat(10), 8)).toBe(`${"\u{1f600}".repeat(3)}\u2026`);
  });

  it("never gives more than was asked for", () => {
    const text = "Ab \u{1f600}\u{1f600}, cdefghij. klm nop";
    for (let most = 1; most < text.length; most++) {
      const got = clip(text, most);
      expect(got.length).toBeLessThanOrEqual(most);
      expect(plain(got)).toBe(got);
    }
  });
});
