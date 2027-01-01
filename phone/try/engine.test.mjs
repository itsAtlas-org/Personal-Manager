// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every request the page makes must be one PM's engine has, with the arguments it reads.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "node:test";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const files = (dir, end) =>
  readdirSync(at(dir), { recursive: true })
    .filter((f) => f.endsWith(end))
    .map((f) => readFileSync(join(at(dir), f), "utf8"));

/** The text up to the bracket that closes the one at `from`. */
function inside(text, from) {
  let deep = 0;
  for (let i = from; i < text.length; i++) {
    if ("([{<".includes(text[i])) deep++;
    else if (")]}".includes(text[i]) || (text[i] === ">" && !"-=".includes(text[i - 1]))) deep--;
    if (!deep) return text.slice(from + 1, i);
  }
  throw new Error("never closed");
}
/** Split at the commas that stand in no bracket. */
function parts(text) {
  const out = [""];
  let deep = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ("([{<".includes(c)) deep++;
    else if (")]}".includes(c) || (c === ">" && !"-=".includes(text[i - 1]))) deep--;
    if (c === "," && !deep) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}
const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const OWN = /^(tauri::)?(State|AppHandle|Window|WebviewWindow|Webview|ipc::)|\bAppHandle\b/;

const engine = new Map();
for (const text of files("../../src-tauri/src", ".rs"))
  for (const m of text.matchAll(
    /#\[tauri::command[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:\/\/[^\n]*\n\s*)*pub(?:\([a-z]+\))? (?:async )?fn (\w+)(<[^(]*>)?\(/g,
  )) {
    const list = parts(inside(text, m.index + m[0].length - 1).replace(/\/\/[^\n]*/g, ""));
    engine.set(
      m[1],
      list
        .map((s) => /^(?:mut )?(\w+)\s*:\s*([\s\S]*)$/.exec(s))
        .filter((x) => x && !OWN.test(x[2]))
        .map(([, name, type]) => ({ name: camel(name), must: !type.startsWith("Option<") })),
    );
  }
const listed = readFileSync(at("../../src-tauri/src/lib.rs"), "utf8");

it("asks the engine only for what it has", () => {
  const wrong = [];
  let seen = 0;
  for (const text of files("../ui", ".js"))
    for (const m of text.matchAll(/\b(?:call|asking)\(\s*["'](\w+)["']/g)) {
      seen++;
      const [, args = "{}"] = parts(inside(text, text.indexOf("(", m.index)));
      const takes = engine.get(m[1]);
      if (!takes) {
        wrong.push(`${m[1]}: no such command`);
        continue;
      }
      if (!new RegExp(`::${m[1]}\\b`).test(listed)) wrong.push(`${m[1]}: not listed in lib.rs`);
      const gives = parts(args.slice(1, -1));
      const open = gives.some((s) => s.startsWith("..."));
      const names = gives.filter((s) => !s.startsWith("...")).map((s) => /^\w+/.exec(s)[0]);
      for (const n of names)
        if (!takes.some((x) => x.name === n)) wrong.push(`${m[1]}: doesn't read ${n}`);
      for (const x of takes)
        if (x.must && !open && !names.includes(x.name)) wrong.push(`${m[1]}: needs ${x.name}`);
    }
  assert.ok(seen > 40);
  assert.deepEqual(wrong, []);
});

it("asks Android only for what it answers", () => {
  const listed = readFileSync(at("../../src-tauri/src/phone/ask.rs"), "utf8");
  const asks = new Set(
    [.../const ASKS[^=]*=\s*\[([^\]]*)\]/.exec(listed)[1].matchAll(/"(\w+)"/g)].map((m) => m[1]),
  );
  const kotlin = readFileSync(
    at("../src-tauri/gen/android/app/src/main/java/org/itsatlas/pm/PhonePlugin.kt"),
    "utf8",
  );
  const answers = new Set([...kotlin.matchAll(/@Command\s+fun (\w+)\(/g)].map((m) => m[1]));
  const used = new Set(
    files("../ui", ".js").flatMap((s) => [...s.matchAll(/\bphone\(\s*"(\w+)"/g)].map((m) => m[1])),
  );
  assert.ok(used.size > 15);
  assert.deepEqual(
    [...used].filter((x) => !asks.has(x)),
    [],
  );
  assert.deepEqual(
    [...asks].filter((x) => !answers.has(x)),
    [],
  );
});
