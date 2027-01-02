// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Starting the page: connect to PM, wait for its theme so the first draw is in the right colours, ask whether this is
// the tab or the panel on Focus, then draw it and let the store read what is kept. main.tsx passes the real
// connection; a test passes stand-ins. What the frame can say before there is a page is said here.

import { createRoot, type Root } from "react-dom/client";
import { HostError, type ModHost } from "../../../../src/kit/host";
import { say } from "../../../../src/kit/lib/words";
import { newId } from "../lib/id";
import { askWhere, connectPm } from "../lib/pm";
import { createStore } from "../recall/store";
import { App } from "./App";
import { frameThemeStore } from "./theme";

export const STARTING = say("Starting Remember…");
export const NOT_FRAMED =
  "Remember runs inside PM. Open it from PM's Mods tab; it doesn't open on its own.";
export const NO_ANSWER = say("PM didn't answer. Close this tab and open Remember again.");

export interface BootEnv {
  doc: Document;
  win: Window & typeof globalThis;
  /** PM's end of the bridge (the SDK's `connectHost`). */
  connect(): Promise<ModHost>;
}

export interface Running {
  root: Root;
  host: ModHost;
}

/** Make the connection and draw Remember, or say why it can't be drawn (null). */
export async function boot(env: BootEnv): Promise<Running | null> {
  const { doc, win } = env;
  const mount = doc.getElementById("root") ?? doc.body;
  const saying = (text: string) => {
    const p = doc.createElement("p");
    p.className = "p-4 text-ink3";
    p.textContent = text;
    mount.replaceChildren(p);
  };

  saying(STARTING);
  let host: ModHost;
  try {
    host = await env.connect();
  } catch (error) {
    saying(error instanceof HostError && error.kind === "not-framed" ? NOT_FRAMED : NO_ANSWER);
    return null;
  }
  connectPm(host);
  const theme = frameThemeStore(host);
  const store = createStore({ now: () => Date.now(), newId });
  host.onEvent((event) => {
    if (event.name === "calendar.synced") store.calendarChanged();
    store.heard(event.name, event.payload);
    // PM is about to take the frame down: it waits for `flushed`, so what is being stored gets there.
    if (event.name === "lifecycle.suspend") void store.idle().then(() => host.flushed());
  });
  // PM that can't say where this is draws the whole page: everything can be done there.
  const [where] = await Promise.all([askWhere().catch(() => null), theme.ready]);
  mount.replaceChildren();
  const root = createRoot(mount);
  root.render(<App theme={theme} store={store} line={where?.line ?? null} />);
  // A tab switch removes the frame.
  win.addEventListener("pagehide", () => root.unmount(), { once: true });
  void store.start().then(() => {
    // Only the tab can have been in the middle of an import, and only it cleans up after one.
    if (where === null) store.tidyPictures();
  });
  return { root, host };
}
