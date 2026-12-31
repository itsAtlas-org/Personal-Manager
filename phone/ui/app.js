// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { $, el, icon } from "./kit.js";
import { calendar } from "./calendar.js";
import { inbox } from "./mail.js";
import { notes } from "./notes.js";
import { trial } from "./trial.js";

const TABS = [
  ["calendar", "Calendar", calendar],
  ["mail", "Mail", inbox],
  ["notes", "Notes", notes],
  ["trial", "Trial", trial],
];
const made = new Set();

function show(id) {
  for (const [name, , make] of TABS) {
    const tab = $(`#${name}`);
    tab.hidden = name !== id;
    const button = $(`#bar [data-tab="${name}"]`);
    if (name === id) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
    if (name === id && !made.has(name)) {
      made.add(name);
      make(tab);
    }
  }
  $(`#${id}`).dispatchEvent(new Event("shown"));
}

for (const [id, name] of TABS) {
  const b = el(`<button data-tab="${id}">${icon(id)}<span>${name}</span></button>`);
  b.onclick = () => show(id);
  $("#bar").append(b);
}
show("calendar");
