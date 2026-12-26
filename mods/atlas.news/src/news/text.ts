// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Turning a publisher's text into plain text. The policy bans the browser's own HTML parser in a mod,
// and the page only ever draws text, so markup is taken out here by scanning. Every loop moves
// forward over the text once: a feed can be megabytes of anything, and no regular expression with a
// choice to go back on is run over it.

/** The names of the characters U+00A0 to U+00FF, in order: a name's place gives its character. */
const LATIN_NAMES = (
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr " +
  "deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest " +
  "Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig " +
  "agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml " +
  "eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
).split(" ");

/** The five names XML itself has. */
export const XML_NAMES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

/** The names HTML text uses in practice. */
const HTML_NAMES: ReadonlyMap<string, string> = new Map([
  ...XML_NAMES,
  ...LATIN_NAMES.map((name, i): [string, string] => [name, String.fromCharCode(0xa0 + i)]),
  ["ndash", "\u2013"],
  ["mdash", "\u2014"],
  ["lsquo", "\u2018"],
  ["rsquo", "\u2019"],
  ["sbquo", "\u201a"],
  ["ldquo", "\u201c"],
  ["rdquo", "\u201d"],
  ["bdquo", "\u201e"],
  ["lsaquo", "\u2039"],
  ["rsaquo", "\u203a"],
  ["hellip", "\u2026"],
  ["bull", "\u2022"],
  ["dagger", "\u2020"],
  ["Dagger", "\u2021"],
  ["permil", "\u2030"],
  ["prime", "\u2032"],
  ["Prime", "\u2033"],
  ["euro", "\u20ac"],
  ["trade", "\u2122"],
  ["minus", "\u2212"],
  ["ne", "\u2260"],
  ["le", "\u2264"],
  ["ge", "\u2265"],
  ["OElig", "\u0152"],
  ["oelig", "\u0153"],
  ["Scaron", "\u0160"],
  ["scaron", "\u0161"],
  ["ensp", "\u2002"],
  ["emsp", "\u2003"],
  ["thinsp", "\u2009"],
  ["zwnj", "\u200c"],
  ["zwj", "\u200d"],
  ["lrm", "\u200e"],
  ["rlm", "\u200f"],
]);

/** What `&#128;` to `&#159;` mean on the web: old pages number their curly quotes this way. */
const WINDOWS_1252 =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/** How far after its "&" an entity's ";" is looked for: room for the longest, "&#x0010FFFF;". */
const ENTITY_REACH = 11;

/** The character `name` (what stands between "&" and ";") means, or undefined for an unknown one. */
function entity(name: string, names: ReadonlyMap<string, string>): string | undefined {
  const number = /^#(?:[xX]([0-9a-fA-F]+)|([0-9]+))$/.exec(name);
  if (!number) return names.get(name);
  const code = number[1] ? parseInt(number[1], 16) : parseInt(number[2], 10);
  if (code >= 0x80 && code <= 0x9f) return WINDOWS_1252[code - 0x80];
  return code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
}

/** `text` with its entities decoded once: "&amp;lt;" is "&lt;", not "<". An unknown one stays as
 *  written. */
export function decodeEntities(text: string, names: ReadonlyMap<string, string>): string {
  let out = "";
  let done = 0;
  let amp = text.indexOf("&");
  while (amp >= 0) {
    const near = text.slice(amp + 1, amp + 1 + ENTITY_REACH);
    const length = near.indexOf(";");
    const char = length < 0 ? undefined : entity(near.slice(0, length), names);
    if (char !== undefined) {
      out += text.slice(done, amp) + char;
      done = amp + length + 2;
    }
    amp = text.indexOf("&", Math.max(done, amp + 1));
  }
  return out + text.slice(done);
}

/** Where the tag whose inside starts at `from` ends: the place of its ">", a quoted one not counted,
 *  or -1 when the text stops first. */
export function tagEnd(text: string, from: number): number {
  let quote = "";
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}

/** Elements whose content is not text for a reader. */
const UNREAD = new Set(["script", "style", "template", "noscript"]);

/** Elements that stand on lines of their own, so the words on either side of their tags are apart. */
const BLOCKS = new Set(
  (
    "address article aside blockquote br caption dd details div dl dt fieldset figcaption figure footer form " +
    "h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul"
  ).split(" "),
);

/** The place of the tag that closes `name`, looking from `from`, or the end of the text. */
function closingTag(html: string, name: string, from: number): number {
  let i = html.indexOf("</", from);
  while (i >= 0 && html.slice(i + 2, i + 2 + name.length).toLowerCase() !== name) {
    i = html.indexOf("</", i + 2);
  }
  return i < 0 ? html.length : i;
}

/** The text of a piece of HTML, for `plain` to tidy. A tag the text stops inside of is dropped. */
export function htmlToText(html: string): string {
  const parts: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    parts.push(html.slice(i, lt));
    const next = html.charAt(lt + 1);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 2);
      i = end < 0 ? html.length : end + 3;
    } else if (/[a-z/]/i.test(next)) {
      const end = tagEnd(html, lt + 1);
      if (end < 0) return decodeEntities(parts.join(""), HTML_NAMES);
      const from = next === "/" ? lt + 2 : lt + 1;
      // Longer than any name looked for, so the start of a longer one is never mistaken for one.
      const name = /^[a-z0-9]*/i.exec(html.slice(from, from + 12))?.[0].toLowerCase() ?? "";
      if (BLOCKS.has(name)) parts.push(" ");
      i = next !== "/" && UNREAD.has(name) ? closingTag(html, name, end + 1) : end + 1;
    } else if (next === "!" || next === "?") {
      const end = html.indexOf(">", lt + 2);
      i = end < 0 ? html.length : end + 1;
    } else {
      parts.push("<");
      i = lt + 1;
    }
  }
  parts.push(html.slice(i));
  return decodeEntities(parts.join(""), HTML_NAMES);
}

/** Characters a reader can't see that could still change what they see, or say something only an AI
 *  model reads: controls (tabs and line ends aside, which are spaces), the marks that turn text's
 *  direction round, halves of characters, marks of no width, and the hidden copies of ASCII from
 *  U+E0000 (without those the flags of England, Scotland and Wales are plain black). */
const UNSEEN =
  /(?![\t\n\v\f\r\u0085])[\p{Cc}\p{Cs}\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;

/** One line of ordinary text. The joiners U+200C and U+200D stay: emoji and Indian scripts are
 *  written with them. */
export function plain(text: string): string {
  return text
    .replace(UNSEEN, "")
    .replace(/[\s\u0085]+/g, " ")
    .trim();
}

/** `text` in at most `most` characters: whole, or its first words and "…". */
export function clip(text: string, most: number): string {
  if (text.length <= most) return text;
  const room = most - 1;
  let end = text.lastIndexOf(" ", room);
  // One very long word, or a script written without spaces: cut inside it, but not inside a character.
  if (end < room / 2) {
    end = room;
    if (/[\ud800-\udbff]/.test(text.charAt(end - 1))) end--;
  }
  return text.slice(0, end).replace(/[\s,;:.]+$/, "") + "\u2026";
}
