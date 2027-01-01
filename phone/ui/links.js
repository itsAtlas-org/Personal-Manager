// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Links that were shared into PM, or pasted here (#1691). The phone hands them to the computer, which saves each
// as a document, asks the site what it is, and helps to file it (src-tauri/src/linked/handed.rs).
import { ELL, btn, d, esc, full, ib, p, scr } from "./look.js";
import { DO, V, field, top } from "./parts.js";
import { stamp } from "./days.js";
import { S, app } from "./store.js";
import { call, on, phone, why } from "./engine.js";

export async function loadLinks() {
  S.links = await call("phone_links");
  app.draw();
}
export async function startLinks() {
  await on("linked-changed", () => loadLinks().catch((e) => console.warn(why(e))));
  await loadLinks();
}

/** The link in what was shared or pasted. */
export const urlIn = (text) => /https?:\/\/[^\s<>"]+/i.exec(text ?? "")?.[0] ?? "";
const short = (url) => url.replace(/^https?:\/\/(www\.)?/, "");
const computer = () => S.link?.links.find((x) => x.stage === "linked");

/** Keep it, and say where it goes. */
export async function keepLink(url, title = "", note = "") {
  const link = await call("phone_link_keep", { url, title, note });
  await loadLinks();
  const to = computer();
  const words = link.saved
    ? "Your computer has it already"
    : !to
      ? "Saved. It goes to your computer once the two are linked"
      : to.phase === "open"
        ? "Saved, and on its way to your computer"
        : "Saved. It goes to your computer when the two next meet";
  app.say(words, { icon: "check" });
}

const state = (x) =>
  x.saved
    ? "In your computer’s documents"
    : x.trouble
      ? `Your computer couldn’t save it: ${x.trouble}`
      : computer()
        ? "Goes to your computer when the two next meet"
        : "Waits until you link your computer";

V.Links = (L, S) => {
  const t = L.t;
  return full(
    L,
    top(L, "Saved links") +
      scr(
        "padding: 0 16px 24px",
        d(
          "display: flex; gap: 8px; align-items: end",
          d(
            "flex: 1; min-width: 0",
            field(L, "link", "form.link", "Paste a link", {
              value: esc(S.form.link ?? ""),
              type: "url",
              caps: "none",
              enter: "linkkeep",
            }),
          ) + btn(L, "!linkkeep", "Save", { h: 48 }),
        ) +
          p(
            `margin-top: 10px; font-size: 14px; color: ${t.ink3}`,
            "Or press Share in YouTube or a browser, and choose PM. Each link becomes a document on your computer, under To review, where PM helps you file it.",
          ) +
          (S.links ?? [])
            .map((x) =>
              d(
                `margin-top: 10px; padding: 12px 6px 12px 14px; display: flex; align-items: center; gap: 6px; border-radius: ${L.r14}; background: ${t.surface}`,
                `<button type="button" data-go="!linkopen:${x.id}" style="all: unset; flex: 1; min-width: 0; cursor: pointer">${
                  d(
                    "font-weight: 600; line-height: 1.3; overflow-wrap: anywhere",
                    esc(x.title || short(x.url)),
                  ) +
                  (x.title
                    ? d(`font-size: 14px; color: ${t.ink3}; ${ELL}`, esc(short(x.url)))
                    : "") +
                  (x.note ? d("margin-top: 3px; font-size: 15px", esc(x.note)) : "") +
                  d(
                    `margin-top: 3px; font-size: 14px; color: ${t.ink3}`,
                    esc(`${stamp(new Date(x.at * 1000).toISOString())}. ${state(x)}`),
                  )
                }</button>` + ib(L, `!linkforget:${x.id}`, "x", "Take it off this list"),
              ),
            )
            .join(""),
      ),
  );
};

Object.assign(DO, {
  async linkkeep() {
    const url = urlIn(S.form.link) || (S.form.link ?? "").trim();
    if (!url) return;
    await keepLink(url);
    S.form.link = "";
  },
  linkopen: (id) => {
    const x = S.links.find((x) => x.id === id);
    phone("open", { url: x.url }).catch((e) => app.say(why(e), { icon: "x" }));
  },
  async linkforget(id) {
    const x = S.links.find((x) => x.id === id);
    await call("phone_link_forget", { id });
    await loadLinks();
    if (x.saved) return app.say("Off this list. Your computer keeps it");
    app.say("Deleted", { act: "Undo", then: () => keepLink(x.url, x.title, x.note) });
  },
});
