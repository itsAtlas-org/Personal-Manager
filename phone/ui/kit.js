// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The small things every tab uses.

export const $ = (q, from = document) => from.querySelector(q);

/** An element from HTML that holds no words from outside: those go in with `textContent`. */
export function el(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

const PATHS = {
  calendar:
    '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 2.8V7M16 2.8V7"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.6 7 8.4 6.2L20.4 7"/>',
  notes: '<path d="M5 3.5h14v11l-6 6H5z"/><path d="M19 14.5h-6v6M8.5 8h7M8.5 11.5h4"/>',
  trial: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  mic: '<rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 11.5a7 7 0 0 0 14 0M12 18.5V22"/>',
  back: '<path d="m14.5 6-6 6 6 6"/>',
  archive:
    '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1"/><path d="M5 9v9.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5V9M12 12v4.5m-2.2-2 2.2 2.2 2.2-2.2"/>',
  folder:
    '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  bin: '<path d="M5 7h14M9.500 7V4.500h5V7M7 7l.8 13h8.400L17 7"/>',
};
export const icon = (name, size = 24) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;

/** The same made-up things at every start. */
export function dice(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let hiding;
/** Say something for a moment, with one thing to press if `label` is given. */
export function toast(text, label, act) {
  const box = $("#toast");
  box.replaceChildren(Object.assign(document.createElement("span"), { textContent: text }));
  if (label) {
    const b = Object.assign(document.createElement("button"), { textContent: label });
    b.onclick = () => {
      box.classList.remove("on");
      act();
    };
    box.append(b);
  }
  box.classList.add("on");
  clearTimeout(hiding);
  hiding = setTimeout(() => box.classList.remove("on"), 5000);
}

export const buzz = (ms = 12) => navigator.vibrate?.(ms);

// A layer over the tabs (a mail, a sheet). Android's back gesture closes it, through the page's history.
const layers = [];
export function open(node, kind = "page") {
  const over = $("#over");
  const wrap = document.createElement("div");
  wrap.className = `layer ${kind}`;
  if (kind === "sheet") {
    const shade = el('<button class="shade" aria-label="Close"></button>');
    shade.onclick = close;
    wrap.append(shade);
  }
  wrap.append(node);
  over.append(wrap);
  requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add("on")));
  layers.push(wrap);
  history.pushState({ layer: layers.length }, "");
}
export function close() {
  if (layers.length) history.back();
}
addEventListener("popstate", () => {
  const top = layers.pop();
  if (!top) return;
  top.classList.remove("on");
  document.activeElement?.blur?.();
  setTimeout(() => top.remove(), 260);
});

const core = window.__TAURI__?.core;
/** Ask the phone for something (src/lib.rs). `hear` gets what comes back over time. */
export async function phone(ask, args = {}, hear) {
  if (!core) throw "This only works in the app on a phone.";
  let channel;
  if (hear) {
    channel = new core.Channel();
    channel.onmessage = hear;
  }
  return core.invoke("phone", { ask, args, channel });
}

export function keep(name, value) {
  localStorage.setItem(name, JSON.stringify(value));
}
export function kept(name, otherwise) {
  try {
    return JSON.parse(localStorage.getItem(name)) ?? otherwise;
  } catch {
    return otherwise;
  }
}
