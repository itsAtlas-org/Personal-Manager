// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Quick notes, spoken with the phone's own recognition, and a small test of it: the same sentence said to
// PM and said to the keyboard, with the words that came out wrong.

import { $, buzz, el, icon, keep, kept, phone, toast } from "./kit.js";

const SAY = [
  "Remind me to call the dentist on Thursday and ask whether the ten o'clock is still free",
  "Idea for the spring fair, a table where people swap books and write one line about why",
  "Buy oat milk, two lemons, a light bulb for the hall and something nice for Priya",
];
/** What Android's error numbers mean, as far as a person can do something about them. */
const WRONG = {
  1: "The phone wanted the network for this and had none.",
  2: "The phone wanted the network for this and had none.",
  3: "The microphone couldn't be used. Another app may be using it.",
  6: "PM heard nothing. Speak soon after pressing.",
  7: "PM heard you, but couldn't make out words.",
  8: "The phone's recognition is busy. Try again in a moment.",
  9: "PM may not use the microphone.",
  11: "The phone's recognition stopped by itself. Try once more.",
  12: "The phone doesn't know this language.",
  13: "The phone still has to fetch this language. Try again in a few minutes, on Wi-Fi.",
};

const plain = (t) =>
  t
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\b10\b/g, "ten")
    .replace(/\b2\b/g, "two")
    .replace(/\boclock\b/g, "")
    .replace(/00\b/g, "")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** How many words would have to change to turn what was heard into what was said. */
export function wrongWords(said, heard) {
  const [a, b] = [plain(said), plain(heard)];
  let line = b.map((_, j) => j + 1);
  let corner = 0;
  for (let i = 0; i < a.length; i++) {
    corner = i;
    let before = i + 1;
    for (let j = 0; j < b.length; j++) {
      const cost = Math.min(line[j] + 1, before + 1, corner + (a[i] === b[j] ? 0 : 1));
      corner = line[j];
      line[j] = before = cost;
    }
  }
  return b.length ? line.at(-1) : a.length;
}

let listening = null;
async function listen(button, words, done) {
  if (listening) return void phone("quiet").catch(() => {});
  const label = $("span", button);
  const idle = label.textContent;
  const state = (listening = { from: 0, first: null, text: "" });
  const stop = () => {
    listening = null;
    button.classList.remove("on");
    label.textContent = idle;
  };
  button.classList.add("on");
  label.textContent = "Starting";
  try {
    await phone("speak", { language: navigator.language || "en-GB" }, (e) => {
      if (listening !== state) return;
      if (e.kind === "ready") {
        buzz();
        label.textContent = "Listening. Press to stop";
      } else if (e.kind === "begin") state.from = performance.now();
      else if (e.kind === "partial" && e.text) {
        state.first ??= Math.round(performance.now() - state.from);
        words(e.text);
      } else if (e.kind === "fetching") toast("The phone is fetching this language");
      else if (e.kind === "final") {
        stop();
        words(e.text);
        done(e.text, state.first);
      } else if (e.kind === "error") {
        stop();
        toast(WRONG[e.code] ?? `The phone's recognition stopped (${e.code}).`);
      }
    });
  } catch (e) {
    stop();
    toast(String(e));
  }
}

export function notes(tab) {
  const mine = kept("notes", []);
  tab.innerHTML = `<header class="head"><h1>Notes</h1></header><div class="scroll"><div class="pad">
    <section><textarea class="field" rows="4" placeholder="Speak or type a note" aria-label="Note"></textarea>
      <button class="hear" data-note>${icon("mic")}<span>Speak a note</span></button>
      <button class="press" data-keep>Save the note</button><div data-list></div></section>
    <section><h2>Which hears you better?</h2>
      <p class="dim">Say this sentence to PM. Then press in the box and say it with your keyboard's own microphone.</p>
      <p class="card" data-say></p>
      <button class="hear" data-test>${icon("mic")}<span>Say it to PM</span></button>
      <p class="card" data-heard hidden></p>
      <textarea class="field" rows="3" placeholder="Say it with the keyboard here" aria-label="With the keyboard"></textarea>
      <div class="pair"><button class="press" data-count>Count the wrong words</button><button class="press" data-next>Next sentence</button></div>
      <p class="card" data-score hidden></p></section></div></div>`;
  const [box, typed] = tab.querySelectorAll("textarea");
  const show = () => {
    const list = $("[data-list]", tab);
    list.replaceChildren(
      ...mine.map((n, i) => {
        const card = el(
          `<div class="card"><button class="icon" style="float:right;margin:-8px -8px 0 0" aria-label="Delete">${icon("bin", 20)}</button></div>`,
        );
        card.append(n);
        $("button", card).onclick = () => {
          const [gone] = mine.splice(i, 1);
          keep("notes", mine);
          show();
          toast("Note deleted", "Undo", () => {
            mine.splice(i, 0, gone);
            keep("notes", mine);
            show();
          });
        };
        return card;
      }),
    );
  };
  show();
  $("[data-note]", tab).onclick = (ev) => {
    const before = box.value ? `${box.value.trim()} ` : "";
    listen(
      ev.currentTarget,
      (t) => (box.value = before + t),
      () => {},
    );
  };
  $("[data-keep]", tab).onclick = () => {
    if (!box.value.trim()) return toast("Speak or type something first");
    mine.unshift(box.value.trim());
    keep("notes", mine);
    box.value = "";
    show();
  };

  let n = 0;
  let heard = null;
  const say = $("[data-say]", tab);
  const heardBox = $("[data-heard]", tab);
  const score = $("[data-score]", tab);
  const ask = () => {
    say.textContent = SAY[n % SAY.length];
    heard = null;
    typed.value = "";
    heardBox.hidden = score.hidden = true;
  };
  ask();
  $("[data-next]", tab).onclick = () => {
    n++;
    ask();
  };
  $("[data-test]", tab).onclick = (ev) =>
    listen(
      ev.currentTarget,
      (t) => {
        heardBox.hidden = false;
        heardBox.textContent = t;
      },
      (text, first) => (heard = { text, first }),
    );
  $("[data-count]", tab).onclick = () => {
    if (!heard || !typed.value.trim()) return toast("Say it both ways first");
    const said = SAY[n % SAY.length];
    const result = {
      sentence: (n % SAY.length) + 1,
      words: plain(said).length,
      pm: wrongWords(said, heard.text),
      keyboard: wrongWords(said, typed.value),
      first: heard.first,
    };
    const all = kept("speech", []);
    all.push(result);
    keep("speech", all);
    score.hidden = false;
    score.textContent = `Wrong words out of ${result.words}: PM ${result.pm}, keyboard ${result.keyboard}.${
      result.first === null
        ? ""
        : ` PM showed its first words after ${(result.first / 1000).toFixed(1)} s.`
    }`;
  };
}
