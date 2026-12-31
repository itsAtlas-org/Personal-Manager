// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every screen is written anew as text whenever something changes. This puts the difference on the page and
// leaves the rest alone, so that a field keeps its keyboard, a list its place and a switch its movement.

/** What an element is known by among its neighbours. A slot is filled by its own module, not from the text. */
const keyOf = (e) =>
  e.dataset?.slot
    ? `slot ${e.dataset.slot} ${e.dataset.id ?? ""}`
    : e.dataset?.key || e.id || e.dataset?.mail || "";
const alike = (a, b) =>
  a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);

function change(a, b) {
  if (a.nodeType !== 1) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
    return;
  }
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of b.attributes)
    if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  if (a.localName === "input") {
    if (a.type === "checkbox") a.checked = b.checked;
    else if (a.value !== b.value) a.value = b.value;
  } else if (a.localName === "textarea") {
    if (a.value !== b.value) a.value = b.value;
  } else if (!a.dataset.slot) children(a, b);
}

function children(a, b) {
  const named = new Map();
  for (const x of a.childNodes) if (keyOf(x)) named.set(keyOf(x), x);
  let at = a.firstChild;
  for (const want of [...b.childNodes]) {
    const key = keyOf(want);
    const have = key ? named.get(key) : at;
    if (have && alike(have, want)) {
      if (have !== at) a.insertBefore(have, at);
      else at = at.nextSibling;
      change(have, want);
    } else a.insertBefore(want, at);
  }
  while (at) {
    const next = at.nextSibling;
    at.remove();
    at = next;
  }
}

/** Make what is in `host` look like `html`. */
export function morph(host, html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  children(host, t.content);
}
