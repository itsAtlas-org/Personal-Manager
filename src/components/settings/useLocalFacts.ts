// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { getLocalLlmConfig } from "../../lib/ipc";
import { useLocalAiSwitch } from "../../lib/localAiSwitch";
import type { LocalFacts } from "../../lib/roleRoute";
import type { RoleName } from "../../lib/types";
import { isLoopback } from "../localai/readiness";

/**
 * What a role's "Add a model" picker needs to know about this computer: whether Local AI is on,
 * the model chosen for the role, and whether the server is another machine. One place, so AI &
 * Models and the first-run setup word the "This computer" section from the same facts (the setup
 * once told people to turn on a switch it does not have). `refreshKey` re-reads the choice when
 * something the page did may have changed it (the setup picks a local model while it is open).
 *
 * None while Local AI is off (nothing local can answer then) and until the read lands.
 */
export function useLocalFacts(
  refreshKey?: unknown,
  where?: LocalFacts["where"],
): Record<RoleName, LocalFacts> {
  const localAi = useLocalAiSwitch();
  const on = localAi?.on === true;
  const [chosen, setChosen] = useState<{
    chat: string | null;
    background: string | null;
    elsewhere: boolean;
  }>({ chat: null, background: null, elsewhere: false });
  useEffect(() => {
    if (!on) {
      setChosen({ chat: null, background: null, elsewhere: false });
      return;
    }
    let cancelled = false;
    getLocalLlmConfig()
      .then((c) => {
        if (!cancelled) {
          setChosen({
            chat: c.chat_model?.trim() || null,
            background: c.background_model?.trim() || null,
            // Local AI points at a server on another machine: the picker then says "Your Local AI
            // server", never "This computer" (the rows, the card and the strip say the same, by the
            // same loopback rule).
            elsewhere: !!c.base_url?.trim() && !isLoopback(c.base_url),
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [on, refreshKey]);
  return {
    chat: { on, model: chosen.chat, elsewhere: chosen.elsewhere, where },
    background: { on, model: chosen.background, elsewhere: chosen.elsewhere, where },
  };
}
