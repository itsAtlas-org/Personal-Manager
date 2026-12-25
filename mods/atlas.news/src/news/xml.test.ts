// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The feed reader on its own: what it takes from RSS and Atom, what it leaves alone, and what it
// makes of a feed that is broken, cut off or built to hurt.

import { describe, expect, it } from "vitest";
import { readEntries, type FeedEntry } from "./xml";

const rss = (items: string) =>
  `<rss version="2.0"><channel><title>Feed</title>${items}</channel></rss>`;
const atom = (entries: string) => `<feed xmlns="x"><title>Feed</title>${entries}</feed>`;

const entriesOf = (xml: string, most = 100): FeedEntry[] => {
  const feed = readEntries(xml, most);
  if (!feed) throw new Error("not read as a feed");
  return feed.entries;
};
const textOf = (entry: FeedEntry, name: string) => entry.fields.get(name)?.map((f) => f.text);
const titles = (xml: string, most?: number) =>
  entriesOf(xml, most).map((e) => textOf(e, "title")?.[0]);

describe("what counts as a feed", () => {
  it("knows RSS, RDF and Atom by the root element, past everything that may stand before it", () => {
    const before = `\ufeff<?xml version="1.0"?>\n<?style href="a>b"?><!-- <html> --><!DOCTYPE rss>\n`;
    expect(readEntries(before + rss("<item/>"), 9)?.format).toBe("rss");
    expect(readEntries(before + atom("<entry/>"), 9)?.format).toBe("atom");
    const rdf = `<rdf:RDF xmlns="x"><channel/><item><title>A</title></item></rdf:RDF>`;
    expect(readEntries(rdf, 9)?.format).toBe("rss");
    expect(titles(rdf)).toEqual(["A"]);
  });

  it("answers null for anything else", () => {
    for (const text of [
      "",
      "  \n",
      "Service unavailable",
      '{"rss":"<rss><item/></rss>"}',
      "<!DOCTYPE html><html><body><rss><item/></rss></body></html>",
      "<rssfeed><item/></rssfeed>",
      "<!-- <rss><item/></rss> -->",
      "<rss",
    ]) {
      expect(readEntries(text, 9), text).toBeNull();
    }
  });

  it("a feed with nothing in it is a feed", () => {
    expect(readEntries(rss(""), 9)).toEqual({ format: "rss", entries: [] });
    expect(readEntries("<feed/>", 9)).toEqual({ format: "atom", entries: [] });
  });
});

describe("an entry's fields", () => {
  it("keeps direct children by their name as written, in order, and nothing of the feed's own", () => {
    const [entry] = entriesOf(
      rss(
        "<item><title>One</title><dc:creator>A</dc:creator><dc:creator>B</dc:creator>" +
          "<media:group><title>Not this</title></media:group></item>",
      ),
    );
    expect(textOf(entry, "title")).toEqual(["One"]);
    expect(textOf(entry, "dc:creator")).toEqual(["A", "B"]);
    expect(entry.fields.has("creator")).toBe(false);
  });

  it("reads attributes in either quote, with a tag's end inside them", () => {
    const [entry] = entriesOf(
      atom(
        `<entry><link rel='alternate' title="a > b" href = "https://x.example/?a=1&amp;b=2"/></entry>`,
      ),
    );
    expect(entry.fields.get("link")).toEqual([
      {
        text: "",
        attrs: { rel: "alternate", title: "a > b", href: "https://x.example/?a=1&b=2" },
      },
    ]);
  });

  it("decodes XML's entities once, and CDATA not at all", () => {
    const [entry] = entriesOf(
      rss(
        "<item><title>&lt;b&gt; &amp;amp; &#8217;&#x2019; &quot;&apos; &nbsp;</title>" +
          "<description><![CDATA[a &amp; <b>c</b>]]> &amp; d</description></item>",
      ),
    );
    expect(textOf(entry, "title")).toEqual(["<b> &amp; \u2019\u2019 \"' &nbsp;"]);
    expect(textOf(entry, "description")).toEqual(["a &amp; <b>c</b> & d"]);
  });

  it("joins the text of markup inside a field with spaces", () => {
    const [entry] = entriesOf(
      atom(`<entry><title type="xhtml"><div><p>One</p><p>two</p></div></title></entry>`),
    );
    expect(textOf(entry, "title")?.[0].split(/\s+/)).toEqual(["One", "two"]);
    expect(entry.fields.get("title")?.[0].attrs).toEqual({ type: "xhtml" });
  });

  it("gives an author's name apart from the address beside it", () => {
    const [entry] = entriesOf(
      atom("<entry><author><name>Desk</name><uri>https://x.example</uri></author></entry>"),
    );
    expect(textOf(entry, "author/name")).toEqual(["Desk"]);
  });

  it("does not take an item in a comment or in CDATA for an entry", () => {
    const xml = rss(
      "<!-- <item><title>No</title></item> --><item><title>Yes</title>" +
        "<description><![CDATA[</item><item><title>No</title></item>]]></description></item>",
    );
    expect(titles(xml)).toEqual(["Yes"]);
  });

  it("reads a loose < as text", () => {
    expect(titles(rss("<item><title>a < b <3 c</title></item>"))).toEqual(["a < b <3 c"]);
  });

  it("stops at the number asked for", () => {
    const many = rss("<item><title>A</title></item>".repeat(5));
    expect(titles(many, 2)).toEqual(["A", "A"]);
  });
});

describe("a broken feed", () => {
  const whole = `<?xml version="1.0"?><rss><channel><item><title>One</title><link>https://x.example/1</link></item>
    <!-- c --><item><title><![CDATA[Two]]></title><guid isPermaLink="false">2</guid></item></channel></rss>`;

  it("cut off anywhere keeps the entries that were whole and drops the partial one", () => {
    const all = entriesOf(whole);
    expect(all).toHaveLength(2);
    const ends = [...whole.matchAll(/<\/item>/g)].map((m) => m.index + m[0].length);
    const root = whole.indexOf("<rss>") + "<rss>".length;
    for (let cut = 0; cut <= whole.length; cut++) {
      const feed = readEntries(whole.slice(0, cut), 9);
      const complete = ends.filter((end) => end <= cut).length;
      expect(feed?.entries, `cut at ${cut}`).toEqual(
        cut < root ? undefined : all.slice(0, complete),
      );
    }
  });

  it("an element left open inside a field, or closed twice, costs only itself", () => {
    const xml = rss(
      "<item><description>a<br>b</i></description><title>One</title></item><item><title>Two</title></item>",
    );
    expect(titles(xml)).toEqual(["One", "Two"]);
  });

  it("keeps no more than 64 KiB of one field, and reads on after it", () => {
    const [entry] = entriesOf(
      rss(`<item><description>${"word ".repeat(100_000)}</description><title>After</title></item>`),
    );
    expect(textOf(entry, "description")?.[0]).toHaveLength(64 * 1024);
    expect(textOf(entry, "title")).toEqual(["After"]);
  });

  it("nests as deep as it likes without losing the next entry", () => {
    const deep = "<b>".repeat(50_000) + "x" + "</b>".repeat(50_000);
    const xml = rss(
      `<item><description>${deep}</description><title>One</title></item><item><title>Two</title></item>`,
    );
    expect(titles(xml)).toEqual(["One", "Two"]);
  });
});

describe("a DOCTYPE", () => {
  it("is stepped over whole, and what it declares is never used", () => {
    const xml = `<!DOCTYPE rss [
      <!-- it's ]> not the end -->
      <!ENTITY a "aaaaaaaaaa]>">
      <!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
      <!ENTITY file SYSTEM "file:///etc/passwd">
    ]>${rss("<item><title>&b;&file;</title></item>")}`;
    expect(titles(xml)).toEqual(["&b;&file;"]);
  });
});
