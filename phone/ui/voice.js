// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings, Security, "Only my voice": PM learns the person's voice from six sentences they read aloud, and can
// tell then whose voice a note is in (src-tauri/src/phone/voice.rs). What comes of that is in notes.js.
import { btn, d, esc, full, ib, inkOn, p, rgba, scr, sp } from "./look.js";
import { DO, M, V, h2, setRow, top } from "./parts.js";
import { S, app } from "./store.js";
import { asking, call, phone, why } from "./engine.js";
import { linkedWith, loadLink } from "./link.js";
import { WAVE, heardLevel } from "./wave.js";

/** The same as on the computer. The engine counts them too (`pm_voiceprint::SENTENCES`). */
const SENTENCES = [
  "The old harbour wakes up slowly, with gulls above the boats and coffee on the quay.",
  "My neighbour fixed the garden gate on Thursday, just before the heavy rain came down.",
  "We could take the early train, share a table, and be there in good time for lunch.",
  "Nobody noticed the small blue light until somebody asked about the strange noise.",
  "She kept five jars of ginger, a box of matches and a very good torch in the cellar.",
  "If the weather holds, I would rather walk home along the river than wait for the bus.",
];

/** Whether it can be had here: Android's recogniser has to take the sound from PM. */
export const knowsVoices = () => !!(S.phone.speech && S.phone.own);
export const voiceWords = () =>
  S.voice?.onlyMe
    ? "On. PM tells your spoken notes from somebody else’s"
    : "Off. PM can learn your voice, and then your own notes needn’t wait";

/** How far a download is, asked again for as long as there is one and somebody looks. */
let looking;
export async function loadVoice() {
  clearTimeout(looking);
  try {
    S.voice = await call("voice_status");
  } catch (e) {
    return app.say(why(e), { icon: "x" });
  }
  if (S.voice.job && S.scr === "Voice") looking = setTimeout(loadVoice, 500);
  app.draw();
}
/** Do something that gives back how it stands. */
async function change(what) {
  S.sheet = null;
  try {
    S.voice = await what();
  } catch (e) {
    app.say(why(e), { icon: "x" });
  }
  return loadVoice();
}

/** The same for what the two devices know together. */
async function link(what) {
  try {
    await what();
  } catch (e) {
    app.say(why(e), { icon: "x" });
  }
  await loadLink();
  return loadVoice();
}

// --- the lesson --------------------------------------------------------------------------------------------

/** Nothing of a lesson outlives it. */
export function endLesson() {
  if (!S.lesson) return;
  S.lesson = null;
  phone("hush").catch(() => {});
  call("end_learning_voice").catch(() => {});
}
function over(said, o) {
  S.lesson = null;
  if (S.scr === "Lesson") app.put(app.back());
  app.say(said, o);
  loadVoice();
}
/** Listen to the sentence that is on the screen. */
async function hear(x) {
  Object.assign(x, { now: "opening", take: 0, note: "" });
  app.draw();
  const say = (e) => {
    if (S.lesson !== x) return;
    if (e.kind === "error") return went(x);
    heardLevel((e.code / 10 + 2) / 10);
    // The microphone is open with its first sound, and not before the person has allowed it.
    if (x.now !== "opening") return;
    x.now = "listening";
    app.draw();
  };
  try {
    const { take } = await phone("read", {}, say);
    x.take = take;
  } catch (e) {
    if (S.lesson === x) over(why(e), { icon: "x" });
  }
}
/** It was read. */
async function went(x) {
  x.now = "working";
  app.draw();
  let read = null;
  try {
    await phone("quiet");
    read = await call("phone_voice_read", { take: x.take });
  } catch (e) {
    x.note = why(e);
  }
  if (S.lesson !== x) return;
  if (read === "learned") return over("PM knows your voice now");
  if (read === "mixed")
    return over("These didn’t all sound like one person. Begin again, where it is quiet", {
      icon: "x",
    });
  if (read === "next") {
    x.at++;
    x.again = false;
    return hear(x);
  }
  if (!read && !x.note) return over("PM stopped listening. Begin again", { icon: "x" });
  if (read === "short") x.note = "PM heard too little of that. Once more, a little louder.";
  Object.assign(x, { now: "ready", again: true });
  app.draw();
}

Object.assign(DO, {
  voiceget: () => change(() => call("phone_voice_get")),
  voicestop: () => change(() => call("stop_voice")),
  onlyme: () => change(() => asking("set_only_my_voice", { on: !S.voice.onlyMe })),
  voicegrow: () => change(() => call("set_voice_learning", { on: !S.voice.learns })),
  voiceshare: () => link(() => asking("linked_shares_voice", { on: !S.link.shares_voice })),
  voicetake: () => link(() => asking("linked_voice_offered", { take: true })),
  voicenot: () => link(() => call("linked_voice_offered", { take: false })),
  voiceforget: () => change(() => asking("forget_my_voice")),
  voiceremove: () => change(() => asking("remove_own_voice")),
  async lesson() {
    await asking("phone_voice_learn");
    if (app.locked()) return;
    S.lesson = { at: 0, now: "ready", take: 0, note: "", again: false };
    return app.leave("Lesson");
  },
  readon() {
    const x = S.lesson;
    if (x?.now === "ready") hear(x);
    else if (x?.now === "listening" && x.take) went(x);
  },
});

V.Lesson = (L, S) => {
  const t = L.t,
    ink = t.hot_ink,
    x = S.lesson ?? { at: 0 },
    last = x.at === SENTENCES.length - 1;
  const what =
    x.now === "ready"
      ? x.again
        ? "Read it again"
        : "Start reading"
      : x.now === "listening"
        ? last
          ? "Done"
          : "Next sentence"
        : "One moment…";
  return d(
    `position: relative; width: 100%; height: 100%; overflow: hidden; display: flex; flex-direction: column; box-sizing: border-box; padding: 8px 0 26px; background: ${t.hot}; color: ${ink}; font-family: ${t.ui}; font-size: 16px; line-height: 1.4`,
    d(
      "flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 12px 0 26px",
      sp("font-weight: 600", `Sentence ${x.at + 1} of ${SENTENCES.length}`) +
        ib(L, "back", "x", "Stop", { c: ink }),
    ) +
      scr(
        "padding: 20px 28px 0",
        `<h1 aria-live="polite" style="margin: 0; font-family: ${t.head}; font-size: 30px; line-height: 1.25; font-weight: 600; letter-spacing: -0.01em; text-wrap: pretty">${SENTENCES[x.at]}</h1>` +
          p(
            "margin-top: 18px",
            esc(x.note || "") ||
              (x.at || x.now !== "ready"
                ? ""
                : "Read each sentence aloud, the way you usually speak. It should be quiet, and only you should be heard."),
          ),
      ) +
      `<div aria-hidden="true" style="flex: none; display: flex; justify-content: center; ${x.now === "listening" ? "" : "visibility: hidden"}"><canvas data-slot="wave" data-ink="${ink}" data-round="1" style="width: ${WAVE.w}px; height: ${WAVE.h}px"></canvas></div>` +
      d(
        "flex: none; margin-top: 26px; padding: 0 26px",
        btn(L, "!readon", what, {
          h: 60,
          fs: 18,
          s: `width: 100%; background: ${x.now === "listening" || x.now === "ready" ? ink : rgba(ink, 0.3)}; color: ${t.hot}`,
        }),
      ),
  );
};

// --- the settings ------------------------------------------------------------------------------------------

const MB = (bytes) => Math.round(bytes / 1048576);
function model(L, v) {
  const t = L.t;
  const job = v.job?.model === v.ownVoice.id ? v.job : null;
  if (job?.kind === "install") {
    const of = job.of || v.ownVoice.bytes;
    return (
      p("font-weight: 600", `Downloading, ${MB(job.here)} of ${MB(of)} MB`) +
      d(
        `margin: 10px 0 12px; height: 8px; border-radius: 9px; overflow: hidden; background: ${t.faint}`,
        d(
          `height: 100%; width: ${Math.min(100, (job.here / of) * 100)}%; background: ${t.accent}`,
          "",
        ),
      ) +
      btn(L, "!voicestop", "Stop", { k: "sec", h: 48 })
    );
  }
  if (v.ownVoice.whole) return "";
  return (
    btn(L, "!voiceget", `Download, ${MB(v.ownVoice.bytes)} MB`, {
      i: "down",
      h: 52,
      s: "width: 100%",
    }) +
    p(
      `margin-top: 10px; font-size: 14px; color: ${t.ink3}`,
      "A small model that makes numbers of a voice. It runs on this phone and sends nothing anywhere. It comes from Hugging Face, once.",
    )
  );
}
const onOff = (go, name, on) =>
  `<input class="sw" type="checkbox" role="switch" data-go="!${go}" aria-label="${name}"${on ? " checked" : ""}>`;
/** What PM learns later, and the other device. */
function more(L, v) {
  const other = linkedWith(),
    k = S.link,
    n = v.learned;
  return (
    (v.knowsVoice
      ? setRow(
          L,
          "spark",
          "Keep learning",
          "From what you say while PM is open, when it is surely you. " +
            (n
              ? `So far from ${n === 1 ? "one thing" : `${n} things`} you said`
              : "So it knows you better where it’s loud"),
          null,
          onOff("voicegrow", "Keep learning", v.learns),
        )
      : "") +
    (other && (v.knowsVoice || v.ownVoice.whole || k.shares_voice)
      ? setRow(
          L,
          "laptop",
          "One voice for both",
          k.shares_voice
            ? `${esc(other)} gets what this phone has learned, and the other way round, if it is on there too`
            : `So you read the sentences only once. Turn it on here and on ${esc(other)}`,
          null,
          onOff("voiceshare", "One voice for both", k.shares_voice),
        )
      : "") +
    (k?.voice_offered != null
      ? d(
          `margin: 14px 0 0; padding: 12px 15px; border-radius: ${L.r14}; background: ${L.t.accent_soft}; color: ${L.t.accent_text}`,
          p(
            "",
            `The sentences were read again on ${esc(k.voice_offered || "your computer")}. Shall this phone know that voice from now on?`,
          ) +
            d(
              "margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px 18px",
              btn(L, "!voicetake", "Yes, that was me", { h: 44 }) +
                btn(L, "!voicenot", "No, keep this one", {
                  k: "quiet",
                  h: 44,
                  px: 0,
                  s: "color: inherit",
                }),
            ),
        )
      : "")
  );
}
V.Voice = (L, S) => {
  const t = L.t,
    v = S.voice;
  const small = (s) => p(`margin-top: 10px; font-size: 14px; color: ${t.ink3}`, s);
  const can = v && v.ownVoice.whole && v.knowsVoice;
  const wrong =
    v &&
    (v.troubleWith === v.ownVoice.id
      ? v.trouble
      : v.onlyMe && !can
        ? "PM can’t tell whose voice it hears any more, so it doesn’t listen while it is open."
        : "");
  return full(
    L,
    top(L, "Only my voice") +
      scr(
        "padding: 0 16px 24px",
        p(
          "margin: 2px 0 16px",
          "Whoever holds your phone can speak a note without unlocking PM, so such notes wait until you say that they are yours. Once PM knows your voice, what you surely said yourself is on the Pinboard as soon as you unlock PM. Everything else still waits.",
        ) +
          (wrong
            ? `<p role="alert" style="margin: 0 0 14px; font-weight: 600; color: ${t.st_due}">${esc(wrong)}</p>`
            : "") +
          (!v
            ? ""
            : (can || v.onlyMe
                ? setRow(
                    L,
                    "mic",
                    "Only my voice",
                    "While PM is open it asks you about what clearly sounds like somebody else",
                    null,
                    onOff("onlyme", "Only my voice", v.onlyMe),
                  )
                : "") +
              more(L, v) +
              d("margin-top: 16px", model(L, v)) +
              (v.ownVoice.whole
                ? btn(
                    L,
                    "!lesson",
                    v.knowsVoice ? "Read the sentences again" : "Read six sentences aloud",
                    { h: 52, k: v.knowsVoice ? "sec" : "", s: "width: 100%" },
                  )
                : "") +
              (v.knowsVoice || v.ownVoice.whole
                ? d(
                    "margin-top: 6px; display: flex; flex-wrap: wrap; gap: 0 18px",
                    (v.knowsVoice
                      ? btn(L, "VoiceGone:forget", "Forget my voice", { k: "quiet", px: 0 })
                      : "") +
                      (v.ownVoice.whole
                        ? btn(L, "VoiceGone:remove", "Delete the model", { k: "quiet", px: 0 })
                        : ""),
                  )
                : "")) +
          h2(L, "What it can do, and what it can’t", "margin: 20px 0 0") +
          small(
            "It is no lock. A recording of you or a good imitation sounds like you, so your voice never opens PM and never allows anything.",
          ) +
          small(
            "A note of less than two seconds says too little about a voice. It waits, like one in which somebody else may be heard, or one that was spoken where it’s loud.",
          ) +
          small(
            "PM keeps numbers that describe your voice, and no sound. They are on this phone, locked with a key that its secure hardware never gives away. They are in no backup, and go to nobody but your own computer, if you turn that on.",
          ),
      ),
  );
};
M.VoiceGone = (L, S, what) => {
  const all = what === "forget";
  return [
    all ? "Forget your voice?" : "Delete the model?",
    d(
      "padding: 4px 24px 0; display: flex; flex-direction: column; gap: 18px",
      p(
        "",
        all
          ? "PM deletes what it has learned of your voice. Your spoken notes all wait for you again. To go back you read the sentences once more." +
              (S.link?.shares_voice
                ? " Your computer keeps what it has, until you forget it there."
                : "")
          : "Your spoken notes all wait for you again. What PM has learned of your voice stays until you press “Forget my voice”, and the model can be downloaded again.",
      ) +
        d(
          "display: flex; gap: 10px",
          btn(L, "back", "Keep it", { k: "sec", h: 48, s: "flex: 1" }) +
            btn(L, all ? "!voiceforget" : "!voiceremove", all ? "Forget it" : "Delete", {
              h: 48,
              s: `flex: 1; background: ${L.t.st_due}; color: ${inkOn(L.t.st_due, L.t.bg, "#ffffff")}`,
            }),
        ),
    ),
  ];
};
