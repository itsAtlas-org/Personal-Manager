// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Starting the page: connect to PM, wait for its theme so the first draw is in the right colours, then
// draw Finances and let the store read what is kept. main.tsx passes the real connection; a test passes
// stand-ins. What the frame can say before there is a page is said here.

import { createRoot, type Root } from "react-dom/client";
import { HostError, type ModHost } from "../../../../src/kit/host";
import { todayIso } from "../../../../src/kit/lib/dateField";
import { connectPm } from "../lib/pm";
import { createMoneyStore, type StoreEnv } from "../money/store";
import { readPicked } from "../money/waiting";
import { App } from "./App";
import { frameThemeStore } from "./theme";
import { say } from "../../../../src/kit/lib/words";

export const STARTING = say("Starting Finances…");
export const NOT_FRAMED =
  "Finances runs inside PM. Open it from PM's Mods tab; it doesn't open on its own.";
export const NO_ANSWER = say("PM didn't answer. Close this tab and open Finances again.");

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

const realEnv = (win: BootEnv["win"]): StoreEnv => ({
  today: () => todayIso(),
  // `crypto.randomUUID` is only there in a secure context, which a sealed frame may not be.
  newId: () =>
    Array.from(win.crypto.getRandomValues(new win.Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  setTimer: (run, ms) => win.setTimeout(run, ms),
  clearTimer: (handle) => win.clearTimeout(handle as number),
});

/** Make the connection and draw Finances, or say why it can't be drawn (null). */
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
  const store = createMoneyStore(realEnv(win));
  host.onEvent((event) => {
    if (event.name === "calendar.picked") store.bringIn(readPicked(event.payload));
    if (event.name === "calendar.syncChanged") store.googleChanged();
    // PM is about to take the frame down: it waits for `flushed`, so what is being stored gets there.
    if (event.name === "lifecycle.suspend") void store.idle().then(() => host.flushed());
  });
  await theme.ready;
  mount.replaceChildren();
  const root = createRoot(mount);
  root.render(<App theme={theme} store={store} />);
  // A tab switch removes the frame.
  win.addEventListener(
    "pagehide",
    () => {
      store.close();
      root.unmount();
    },
    { once: true },
  );
  void store.start();
  return { root, host };
}
