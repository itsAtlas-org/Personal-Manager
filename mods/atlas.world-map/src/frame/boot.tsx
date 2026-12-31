// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Starting the page: connect to PM, wait for its theme so the first draw is in the right colours, then
// draw the page and let the store read what is kept and ask what there is to draw from. main.tsx passes
// the real connection and the real drawing; a test passes stand-ins. What the frame can say before there
// is a page is said here.

import { createRoot, type Root } from "react-dom/client";
import { HostError, type ModHost } from "../../../../src/kit/host";
import { connectPm } from "../lib/pm";
import { MapStore } from "../lib/store";
import type { StartEngine } from "../map/engine";
import { App } from "./App";
import { frameThemeStore } from "./theme";
import { say } from "../../../../src/kit/lib/words";

export const STARTING = say("Starting World Map…");
export const NOT_FRAMED =
  "World Map runs inside PM. Open it from PM's Mods tab; it doesn't open on its own.";
export const NO_ANSWER = say("PM didn't answer. Close this tab and open World Map again.");

export interface BootEnv {
  doc: Document;
  win: Window & typeof globalThis;
  /** PM's end of the bridge (the SDK's `connectHost`). */
  connect(): Promise<ModHost>;
  startEngine: StartEngine;
}

export interface Running {
  root: Root;
  store: MapStore;
}

/** Make the connection and draw World Map, or say why it can't be drawn (null). */
export async function boot({ doc, win, connect, startEngine }: BootEnv): Promise<Running | null> {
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
    host = await connect();
  } catch (error) {
    saying(error instanceof HostError && error.kind === "not-framed" ? NOT_FRAMED : NO_ANSWER);
    return null;
  }
  connectPm(host);
  const theme = frameThemeStore(host);
  const store = new MapStore(host, {
    set: (run, ms) => win.setTimeout(run, ms),
    clear: (timer) => win.clearTimeout(timer as number),
  });
  const started = store.start();
  await theme.ready;
  mount.replaceChildren();
  const root = createRoot(mount);
  root.render(<App theme={theme} store={store} startEngine={startEngine} />);
  // A tab switch removes the frame.
  win.addEventListener("pagehide", () => root.unmount(), { once: true });
  await started;
  return { root, store };
}
