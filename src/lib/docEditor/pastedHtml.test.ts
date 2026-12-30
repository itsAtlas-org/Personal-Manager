// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import { pastedMarkdown, pastedSlice } from "./clipboard";
import { cssColour, pastedBlocks } from "./pastedHtml";
import { docSchema as S } from "./schema";

const md = (html: string) => pastedMarkdown(html)?.trimEnd() ?? null;

/** The wrapper Google Docs puts round everything it copies. */
const docs = (inside: string) =>
  `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-0a1b2c3d-7fff-1111-2222-333344445555">${inside}</b><br class="Apple-interchange-newline">`;
const run = (text: string, style = "") =>
  `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;${style}">${text}</span>`;
const P = 'dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"';

const word = (inside: string) => `<html xmlns:v="urn:schemas-microsoft-com:vml"
xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:w="urn:schemas-microsoft-com:office:word">
<head><meta name=Generator content="Microsoft Word 15">
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]-->
<style><!-- p.MsoNormal {margin:0cm; color:red;} --></style></head>
<body lang=EN-GB style='tab-interval:36.0pt'><!--StartFragment-->${inside}<!--EndFragment--></body></html>`;
const item = (list: string, level: number, marker: string, text: string) =>
  `<p class=MsoListParagraph style='text-indent:-18.0pt;mso-list:${list} level${level} lfo1'><![if !supportLists]><span
style='font-family:Symbol;mso-fareast-font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span
style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></p>`;

describe("a paste from Google Docs", () => {
  it("keeps headings, and every look of words", () => {
    const html = docs(
      `<h2 ${P}>${run("Garden plan", "font-size:16pt;font-weight:700;color:#434343;")}</h2>` +
        `<p ${P}>${run("Plain, ")}${run("bold", "font-weight:700;")}${run(", ")}${run("slanted", "font-style:italic;")}${run(", ")}${run("under", "text-decoration:underline;")}${run(", ")}${run("gone", "text-decoration:line-through;")}${run(", H")}${run('<span style="font-size:0.6em;vertical-align:sub;">2</span>')}${run("O")}</p>` +
        `<br />` +
        `<p ${P}>${run("red", "color:#cc0000;")}${run(" and ")}${run("marked", "background-color:#ffff00;")}</p>`,
    );
    expect(md(html)).toBe(
      "## Garden plan\n\n" +
        "Plain, **bold**, *slanted*, <u>under</u>, ~~gone~~, H<sub>2</sub>O\n\n" +
        '<span style="color:#cc0000">red</span> and <mark style="background-color:#ffff00">marked</mark>',
    );
  });

  it("keeps lists in lists, their numbers, and a checklist", () => {
    const li = (level: number, inside: string, more = "") =>
      `<li dir="ltr" style="list-style-type:disc;white-space:pre;" aria-level="${level}"${more}><p dir="ltr" role="presentation">${run(inside)}</p></li>`;
    expect(
      md(
        docs(
          `<ul>${li(1, "Seeds")}<ul>${li(2, "Beans")}${li(2, "Peas")}</ul>${li(1, "Soil")}</ul>`,
        ),
      ),
    ).toBe("- Seeds\n  - Beans\n  - Peas\n- Soil");
    expect(md(docs(`<ol start="4">${li(1, "Dig")}${li(1, "Water")}</ol>`))).toBe(
      "4. Dig\n5. Water",
    );
    const box = (on: boolean, text: string) => li(1, text, ` role="checkbox" aria-checked="${on}"`);
    expect(md(docs(`<ul>${box(true, "Order")}${box(false, "Plant")}</ul>`))).toBe(
      "- [x] Order\n- [ ] Plant",
    );
  });

  it("keeps a table, a link and a side, and reads a title as one", () => {
    const cell = (text: string, style = "") =>
      `<td style="border:solid #000 1pt;"><p dir="ltr" style="${style}">${run(text, "font-weight:700;")}</p></td>`;
    const table = `<div dir="ltr" align="left"><table><colgroup><col width="100"/><col/></colgroup><tbody><tr>${cell("Bed")}${cell("Rows", "text-align:right;")}</tr><tr>${cell("North")}${cell("4", "text-align:right;")}</tr></tbody></table></div>`;
    expect(
      md(
        docs(
          `<p dir="ltr">${run("The garden", "font-size:26pt;")}</p>` +
            `<p dir="ltr" style="text-align:center;">${run("in the ")}<a href="https://example.org/a" style="text-decoration:none;">${run("middle", "color:#1155cc;text-decoration:underline;")}</a></p>${table}`,
        ),
      ),
    ).toBe(
      '# The garden\n\n<div align="center">\n\nin the [middle](https://example.org/a)\n\n</div>\n\n' +
        "| Bed       | Rows  |\n| --------- | ----: |\n| **North** | **4** |",
    );
  });
});

describe("a paste from Word", () => {
  it("keeps its headings, looks and named colours, and none of its own parts", () => {
    expect(
      md(
        word(
          `<p class=MsoTitle>Report<o:p></o:p></p><h1>1. Start<o:p></o:p></h1>
<p class=MsoNormal align=right style='text-align:right'><b>Bold
words</b> and <span style='color:red'>red</span>, <span style='background:yellow;mso-highlight:yellow'>marked</span><span style='mso-element:comment'>a note</span><o:p>&nbsp;</o:p></p>
<p class=MsoNormal><o:p>&nbsp;</o:p></p>`,
        ),
      ),
    ).toBe(
      '# Report\n\n# 1. Start\n\n<div align="right">\n\n**Bold words** and <span style="color:#ff0000">red</span>, ' +
        '<mark style="background-color:#ffff00">marked</mark>\n\n</div>',
    );
  });

  it("reads its list paragraphs as lists", () => {
    const bullet = "·";
    expect(
      md(
        word(
          [
            "<p class=MsoNormal>Before</p>",
            item("l0", 1, bullet, "One"),
            item("l0", 2, "o", "Under one"),
            item("l0", 1, bullet, "Two"),
            "<p class=MsoNormal>Between</p>",
            item("l1", 1, "3.", "Third"),
            item("l1", 1, "4.", "Fourth"),
          ].join("\n"),
        ),
      ),
    ).toBe("Before\n\n- One\n  - Under one\n- Two\n\nBetween\n\n3. Third\n4. Fourth");
  });

  it("reads its lists where the engine took Word's own words out of the paste, as WebKit does", () => {
    const webkit = (left: number, marker: string, text: string) =>
      `<p class="MsoListParagraphCxSpMiddle" style="margin: 0cm 0cm 8pt ${left}pt; color: rgb(0, 0, 0); text-indent: -18pt;"><span style="font-family: Symbol;"><span>${marker}<span style="font-weight: normal; font-size: 7pt; line-height: normal;">  <span class="Apple-converted-space"> </span></span></span></span>${text}<o:p></o:p></p>`;
    expect(
      md(
        `<h2 style="color: rgb(47, 84, 150)">Tools</h2>${webkit(36, "·", "Rake")}${webkit(72, "o", "Small")}${webkit(36, "·", "Spade")}` +
          `<p class="MsoListParagraph" style="margin: 0cm 0cm 8pt 36pt;">Only further in</p>${webkit(36, "1.", "Dig")}${webkit(36, "2.", "Rest")}`,
      ),
    ).toBe("## Tools\n\n- Rake\n  - Small\n- Spade\n\nOnly further in\n\n1. Dig\n2. Rest");
  });

  it("reads Word on the web, one list for each item", () => {
    const li = (level: number, text: string) =>
      `<div class="ListContainerWrapper SCXW1"><ul class="BulletListStyle1 SCXW1" role="list"><li aria-level="${level}" class="OutlineElement SCXW1"><p class="Paragraph SCXW1"><span class="TextRun SCXW1" style="font-weight:bold">${text}</span></p></li></ul></div>`;
    expect(md(li(1, "One") + li(1, "Two"))).toMatch(/^[-*] \*\*One\*\*\n+[-*] \*\*Two\*\*$/);
  });
});

describe("a paste from other places", () => {
  it("leaves a web page's colours and sides, and takes its formatting", () => {
    expect(
      md(
        `<h3 style="color:rgb(1,2,200);text-align:center">Head</h3><p style="background:#eee">A <code>name</code>, <em>so</em><br>next</p>
         <blockquote><p>Said</p></blockquote><hr><pre class="x"><code>a  b\nc</code></pre>`,
      ),
    ).toBe(
      "### Head\n\nA `name`, *so*  \nnext\n\n> Said\n\n---\n\n```\na  b\nc\n```".replace(
        "  \n",
        "\\\n",
      ),
    );
  });

  it("reads a spreadsheet's cells as a table, and elements it doesn't know as what is in them", () => {
    expect(
      md(
        `<google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #ccc;}--></style><table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" data-sheets-root="1"><colgroup><col width="100"/></colgroup><tbody><tr style="height:21px;"><td style="font-weight:bold;">Tool</td><td>Count</td></tr><tr><td>Rake</td><td style="text-align:right;">2</td></tr></tbody></table>`,
      ),
    ).toBe("| Tool | Count |\n| ---- | ----- |\n| Rake | 2     |");
    expect(md("<x-card class='a'><center><font size=2><b>In</b></font></center></x-card>")).toBe(
      "**In**",
    );
  });

  it("reads tags that nobody closed, and cells over several places", () => {
    expect(md("<ul><li>a<li>b<ul><li>c</ul><li>d</ul>")).toBe("- a\n- b\n  - c\n- d");
    expect(
      md("<table><tr><th>a<th>b<th>c<tr><td colspan=2>d<td rowspan=9>e<tr><td>f<td>g</table>"),
    ).toBe("| a   | b   | c   |\n| --- | --- | --- |\n| d   |     | e   |\n| f   | g   |     |");
  });

  it("is only words where there is no formatting, so they are read as Markdown", () => {
    expect(pastedBlocks("")).toBeNull();
    expect(pastedBlocks("<meta charset=utf-8><p>- one</p><p>two</p>")).toBeNull();
    // A code editor's copy: coloured text.
    expect(
      pastedBlocks(
        '<div style="color:#000;white-space:pre;"><div><span style="font-weight:bold"># Title</span></div></div>',
      ),
    ).toBeNull();
    expect(pastedBlocks("<pre><b>x</b></pre>")).toBeNull();
    expect(
      pastedBlocks('<p>a <img src="https://example.org/x.png" alt="A picture"></p>'),
    ).toBeNull();
  });

  it("puts one formatted line among the words it is pasted in", () => {
    const into = { plain: false, cell: false, among: true };
    const slice = pastedSlice(" bold ", { ...into, html: "<b>bold</b>" });
    expect([slice.openStart, slice.openEnd]).toEqual([1, 1]);
    expect(slice.content.child(0).textContent).toBe(" bold ");
    expect(slice.content.child(0).child(1).marks[0].type).toBe(S.marks.strong);
    // Words only, and one line for a cell.
    expect(
      pastedSlice("bold", { ...into, plain: true, html: "<b>bold</b>" }).content.toString(),
    ).toBe('<paragraph("bold")>');
    const cell = pastedSlice("a\nb", {
      ...into,
      cell: true,
      html: "<h1>a</h1><ul><li><b>b</b></ul>",
    });
    expect(cell.content.toString()).toBe('<"a ", strong("b")>');
  });

  it("knows the ways a colour is written", () => {
    expect(cssColour("rgb(204, 0, 0)")).toBe("#cc0000");
    expect(cssColour("rgba(1,2,3,0)")).toBeNull();
    expect(cssColour("rgb(1 2 3 / 50%)")).toBe("#010203");
    expect(cssColour("Red")).toBe("#ff0000");
    expect(cssColour("windowtext")).toBeNull();
    expect(cssColour("constructor")).toBeNull();
    expect(cssColour("url(https://example.org)")).toBeNull();
  });
});

describe("a paste nobody would make", () => {
  // These tests run where there is no page: no DOMParser and no document to ask.
  it("takes no script, address or style with it", () => {
    expect(typeof document).toBe("undefined");
    const out = md(
      docs(
        `<p><b>a</b><script>alert(1)</script><img src=x onerror="alert(1)"><a href="javascript:alert(1)">b</a>` +
          `<a href="java\nscript:alert(1)">c</a><a href="file:///etc/passwd">d</a><svg><a href="https://example.org">e</a></svg>` +
          `<span style="color:red;background:url(https://example.org/x)">f</span>` +
          `<iframe srcdoc="<b>g</b>"></iframe><span style="display:none">h</span></p>`,
      ),
    );
    expect(out).toBe('**a**bcd<span style="color:#ff0000">f</span>');
  });

  it("keeps words that look like tags as words", () => {
    const blocks = pastedBlocks("<p><b>x</b> &lt;u&gt;y&lt;/u&gt; # * [a](b)</p>")!;
    expect(blocks.child(0).textContent).toBe("x <u>y</u> # * [a](b)");
    expect(md("<p><b>x</b> &lt;u&gt;y&lt;/u&gt; # * [a](b)</p>")).toBe(
      "**x** \\<u>y\\</u> # * \\[a](b)",
    );
  });

  it("reads a very deep, wide or long one as words, and soon", () => {
    const started = performance.now();
    expect(pastedBlocks("<div>".repeat(100_000) + "<b>x</b>")).toBeNull();
    expect(pastedBlocks(`<table>${"<tr><td>x".repeat(5_000)}</table>`)).toBeNull();
    expect(pastedBlocks("<b>x</b>".padEnd(9 * 1024 * 1024))).toBeNull();
    pastedBlocks(`<table>${"<tr><td rowspan=1000 colspan=1000>x".repeat(900)}</table>`);
    pastedBlocks("<b>x".repeat(190) + "</i>".repeat(200_000));
    pastedBlocks("<p>a <b>b</b> ".repeat(20_000));
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("makes a document the editor can hold and write, whatever comes", () => {
    const pieces =
      `<p> </p> <b> </b> <i> <u> <s> <sub> <code> <h1> </h1> <h4> <ul> </ul> <ol start=0> </ol> <li> </li> <table> </table> <tr> <td> <th colspan=3> </td> <pre> </pre> <blockquote> </blockquote> <hr> <br> <div style="text-align:center;mso-x:1"> </div> <span style="color:#c00"> <span style="white-space:pre"> </span> <a href="https://example.org/a_(b)"> </a> <input type=checkbox checked> <mark> </mark> <p style="mso-list:l0 level2"> <p style="mso-list:l0 level1"> <span style="mso-list:Ignore">1.</span>`.match(
        /<[^>]+>/g,
      )!;
    const words = [
      "a",
      " ",
      "word ",
      "\n",
      "*",
      "_x_",
      "`",
      "|",
      "#",
      "- ",
      "1. ",
      "&nbsp;",
      "&lt;b&gt;",
      "\t",
    ];
    const bad: string[] = [];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 1500; i++) {
      let html = "";
      for (let k = next(25) + 3; k > 0; k--) {
        html += next(5) < 2 ? words[next(words.length)] : pieces[next(pieces.length)];
      }
      const blocks = pastedBlocks(html);
      if (!blocks) continue;
      const doc = S.nodes.doc.create(null, blocks);
      expect(() => doc.check(), html).not.toThrow();
      if (pastedMarkdown(html) == null) bad.push(html);
    }
    expect(bad).toEqual([]);
  });
});
