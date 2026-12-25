// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// From a whole feed to stories, with invented feeds in the shapes the real publishers send, and
// feeds built to get something past the page: an address, a flood, a time that is not one.

import { describe, expect, it } from "vitest";
import { parseFeed } from "./feeds";
import { sourceOf } from "./sources";
import type { FeedStory, Source } from "./types";

const NOW = Date.UTC(2026, 11, 25, 12);
const HOST = "https://news.example.org";
const here = { linkHosts: ["news.example.org"] };
const WEB: Source = { ...sourceOf("global-voices"), ...here };
const ATOM: Source = { ...sourceOf("gov-uk"), ...here };
const ISSUES: Source = { ...sourceOf("tldr-ai"), ...here };
const PAPERS: Source = { ...sourceOf("arxiv-ai"), ...here };

const rss = (...items: string[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title><link>${HOST}</link>` +
  `${items.map((item) => `<item>${item}</item>`).join("\n")}</channel></rss>`;
const atom = (...entries: string[]) =>
  `<feed xmlns="http://www.w3.org/2005/Atom"><title>Feed</title>` +
  `${entries.map((entry) => `<entry>${entry}</entry>`).join("\n")}</feed>`;

/** An RSS item with a title and a link, and whatever else is given. */
const item = (rest = "", path = "/a", title = "Bridge opens") =>
  `<title>${title}</title><link>${HOST}${path}</link>${rest}`;

const stories = (source: Source, body: string): FeedStory[] => {
  const got = parseFeed(source, body, NOW);
  if (!got) throw new Error("not read as a feed");
  return got;
};
const one = (source: Source, body: string): FeedStory => {
  const got = stories(source, body);
  expect(got).toHaveLength(1);
  return got[0];
};

describe("a story", () => {
  it("is read from RSS", () => {
    const body = rss(
      "<title>The town&amp;#8217;s &lt;em&gt;new&lt;/em&gt; bridge &#038; road</title>" +
        `<link>\n ${HOST}/2026/bridge/ \n</link>` +
        "<dc:creator><![CDATA[Sample Writer]]></dc:creator><dc:creator>Second Writer</dc:creator>" +
        "<pubDate>Thu, 24 Dec 2026 10:30:00 +0530</pubDate>" +
        `<guid isPermaLink="false">${HOST}/?p=1</guid>` +
        "<description><![CDATA[<p>It opened&nbsp;today.</p><p>Cars &amp; carts cross.</p>]]></description>" +
        "<content:encoded><![CDATA[<p>The whole article.</p>]]></content:encoded>",
    );
    expect(one(WEB, body)).toEqual({
      id: `global-voices|${HOST}/2026/bridge/`,
      source: "global-voices",
      title: "The town\u2019s new bridge & road",
      url: `${HOST}/2026/bridge/`,
      excerpt: "It opened today. Cars & carts cross.",
      author: "Sample Writer, Second Writer",
      at: Date.UTC(2026, 11, 24, 5),
      atKind: "published",
    });
  });

  it("is read from Atom", () => {
    const body = atom(
      "<title>Rates &lt;b&gt; explained</title>" +
        `<link rel="self" href="${HOST}/self.atom"/><link rel="alternate" href="${HOST}/rates"/>` +
        "<author><name>Sample Office</name><email>desk@example.org</email></author>" +
        '<updated>2026-12-24T14:00:03+00:00</updated><summary type="html">New &lt;b&gt;rates&lt;/b&gt;.</summary>',
    );
    expect(one(ATOM, body)).toEqual({
      id: `gov-uk|${HOST}/rates`,
      source: "gov-uk",
      // A title with no type is text, so its "<b>" is not a tag.
      title: "Rates <b> explained",
      url: `${HOST}/rates`,
      excerpt: "New rates.",
      author: "Sample Office",
      at: Date.UTC(2026, 11, 24, 14, 0, 3),
      atKind: "updated",
    });
  });

  it("takes Atom's published time first, a link with no rel, and the content when there is no summary", () => {
    const story = one(
      ATOM,
      atom(
        `<title type="html">A &amp;amp; B</title><link href="${HOST}/ab"/>` +
          "<published>2026-12-20T00:00:00Z</published><updated>2026-12-24T00:00:00Z</updated>" +
          '<content type="xhtml"><div><p>First.</p><p>Second.</p></div></content>',
      ),
    );
    expect(story).toMatchObject({ title: "A & B", url: `${HOST}/ab`, excerpt: "First. Second." });
    expect(story).toMatchObject({ at: Date.UTC(2026, 11, 20), atKind: "published" });
  });

  it("without a title or an address is dropped, and the others stay", () => {
    const got = stories(
      WEB,
      rss(
        "<title>No address</title>",
        `<link>${HOST}/none</link><title> <![CDATA[<img src="x">]]> </title>`,
        item(),
      ),
    );
    expect(got.map((s) => s.title)).toEqual(["Bridge opens"]);
  });

  it("listed twice is kept once, the first of them", () => {
    const got = stories(
      WEB,
      rss(
        item("", "/a?utm_source=feed", "First"),
        item("", "/a#top", "Second"),
        item("", "/b", "Third"),
      ),
    );
    expect(got.map((s) => s.title)).toEqual(["First", "Third"]);
  });

  it("counts towards the most a source gives only when it is kept", () => {
    const items = [
      ...Array.from({ length: 30 }, () => "<title>No address</title>"),
      ...Array.from({ length: 30 }, (_, i) => item("", `/${i}`, `Issue ${i}`)),
    ];
    const got = stories(ISSUES, rss(...items));
    expect(got.map((s) => s.title)).toEqual(Array.from({ length: 10 }, (_, i) => `Issue ${i}`));
  });

  it("null means the text was no feed; a feed with no story is an empty list", () => {
    expect(
      parseFeed(WEB, "<!DOCTYPE html><html><body>Down for repairs</body></html>", NOW),
    ).toBeNull();
    expect(parseFeed(WEB, "", NOW)).toBeNull();
    expect(parseFeed(WEB, rss(), NOW)).toEqual([]);
  });
});

describe("the address", () => {
  const addressOf = (link: string): string | undefined =>
    stories(WEB, rss(`<title>T</title><link><![CDATA[${link}]]></link>`))[0]?.url;

  it("is dropped with its story unless it is https on the publisher's own host", () => {
    for (const link of [
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "http://news.example.org/a",
      "https://evil.example/a",
      "https://news.example.org.evil.example/a",
      "https://sub.news.example.org/a",
      "https://evil.example\\@news.example.org/a",
      "https://user@news.example.org/a",
      "https://user:pass@news.example.org/a",
      "https://news.example.org:8443/a",
      "//news.example.org/a",
      "/a",
      `${HOST}/${"a".repeat(2048)}`,
    ]) {
      expect(addressOf(link), link.slice(0, 60)).toBeUndefined();
    }
  });

  it("loses the click-counting marks and the fragment, and nothing else", () => {
    expect(addressOf(`${HOST}/a?utm_source=x&id=a%20b&UTM_Medium=rss&flag#comments`)).toBe(
      `${HOST}/a?id=a%20b&flag`,
    );
    expect(addressOf(`${HOST}/a?utm_source=x`)).toBe(`${HOST}/a`);
    expect(addressOf("HTTPS://News.Example.Org:443/a")).toBe(`${HOST}/a`);
  });

  it("comes from the guid when there is no link, unless the feed says it is no address", () => {
    const guid = (attrs: string) =>
      stories(WEB, rss(`<title>T</title><guid${attrs}>${HOST}/g</guid>`));
    expect(guid("")[0].url).toBe(`${HOST}/g`);
    expect(guid(' isPermaLink="true"')[0].url).toBe(`${HOST}/g`);
    expect(guid(' isPermaLink="false"')).toEqual([]);
  });
});

describe("the time", () => {
  const at = (rest: string) => one(WEB, rss(item(rest))).at;

  it("is null when the feed gives none that can be true, and never later than now", () => {
    expect(at("")).toBeNull();
    expect(at("<pubDate>yesterday</pubDate>")).toBeNull();
    expect(at("<pubDate>Thu, 01 Jan 1970 00:00:00 GMT</pubDate>")).toBeNull();
    expect(at("<pubDate>Fri, 25 Dec 2099 00:00:00 GMT</pubDate>")).toBe(NOW);
  });

  it("falls back to dc:date", () => {
    const date = "<dc:date>2026-12-23T08:00:00Z</dc:date>";
    expect(at(date)).toBe(Date.UTC(2026, 11, 23, 8));
    expect(at(`<pubDate>soon</pubDate>${date}`)).toBe(Date.UTC(2026, 11, 23, 8));
  });
});

describe("the excerpt and the author", () => {
  it("keeps the start of a long description, and ends it with the mark for more", () => {
    const words = "word ".repeat(200);
    const long = one(WEB, rss(item(`<description>${words}</description>`)));
    expect(long.excerpt.length).toBeLessThanOrEqual(280);
    expect(long.excerpt).toMatch(/^word( word)+\u2026$/);
  });

  it("is empty when it only says the title again", () => {
    for (const again of ["Bridge opens", "&lt;p&gt;BRIDGE OPENS.&lt;/p&gt;", "Bridge"]) {
      const story = one(WEB, rss(item(`<description>${again}</description>`)));
      expect(story.excerpt, again).toBe("");
    }
    const more = one(WEB, rss(item("<description>Bridge opens to carts</description>")));
    expect(more.excerpt).toBe("Bridge opens to carts");
  });

  it("is empty for a newsletter's issue", () => {
    const story = one(ISSUES, rss(item("<description>What the issue holds</description>")));
    expect(story.excerpt).toBe("");
  });

  it("cuts a title and an author that go on and on", () => {
    const story = one(
      WEB,
      rss(item(`<dc:creator>${"Name ".repeat(100)}</dc:creator>`, "/a", "Title ".repeat(200))),
    );
    expect(story.title.length).toBeLessThanOrEqual(500);
    expect(story.author.length).toBeLessThanOrEqual(120);
  });

  it("names no author for a newsletter, which only gives its own name again", () => {
    const by = "<dc:creator>TLDR</dc:creator>";
    expect(one(ISSUES, rss(item(by))).author).toBe("");
    expect(one(WEB, rss(item(by))).author).toBe("TLDR");
  });

  it("never shows an email address as the author", () => {
    const author = (rest: string) => one(WEB, rss(item(rest))).author;
    expect(author("<author>desk@example.org (Sample Desk)</author>")).toBe("");
    expect(author("<author>Sample Desk</author>")).toBe("Sample Desk");
  });

  it("has nothing in it that hides or turns text round", () => {
    const story = one(WEB, rss(item("<description>a&#8238;b&amp;#8238;c&#0;d</description>")));
    expect(story.excerpt).toBe("abcd");
  });

  it("drops a story whose title has nothing in it to see", () => {
    const unseen = ["&#8203;", "&#x2060;", "&#xad;", "&#xE0041;"];
    expect(stories(WEB, rss(...unseen.map((title, i) => item("", `/${i}`, title))))).toEqual([]);
  });
});

describe("arXiv's papers", () => {
  const paper = (kind: string, path: string, creators = "A One") =>
    `<title>On ${path.slice(1)} when a < b</title><link>${HOST}${path}</link>` +
    `<description>arXiv:2612.00000v1 Announce Type: ${kind} \nAbstract: We show x < y &amp; more.</description>` +
    `<arxiv:announce_type>${kind}</arxiv:announce_type><dc:creator>${creators}</dc:creator>`;

  it("takes only new ones, and reads their text as text", () => {
    const got = stories(
      PAPERS,
      rss(
        paper("cross", "/1"),
        paper("new", "/2"),
        paper("replace", "/3"),
        paper("replace-cross", "/4"),
      ),
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ title: "On 2 when a < b", excerpt: "We show x < y & more." });
  });

  it("takes a paper that doesn't say what kind it is", () => {
    expect(
      stories(PAPERS, rss(item("<description>No heading here</description>")))[0].excerpt,
    ).toBe("No heading here");
  });

  it("names up to three authors, without where they work", () => {
    const by = (creators: string) => one(PAPERS, rss(paper("new", "/a", creators))).author;
    expect(by("A One, B Two, C Three")).toBe("A One, B Two, C Three");
    expect(by("A One, B Two, C Three, D Four")).toBe("A One and others");
    expect(by("A One (Sample Lab, Town, Land), B Two (1 and 2) ((1) Lab, (2) Other)")).toBe(
      "A One, B Two",
    );
  });
});

describe("a hostile feed", () => {
  it("declaring entities that grow into each other gets none of them", () => {
    const bomb =
      '<!DOCTYPE rss [<!ENTITY a "ha">' +
      Array.from({ length: 26 }, (_, i) => `<!ENTITY a${i} "${`&a${i - 1};`.repeat(10)}">`).join(
        "",
      ) +
      "]>";
    const story = one(WEB, bomb + rss(item("<description>&a25; ok</description>")).slice(21));
    expect(story.excerpt).toBe("&a25; ok");
  });

  // 4 MB, about the most a feed can be. Reading any of these takes a small part of the time allowed; a
  // reader that went back over the text even once per tag would take minutes.
  const SIZE = 4 * 1024 * 1024;
  const fill = (piece: string, size = SIZE) => piece.repeat(Math.ceil(size / piece.length));
  const head = "<rss><channel><item><title>T</title><description>";
  it("holding 2 MB of < loses only what it wrote there", () => {
    const flood = `${head}${fill("<", SIZE / 2)}</description><link>${HOST}/1</link></item>`;
    const got = stories(WEB, `${flood}<item>${item()}</item></channel></rss>`);
    expect(got.map((s) => s.title)).toEqual(["T", "Bridge opens"]);
    expect(got[0].excerpt.length).toBeLessThanOrEqual(280);
  });

  it.each([
    ["nothing but <", () => fill("<")],
    ["2 MB of < in CDATA", () => `${head}<![CDATA[${fill("<", SIZE / 2)}]]></description></item>`],
    ["tags never closed", () => head + fill("<a>")],
    ["tags never ended", () => head + fill("<a ")],
    ["quotes never closed", () => head + fill("<a b='>")],
    ["attributes without end", () => `${head}</description><a ${fill('b="" ')}/>`],
    ["closing tags that close nothing", () => head + fill("</a>")],
    ["comments never closed", () => head + fill("<!--")],
    ["CDATA never closed", () => head + fill("<![CDATA[")],
    ["DOCTYPEs never closed", () => fill("<!DOCTYPE [")],
    ["ampersands", () => head + fill("&")],
    ["scripts never closed", () => `${head}<![CDATA[${fill("<script></")}]]></description></item>`],
    ["items in items", () => `<rss>${fill("<item>")}`],
    ["empty items", () => `<rss>${fill("<item/>")}`],
    [
      "stories of tags, 64 KiB each",
      () => {
        const text = `<![CDATA[${fill("<p>&lt; ..", 64 * 1024)}]]>`;
        return `<rss>${fill(`<item>${item(`<description>${text}</description>`)}</item>`)}</rss>`;
      },
    ],
  ])("costs no more than its length: %s", (_, body) => {
    const text = body();
    const start = performance.now();
    parseFeed(WEB, text, NOW);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
