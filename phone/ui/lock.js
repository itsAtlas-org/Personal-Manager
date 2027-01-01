// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Security: what PM asks before it shows anything. A finger or a face and the phone's own screen lock are
// Android's to ask (`prove`); a password or a pattern of PM's own is kept and tried by Code.kt, never here.
import { act, btn, d, esc, full, ic, p, scr, seg, sw } from "./look.js";
import { DO, HID, M, V, h2, setRow, top } from "./parts.js";
import { S, app, remember } from "./store.js";
import { buzz } from "./hours.js";
import { knowsVoices, voiceWords } from "./voice.js";
import { phone, why } from "./engine.js";

const NAME = { password: "Password", pattern: "Pattern" };
/** The code of PM's own: "password", "pattern" or "". Android knows best, once it has answered. */
const kind = () => S.phone.code ?? S.on.code;

/** What Android can ask for on this phone, in its own words. */
const body = () => {
  const { finger, face } = S.phone;
  return finger && face ? "Fingerprint or face" : face ? "Face" : finger ? "Fingerprint" : "";
};
const own = () => !!S.phone.enrolled && body();

/** Whether PM asks for anything. */
export const guarded = () => !!(kind() || (S.on.lock && S.phone.lock !== false));
/** Whether Android asks: a finger, a face or the phone's own screen lock. */
export const byPhone = () => S.on.lock && (!kind() || S.phone.enrolled !== false);
/** What it asks for, in a few words. */
export const safe = () => {
  const how = [
    S.on.lock && S.phone.lock !== false && (own() || "The phone’s screen lock"),
    NAME[kind()],
  ];
  const said = how.filter(Boolean).join(", ");
  return said
    ? said[0] + said.slice(1).toLowerCase()
    : "Off. Whoever holds the unlocked phone can open PM";
};

/** Android has answered: the page's note of the kind of code follows it. */
export function heardOfCode() {
  if (S.phone.code === undefined || S.phone.code === S.on.code) return;
  S.on.code = S.phone.code;
  remember();
}

V.Security = (L, S) => {
  const t = L.t,
    code = kind(),
    has = body();
  const mine = (k, i, say) =>
    setRow(
      L,
      i,
      NAME[k],
      code === k ? "On. Press to change it or take it away" : say,
      code === k ? "CodeMore" : `Code:${k}`,
    );
  return full(
    L,
    top(L, "Security") +
      scr(
        "padding: 0 16px 24px",
        p(
          `margin: 2px 0 8px; font-size: 14px; color: ${t.ink3}`,
          "What PM asks before it shows anything. You see only what this phone has.",
        ) +
          (own()
            ? setRow(
                L,
                "finger",
                has,
                S.phone.finger && S.phone.face
                  ? "Android asks for whichever you set up on this phone"
                  : "The one you set up on this phone",
                null,
                sw(L, S.on.lock, has, "lock"),
              ) +
              // Android shows an app no reason when it leaves the face out, so PM can only say where to look.
              (S.on.lock && S.phone.finger && S.phone.face
                ? setRow(
                    L,
                    "phone",
                    "It never looks for your face?",
                    "Open Android’s settings, then Device unlock, Face, and switch on “Verify it’s you in apps”",
                    "!faces",
                  )
                : "")
            : (has ? setRow(L, "finger", has, "Set one up in Android first", "!enrol") : "") +
              (S.phone.lock && !code
                ? setRow(
                    L,
                    "phone",
                    "The phone’s screen lock",
                    "The PIN, pattern or password that opens the phone",
                    null,
                    sw(L, S.on.lock, "The phone’s screen lock", "lock"),
                  )
                : "")) +
          mine("password", "lock", "Only for PM") +
          mine("pattern", "grid", "Only for PM, drawn over nine dots") +
          (guarded()
            ? h2(L, "Ask again", "margin: 16px 0 6px") +
              seg(
                L,
                [
                  ["At once", 0],
                  ["After 1 min", 1],
                  ["After 5 min", 5],
                ].map(([n, k]) => [n, "!again:" + k, S.again === k]),
              )
            : "") +
          (code || (own() && S.on.lock)
            ? p(
                `margin-top: 14px; font-size: 14px; color: ${t.ink3}`,
                !code
                  ? "The phone’s own PIN works too."
                  : S.phone.lock
                    ? "If you forget it, the phone’s own screen lock takes it away."
                    : "This phone has no screen lock. If you forget it, PM has to be installed again.",
              )
            : "") +
          h2(L, "Spoken notes", "margin: 20px 0 6px") +
          p(
            `font-size: 14px; color: ${t.ink3}`,
            "Speaking a note works without unlocking. PM asks who it was, and otherwise the note waits for you.",
          ) +
          (knowsVoices() ? setRow(L, "mic", "Only my voice", voiceWords(), "Voice") : ""),
      ),
  );
};
M.CodeMore = (L) => {
  const k = kind(),
    other = k === "pattern" ? "password" : "pattern";
  return [
    NAME[k],
    d(
      "padding: 2px 16px 0; display: flex; flex-direction: column; gap: 8px",
      btn(L, `Code:${k}`, `Change the ${k}`, { h: 50 }) +
        btn(L, `Code:${other}`, `Use a ${other} instead`, { k: "sec", h: 50 }) +
        btn(L, "Code:off", "Take it away", { k: "quiet", h: 50 }),
    ),
  ];
};

// --- entering one ---------------------------------------------------------------------------------------

const fresh = () => ({ step: "old", old: "", first: "", txt: "", say: "", until: 0, busy: 0 });
/** Start anew, for setting a code (`to` is its kind, or "off") or for opening PM (no `to`). */
export function askCode(to = "") {
  S.code = { ...fresh(), to, step: !to || kind() ? "old" : "new" };
  if (now() === "password" && (to || !byPhone())) typeCode();
}
/** Put the keyboard there for the password, when PM has one. */
export const typeCode = () => S.code && now() === "password" && DO.focus("code");
/** What is entered now. */
const now = () => (S.code.step === "old" ? kind() : S.code.to);
const wait = () => Math.ceil((S.code.until - Date.now()) / 1000);

const DOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const spot = (n) => [((n - 1) % 3) * 100 + 50, Math.floor((n - 1) / 3) * 100 + 50];
const pad = (L, S) => {
  const c = L.t.accent_text,
    on = [...S.code.txt].map(Number);
  return `<div data-pad role="img" aria-label="Nine dots. Draw your pattern" style="touch-action: none; width: min(300px, 78vw); max-width: 100%; aspect-ratio: 1"><svg viewBox="0 0 300 300" width="100%" height="100%" aria-hidden="true" style="display: block"><polyline points="${on.map((n) => spot(n).join(",")).join(" ")}" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>${DOTS.map((n) => `<circle cx="${spot(n)[0]}" cy="${spot(n)[1]}" r="${on.includes(n) ? 15 : 9}" fill="${on.includes(n) ? c : L.t.ink3}"/>`).join("")}</svg></div>`;
};
const entry = (L, S) => {
  const t = L.t,
    C = S.code,
    left = wait();
  return (
    `<div role="status" style="min-height: 22px; font-size: 15px; font-weight: 600; color: ${t.st_due}">${left > 0 ? `Too many tries. Again in ${left} seconds` : esc(C.say)}</div>` +
    (left > 0
      ? ""
      : now() === "pattern"
        ? pad(L, S)
        : d(
            "width: 100%; max-width: 340px; display: flex; gap: 8px",
            `<label style="flex: 1; min-width: 0"><span style="${HID}">Password</span><input id="code" type="password" data-in="code.txt" data-enter="!codego" enterkeyhint="done" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Password" value="${esc(C.txt)}" style="display: block; width: 100%; height: 52px; box-sizing: border-box; padding: 0 14px; border: 1.5px solid ${t.ink4}; border-radius: ${L.r14}; background: ${L.fc.bg}; color: ${L.fc.ink}; font: inherit; font-size: 17px"></label>` +
              btn(L, "!codego", C.step === "new" ? "Next" : "OK", { h: 52, px: 18 }),
          ))
  );
};

V.Code = (L, S, to) => {
  const C = S.code,
    k = now();
  const says =
    C.step === "old"
      ? `First the ${k} you have`
      : C.step === "new"
        ? k === "pattern"
          ? "Draw a pattern"
          : "Choose a password"
        : "Once more";
  const more =
    C.step === "old"
      ? to === "off"
        ? "Then PM no longer asks for it."
        : ""
      : C.step === "again"
        ? "So that it is the one you meant."
        : k === "pattern"
          ? "Over four dots or more."
          : "Four letters or digits at least. Longer is safer.";
  return full(
    L,
    top(L, to === "off" ? "Take it away" : NAME[to]) +
      scr(
        "padding: 10px 20px 24px; display: flex; flex-direction: column; align-items: center; gap: 14px; text-align: center",
        `<h2 style="margin: 0; ${L.h1}; font-size: 24px">${says}</h2>` +
          p(`font-size: 15px; color: ${L.t.ink2}; min-height: 22px`, more) +
          entry(L, S),
      ),
  );
};

V.Unlock = (L, S) => {
  const t = L.t,
    code = kind(),
    touch = byPhone();
  const mark = d(
    `width: ${code ? 64 : 92}px; height: ${code ? 64 : 92}px; border-radius: ${L.r14 === "0" ? 0 : code ? 20 : 28}px; background: ${L.primC[0]}; color: ${L.primC[1]}; display: flex; align-items: center; justify-content: center; font-family: ${t.head}; font-size: ${code ? 26 : 36}px; font-weight: 700`,
    "PM",
  );
  const big = code ? 64 : 108;
  return full(
    L,
    scr(
      "display: flex; flex-direction: column; align-items: center; justify-content: safe center; text-align: center; padding: 20px 24px; gap: 12px",
      mark +
        `<h1 style="margin: ${code ? 4 : 12}px 0 0; ${L.h1}">Locked</h1>` +
        (code ? entry(L, S) : ""),
    ) +
      d(
        "flex: none; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 8px 16px 24px",
        (touch
          ? act(
              L,
              "!unlock",
              `width: ${big}px; height: ${big}px; margin-bottom: 8px; border-radius: 99px; background: ${t.hot}; color: ${t.hot_ink}; display: flex; align-items: center; justify-content: center`,
              ic(own() || !S.phone.lock ? "finger" : "lock", code ? 36 : 58, 1.7),
              own() ? `Unlock with your ${own().toLowerCase()}` : "Unlock",
            )
          : "") +
          (code ? btn(L, "!forgot", `Forgot the ${code}?`, { k: "quiet", h: 44 }) : "") +
          btn(L, "Speak:board", "Speak a note without unlocking", { k: "quiet", i: "mic", h: 48 }),
      ),
  );
};

/** Say what was wrong, and let the person try again. `wait` is in seconds. */
function wrong(text, wait = 0) {
  Object.assign(S.code, {
    txt: "",
    say: text,
    busy: 0,
    until: wait ? Date.now() + wait * 1000 : 0,
  });
  buzz();
  if (wait) count();
  else if (now() === "password") DO.focus("code");
  app.draw();
}
let counting;
function count() {
  clearTimeout(counting);
  if (!S.code) return;
  if (wait() <= 0) S.code.say = "";
  else counting = setTimeout(count, 1000);
  app.draw();
}
const not = () => (now() === "pattern" ? "That isn’t the pattern" : "That isn’t the password");

Object.assign(DO, {
  again(n) {
    S.again = +n;
    remember();
  },
  async faces() {
    await phone("settings", { safety: true }).catch((e) => app.say(why(e), { icon: "x" }));
  },
  async enrol() {
    await phone("enrol").catch((e) => app.say(why(e), { icon: "x" }));
  },
  /** What was typed or drawn is complete. */
  async codego() {
    const C = S.code;
    if (C.busy || wait() > 0 || !C.txt) return;
    if (C.step === "new") {
      if (C.txt.length < 4)
        return wrong(
          now() === "pattern" ? "That is fewer than four dots" : "That is shorter than four",
        );
      Object.assign(C, { first: C.txt, txt: "", say: "", step: "again" });
      if (now() === "password") DO.focus("code");
      return;
    }
    if (C.step === "again" && C.txt !== C.first) {
      Object.assign(C, { first: "", step: "new" });
      return wrong("Those two differ. Choose again");
    }
    C.busy = 1;
    const last = C.step === "again" || C.to === "off";
    let r;
    try {
      r = last
        ? await phone("code", {
            kind: C.to === "off" ? "" : C.to,
            code: C.to === "off" ? "" : C.txt,
            old: C.to === "off" ? C.txt : C.old,
          })
        : await phone("tryout", { code: C.txt });
    } catch (e) {
      return wrong(why(e));
    }
    if (S.code !== C) return;
    if (!r?.ok) return wrong(not(), r?.wait);
    if (!C.to) return app.opened();
    if (!last) {
      Object.assign(C, { old: C.txt, txt: "", say: "", step: "new", busy: 0 });
      if (now() === "password") DO.focus("code");
      return;
    }
    S.on.code = S.phone.code = C.to === "off" ? "" : C.to;
    S.code = null;
    remember();
    app.say(S.on.code ? `PM asks for your ${S.on.code} from now on` : "PM no longer asks for it", {
      icon: "lock",
    });
    return app.back();
  },
  async forgot() {
    if (S.phone.lock === false)
      return app.say(
        "This phone has no screen lock, so PM can’t tell that it is you. Install PM again to start over",
        { icon: "lock", time: 9000 },
      );
    const was = kind();
    await phone("forgot");
    S.on.code = S.phone.code = "";
    remember();
    app.say(`The ${was} is gone. Set a new one under Settings, Security`, {
      icon: "lock",
      time: 8000,
    });
    return app.opened();
  },
});

// --- drawing a pattern ----------------------------------------------------------------------------------

/** Follow a finger over the nine dots. A dot it passes straight over counts too, as on Android. */
export function patterns(root) {
  let at = null;
  const over = (e) => {
    const box = at.getBoundingClientRect();
    const [x, y] = [
      ((e.clientX - box.x) / box.width) * 300,
      ((e.clientY - box.y) / box.height) * 300,
    ];
    const n = DOTS.find((k) => Math.hypot(spot(k)[0] - x, spot(k)[1] - y) < 38);
    const had = S.code.txt;
    if (!n || had.includes(n)) return;
    const from = +had.at(-1);
    const between = from && (from + n) / 2;
    const straight =
      between % 1 === 0 &&
      spot(between)[0] * 2 === spot(from)[0] + spot(n)[0] &&
      !had.includes(between);
    S.code.txt += (straight ? between : "") + `${n}`;
    S.code.say = "";
    buzz();
    app.draw();
  };
  root.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || !(at = e.target.closest("[data-pad]"))) return;
    root.setPointerCapture(e.pointerId);
    S.code.txt = "";
    over(e);
  });
  root.addEventListener("pointermove", (e) => {
    if (!at || !e.isPrimary || !S.code) return;
    // The page may have been drawn again since.
    at = root.querySelector("[data-pad]") ?? at;
    for (const x of e.getCoalescedEvents?.() ?? [e]) over(x);
  });
  const up = (e) => {
    if (!at || !e.isPrimary) return;
    at = null;
    if (!S.code?.txt) return;
    if (e.type === "pointercancel") {
      S.code.txt = "";
      return app.draw();
    }
    app.press("!codego");
  };
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", up);
}
