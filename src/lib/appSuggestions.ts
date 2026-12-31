// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a suggestion of another app on this computer waits for a yes. What the assistant itself suggests
// shows with the day's plan; an app's comes at any time and nowhere else, so Settings gets a dot, and the Assistant page in it.

import { useEffect, useState } from "react";
import { assistantWaiting, onAssistantChanged } from "./ipc";
import { say } from "../kit/lib/words";

export const APP_SUGGESTED = say("An app's suggestion is waiting for your yes");

export function useAppSuggested(): boolean {
  const [waits, setWaits] = useState(false);
  useEffect(() => {
    let gone = false;
    const read = () =>
      assistantWaiting()
        .then((all) => gone || setWaits(all.some((e) => e.origin.from === "app")))
        // A nicety: the page itself says when it can't be read.
        .catch(() => gone || setWaits(false));
    void read();
    const stop = onAssistantChanged(() => void read());
    // Without it the dot is only read again the next time this is shown.
    stop.catch(() => {});
    return () => {
      gone = true;
      stop.then(
        (off) => off(),
        () => {},
      );
    };
  }, []);
  return waits;
}
