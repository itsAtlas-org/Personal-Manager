// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mail as its sender made it, on white paper. Rust made a tree of it with everything left out that isn't
// on its lists (src-tauri/src/mail/page.rs). It is drawn here element by element, never as HTML, inside a
// shadow root, so that a mail can't change how PM looks. The lists below are the second lock, the same as
// the desktop's (src/lib/mailPage.ts): what this file doesn't know is not drawn.

import { call, phone, why } from "./engine.js";
import { app } from "./store.js";

const TAGS = new Set(
  "a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn dir div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s samp section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr".split(
    " ",
  ),
);
const ATTRS = new Set(
  "align alt bgcolor border cellpadding cellspacing class color colspan dir face height id lang nowrap rowspan size start title type valign width".split(
    " ",
  ),
);
export const linkOf = (to) => (to && /^(https?:\/\/|mailto:)/i.test(to) ? to : null);

const PAPER = `
.paper { color: #1f2328; background: #fff; padding: 14px 16px 18px; font: 16px/1.5 system-ui, sans-serif;
  overflow-wrap: break-word; color-scheme: light; box-sizing: border-box; min-width: 100%; }
.paper.plain { white-space: pre-wrap; }
a { color: #0b57d0; }
:where(img) { max-width: 100%; }
:where(img[src]:not(td img)) { height: auto; }
:where(td img) { max-width: 700px; }
img:not([src]) { background: #f1f3f4; outline: 1px dashed #c4c7c5; outline-offset: -1px; font-size: 12px; color: #5f6368; }
img:not([src])[width] { contain: inline-size; }
blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 2px solid #d0d7de; }
pre { white-space: pre-wrap; }
table { font-size: inherit; }`;
/** The smallest a wide mail is made to fit. Below that it scrolls sideways. */
const SMALLEST = 0.5;

function draw(nodes, pictures, into) {
  for (const node of nodes) {
    if (typeof node === "string") {
      into.append(node);
      continue;
    }
    if (!TAGS.has(node.tag) || (node.tag === "img" && node.picture === undefined)) continue;
    const it = document.createElement(node.tag);
    for (const [name, value] of node.attrs ?? []) {
      if (ATTRS.has(name)) it.setAttribute(name, value);
      const to = name === "href" && node.tag === "a" ? linkOf(value) : null;
      if (to) it.setAttribute("href", to);
    }
    for (const [name, value] of node.style ?? []) it.style.setProperty(name, value);
    if (node.tag === "img") {
      pictures.has(node.picture) || pictures.set(node.picture, []);
      pictures.get(node.picture).push(it);
    }
    if (node.inside) draw(node.inside, pictures, it);
    into.append(it);
  }
}

/** Whose site a link goes to, or a mail address is at ("mailto:" in front of it), as on the desktop. */
export function siteOf(to) {
  const at = /^mailto:([^?]*)/i.exec(to)?.[1];
  try {
    return new URL(at ? `https://${at.slice(at.lastIndexOf("@") + 1)}` : to).hostname
      .replace(/^www\./, "")
      .toLowerCase();
  } catch {
    return "";
  }
}
/** Where a link goes, when its words name another web address. */
function elsewhere(words, to) {
  const said = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/?#:]\S*)?$/i.exec(words.trim());
  if (!said || /^mailto:/i.test(to)) return "";
  const goes = siteOf(to);
  const name = said[1].replace(/^www\./i, "").toLowerCase();
  return goes === name || goes.endsWith(`.${name}`) ? "" : goes;
}
/** Open a link of a mail. `like` are the sites in it that look like another, each with that one. A finger
 *  has no way to look before it presses, so PM asks here where the desktop shows the address. */
export function follow(to, words = "", like = {}) {
  const other = elsewhere(words, to);
  const site = siteOf(to);
  const real = like[site];
  const open = () => phone("open", { url: to }).catch((e) => app.say(why(e), { icon: "x" }));
  if (/^mailto:/i.test(to)) return app.press(`!mailto:${to.slice(7).split("?")[0]}`);
  if (real) app.say(`${site} looks like ${real}, but isn’t`, { act: "Open", then: open });
  else if (other) app.say(`This goes to ${other}, not where it says`, { act: "Open", then: open });
  else open();
}

const ADDRESS = /https?:\/\/[^\s<>"“”]+/gi;
/** Plain words, with the web addresses in them as links. */
function wordsInto(text, into) {
  let from = 0;
  for (const hit of text.matchAll(ADDRESS)) {
    let href = hit[0].replace(/[.,;:!?'’]+$/, "");
    if (href.endsWith(")") && !href.includes("(")) href = href.slice(0, -1);
    into.append(text.slice(from, hit.index));
    const a = document.createElement("a");
    a.href = href;
    a.textContent = href;
    into.append(a);
    from = hit.index + href.length;
  }
  into.append(text.slice(from));
}

/** The mail `id`, drawn. `look` is what `mail_page` gave, or null for one that is only words. Gives back the
 *  element, and how to fetch its pictures from the web. */
export function paper(id, look, text) {
  const box = document.createElement("div");
  box.className = "paperbox";
  const root = box.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = PAPER;
  const page = document.createElement("div");
  page.className = look ? "paper" : "paper plain";
  root.append(style);
  const pictures = new Map();
  if (look) {
    if (look.sheet) {
      const own = document.createElement("style");
      own.textContent = look.sheet;
      root.append(own);
    }
    draw(look.nodes, pictures, page);
  } else wordsInto(text || "(No words)", page);
  root.append(page);
  const fit = () => {
    page.style.zoom = "1";
    const [there, needs] = [box.clientWidth, box.scrollWidth];
    if (there > 0 && needs > there + 1) page.style.zoom = String(Math.max(SMALLEST, there / needs));
  };
  const put = (number, src) => {
    for (const img of pictures.get(+number) ?? []) {
      img.addEventListener("load", soon, { once: true });
      img.src = src;
    }
  };
  let timer;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(fit, 60);
  };
  for (const [number, src] of Object.entries(look?.pictures ?? {})) put(number, src);
  let wide = 0;
  new ResizeObserver(() => {
    if (box.clientWidth !== wide) {
      wide = box.clientWidth;
      fit();
    }
  }).observe(box);
  page.addEventListener("click", (e) => {
    const a = e.target.closest("a");
    if (!a) return;
    // Nothing in a mail moves PM's own page.
    e.preventDefault();
    const to = linkOf(a.getAttribute("href"));
    if (to) follow(to, a.textContent, it.like);
  });
  const web = async () => {
    const left = [...(look?.on_the_web ?? [])];
    const hand = async () => {
      while (left.length) {
        const number = left.shift();
        const src = await call("mail_web_picture", { id, number }).catch(() => null);
        if (src) put(number, src);
      }
    };
    await Promise.all([hand(), hand(), hand(), hand()]);
  };
  // Whose sites its links go to, each once, and those of them that look like another once PM has said so.
  const links = [...page.querySelectorAll("a[href]")].map((a) => siteOf(a.getAttribute("href")));
  const it = { box, web, sites: [...new Set(links)].filter(Boolean), like: {} };
  return it;
}
