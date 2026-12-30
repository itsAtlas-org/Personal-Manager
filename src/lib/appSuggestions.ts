// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a suggestion of another app on this computer waits for a yes. What the assistant itself suggests
// shows with the day's plan; an app's comes at any time and nowhere else, so the Assistant tab gets a dot.

import { useEffect, useState } from "react";
import { assistantWaiting, onAssistantChanged } from "./ipc";

export function useAppSuggested(): boolean {
  const [waits, setWaits] = useState(false);
  useEffect(() => {
    let gone = false;
    const read = () =>
      assistantWaiting().then(
        (all) => gone || setWaits(all.some((e) => e.origin.from === "app")),
        // A nicety: the tab itself says when it can't be read.
        () => gone || setWaits(false),
      );
    void read();
    const stop = onAssistantChanged(() => void read());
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
