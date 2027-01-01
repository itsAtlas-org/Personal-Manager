// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The link with PM on the person's computer: scanning its code, the six digits, and how the two are doing.
// All of it is as the engine says it is (src-tauri/src/linked), which says each time something changed.
import { btn, d, esc, full, ic, inkOn, p, scr, sp, sw } from "./look.js";
import { DO, M, V, field, setRow, top } from "./parts.js";
import { stamp } from "./days.js";
import { S, app } from "./store.js";
import { call, on, phone, why } from "./engine.js";
import { again, camera } from "./scan.js";

const all = () => S.link?.links ?? [];
/** A code was scanned, and the two haven't met yet. */
const joining = () => all().find((x) => x.stage === "joining");
/** The devices this phone is linked with, or about to be. Nearly always one. */
const linked = () => all().filter((x) => x.stage === "check" || x.stage === "linked");
const nameOf = (x) => x.name || "Your computer";

/** What it is called, when there is one. */
export const linkedWith = () => {
  const x = all().find((x) => x.stage === "linked");
  return x && nameOf(x);
};

function doing(x) {
  const name = nameOf(x);
  if (x.trouble) return `Something went wrong: ${x.trouble} PM tries again.`;
  if (x.phase === "open") {
    const way = x.route === "relay" ? "Connected the long way" : "Connected";
    return `${way}. ${x.up_to_date ? "Everything is up to date." : "Catching up…"}`;
  }
  if (x.phase === "stopped")
    return x.why === "version"
      ? "The two need the same version of PM. Update the older one."
      : `${name} doesn’t know this link any more. Remove it, and link the two again.`;
  if (x.phase === "paused") return "Resting.";
  return (
    {
      helper_unreachable: "This phone is offline.",
      other_paused: `${name} is resting.`,
      no_direct_path:
        "Both are online, and there is no direct way between them yet. Nothing is sent, and PM keeps trying.",
      direct_path_lost:
        "Both are online, and there is no direct way between them now. Nothing is sent, and PM keeps trying.",
    }[x.why] ?? `${name} isn’t reachable right now. PM keeps trying.`
  );
}
const met = (x) => (x.phase !== "open" && x.met_at ? `Last met ${stamp(x.met_at)}. ` : "");

/** For the menu and the settings: what it is, and how it does. */
export function linkWords() {
  const [x] = linked();
  if (joining()) return ["Linking…", "Looking for your computer"];
  if (!x) return ["Link with your computer", "Tasks and the Pinboard, the same on both"];
  if (x.stage === "check") return ["Compare the six digits", "Your computer shows them too"];
  return [`Linked with ${esc(nameOf(x))}`, esc(met(x) + doing(x))];
}

// --- keeping up ------------------------------------------------------------------------------------------

/** Whether the link stays while nobody looks at PM. */
const stays = () => !!S.on.always && !S.on.saver && linked().some((x) => x.stage === "linked");
let keeps = false;
export function stayLinked() {
  if (stays() === keeps) return;
  keeps = stays();
  phone("link", { on: keeps }).catch((e) => console.warn(why(e)));
}
/** PM goes out of sight, or comes back. */
export function rest(on_) {
  if (all().length && !(on_ && stays())) call("phone_rest", { on: on_ }).catch(() => {});
}

export async function loadLink() {
  const had = !!joining();
  S.link = await call("linked_devices");
  stayLinked();
  // Somebody else's code, or one that ran out.
  if (had && !all().length) app.say("The two didn’t meet. Try it with a new code.", { icon: "x" });
  app.draw();
}
export async function startLink() {
  await on("linked-changed", () => loadLink().catch((e) => console.warn(why(e))));
  await loadLink();
}

// --- what a press does --------------------------------------------------------------------------------------

const CODE = /^\s*PMLINK/i;
async function join(code) {
  S.joining = 1;
  app.draw();
  try {
    await call("linked_join", { code });
    await loadLink();
  } catch (e) {
    app.say(why(e), { icon: "x" });
  } finally {
    S.joining = 0;
    app.draw();
  }
}
Object.assign(DO, {
  scan() {
    S.cam = "";
    again();
    return app.go("Scan");
  },
  linktype() {
    S.typed = "";
    app.go("LinkCode");
    return DO.focus("lcode") ?? "sheet";
  },
  linkjoin() {
    const code = S.typed.trim();
    if (!CODE.test(code)) return app.say("That isn’t a code of PM’s", { icon: "x" });
    S.sheet = null;
    join(code);
    return S.scr === "Scan" ? app.back() : "";
  },
  async linkstop() {
    await call("linked_cancel");
    await loadLink();
  },
  async linksame(link) {
    await call("linked_agree", { link });
    await loadLink();
  },
  async linkoff(link) {
    S.sheet = null;
    await call("linked_remove", { link });
    await loadLink();
  },
  async linkread() {
    await call("linked_ended_read");
    await loadLink();
  },
  async linkrelay() {
    await call("linked_settings", { relay: !S.link.relay });
    await loadLink();
  },
});
/** The camera of the screen that was just drawn, if it has one. */
export const scans = (host) =>
  camera(
    host.querySelector("[data-slot=camera]"),
    (text) => {
      if (!CODE.test(text)) {
        if (!S.toast)
          app.say("That isn’t PM’s code. Look for it on the Dev tab, under Linked phone", {
            icon: "laptop",
          });
        return false;
      }
      phone("buzz").catch(() => {});
      app.put(app.back());
      join(text);
      return true;
    },
    (why_) => {
      S.cam = why_;
      app.draw();
    },
  );

// --- the screens -------------------------------------------------------------------------------------------

const step = (L, n, s) =>
  d(
    "display: flex; gap: 12px; align-items: baseline",
    sp(`flex: none; width: 20px; font-weight: 700; color: ${L.t.accent_text}`, n) +
      sp("flex: 1; min-width: 0", s),
  );
/** Something the other device did, until it is read. */
const told = (L, s) =>
  d(
    `margin: 6px 0 10px; padding: 12px 15px; border-radius: ${L.r14}; background: ${L.t.accent_soft}; color: ${L.t.accent_text}`,
    p("", s) + btn(L, "!linkread", "All right", { k: "quiet", h: 44, px: 0, s: "color: inherit" }),
  );

function none(L) {
  const t = L.t;
  return (
    p(
      "margin: 2px 0 16px",
      "Your tasks, projects and the Pinboard are then the same on both, and your health data goes to your computer. Mail and calendars come from your accounts on each of them.",
    ) +
    d(
      "display: flex; flex-direction: column; gap: 8px; margin-bottom: 20px",
      step(L, 1, "Open PM on your computer, and there the Dev tab, “Linked phone”.") +
        step(L, 2, "Press “Link a phone”. It shows a code.") +
        step(L, 3, "Scan it here. Both then show the same six digits."),
    ) +
    btn(L, "!scan", "Scan the code", { h: 52, s: "width: 100%" }) +
    btn(L, "!linktype", "Type or paste it", {
      k: "quiet",
      h: 48,
      s: "width: 100%; margin-top: 4px",
    }) +
    p(
      `margin-top: 16px; font-size: 14px; color: ${t.ink3}`,
      "What goes from one to the other is encrypted, and only these two can read it. Passwords and sign-ins are never sent.",
    )
  );
}
const waits = (L) =>
  d(
    "padding: 40px 0; display: flex; flex-direction: column; align-items: center; gap: 18px; text-align: center",
    sp(`color: ${L.t.accent_text}`, ic("laptop", 54, 1.4)) +
      p("font-weight: 600; font-size: 18px", "Looking for your computer…") +
      p(`color: ${L.t.ink3}`, "Leave the code open there.") +
      btn(L, "!linkstop", "Stop", { k: "sec", h: 48 }),
  );
const check = (L, x) =>
  d(
    "padding: 20px 0; display: flex; flex-direction: column; gap: 14px; text-align: center",
    p("font-weight: 600; font-size: 18px", "Does your computer show the same six digits?") +
      p(
        "font-size: 46px; font-weight: 700; letter-spacing: 0.1em; margin-right: -0.1em; line-height: 1.3; font-variant-numeric: tabular-nums",
        esc(x.check_number),
      ) +
      btn(L, `!linksame:${esc(x.link)}`, "They are the same", { h: 52 }) +
      btn(L, `!linkoff:${esc(x.link)}`, "They are different", { k: "sec", h: 48 }) +
      p(`font-size: 14px; color: ${L.t.ink3}`, "Nothing is sent before you say so on both."),
  );
function one(L, x) {
  const t = L.t;
  const down = x.phase === "stopped";
  return d(
    `${L.fill}; padding: 14px 15px; margin-bottom: 12px`,
    d(
      "display: flex; align-items: center; gap: 13px",
      ic("laptop", 30) +
        d(
          "flex: 1; min-width: 0; font-weight: 700; font-size: 18px; overflow-wrap: anywhere",
          esc(nameOf(x)),
        ),
    ) +
      `<p role="status" style="margin: 8px 0 0; ${down ? `font-weight: 600; color: ${L.fc.ink}` : ""}">${esc(doing(x))}</p>` +
      (met(x) ? p(`font-size: 14px; color: ${L.fc.ink3}`, esc(met(x))) : "") +
      btn(L, `LinkGone:${esc(x.link)}`, "Remove", {
        k: "quiet",
        h: 44,
        px: 0,
        s: `margin-top: 4px; color: ${L.fc.ink2 ?? t.ink2}`,
      }),
  );
}
V.Link = (L) => {
  const mine = linked();
  const asked = mine.find((x) => x.stage === "check");
  const k = S.link ?? { joined: [] };
  return full(
    L,
    top(L, "Your computer") +
      scr(
        "padding: 0 16px 24px",
        (k.ended != null
          ? told(
              L,
              `${esc(k.ended || "Your computer")} ended the link. What had come from it was taken off this phone, and what you wrote here is still here.`,
            )
          : "") +
          k.joined
            .map((x) =>
              told(
                L,
                `A new device, ${esc(x.name)}, was linked with ${esc(x.with)}. If that wasn’t you, remove it there.`,
              ),
            )
            .join("") +
          (S.joining || joining()
            ? waits(L)
            : asked
              ? check(L, asked)
              : mine.length
                ? mine.map((x) => one(L, x)).join("") +
                  setRow(
                    L,
                    "phone",
                    "Always connected",
                    S.on.always && S.on.saver
                      ? "Waits while the battery saver is on"
                      : "Also while PM isn’t on the screen. Android then shows a small notification",
                    null,
                    sw(L, S.on.always, "Always connected", "always"),
                  ) +
                  setRow(
                    L,
                    "route",
                    "Allow the long way",
                    "Through a public relay that can’t read it, if there is no direct way. Both must allow it",
                    null,
                    `<input class="sw" type="checkbox" role="switch" data-go="!linkrelay" aria-label="Allow the long way"${k.relay ? " checked" : ""}>`,
                  )
                : none(L)),
      ),
  );
};
V.Scan = (L) =>
  full(
    L,
    top(L, "Scan the code", "", "back", "x") +
      d(
        "flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 0 16px 16px; gap: 14px",
        S.cam
          ? d(
              "flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 14px; text-align: center",
              p(
                "font-weight: 600; font-size: 18px",
                S.cam === "no" ? "PM may not use the camera" : "This phone’s camera didn’t start",
              ) +
                p(
                  "",
                  S.cam === "no"
                    ? "Ask again, or allow it in Android’s settings for PM. You can also type the code."
                    : "Another app may be using it. You can also type the code.",
                ) +
                btn(L, "!scan", "Try again", { k: "sec", h: 48 }),
            )
          : d(
              `flex: 1; min-height: 0; position: relative; overflow: hidden; background: #000; border-radius: ${L.rCard}`,
              '<video data-slot="camera" aria-label="What the camera sees" muted playsinline style="position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover"></video>' +
                d(
                  "position: absolute; left: 50%; top: 50%; width: min(72%, 300px); aspect-ratio: 1; transform: translate(-50%, -50%); border: 3px solid #fff; border-radius: 22px; box-shadow: 0 0 0 2000px rgba(0,0,0,0.35)",
                ),
            ) +
              p(
                "text-align: center",
                "On your computer: the Dev tab, “Link a phone”. Hold the camera on the code.",
              ),
      ) +
      d(
        "padding: 0 16px 16px",
        btn(L, "!linktype", "Type or paste it", { k: "sec", h: 48, s: "width: 100%" }),
      ),
  );
M.LinkCode = (L, S) => [
  "The code as text",
  d(
    "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 12px",
    p(`color: ${L.t.ink3}`, "“Copy it as text” under the code on your computer gives it to you.") +
      field(L, "lcode", "typed", "The code", {
        main: 1,
        caps: "characters",
        hint: "PMLINK1-…",
        enter: "linkjoin",
        value: esc(S.typed),
      }) +
      btn(L, "!linkjoin", "Link", { i: "check", h: 48 }),
  ),
];
M.LinkGone = (L, S, id) => {
  const x = all().find((x) => x.link === id);
  if (!x) return null;
  return [
    `Remove ${esc(nameOf(x))}?`,
    d(
      "padding: 4px 24px 0; display: flex; flex-direction: column; gap: 18px",
      p(
        "",
        "The link ends at once. What you have here stays here, and nothing changes on your computer. To link the two again, scan a new code.",
      ) +
        d(
          "display: flex; gap: 10px",
          btn(L, "back", "Keep it", { k: "sec", h: 48, s: "flex: 1" }) +
            btn(L, `!linkoff:${id}`, "Remove", {
              h: 48,
              s: `flex: 1; background: ${L.t.st_due}; color: ${inkOn(L.t.st_due, L.t.bg, "#ffffff")}`,
            }),
        ),
    ),
  ];
};
