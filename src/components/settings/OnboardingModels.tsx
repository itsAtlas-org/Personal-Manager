// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { getSettings } from "../../lib/ipc";
import type { DirectProvidersState, RoleName } from "../../lib/types";
import type { UseDirectProviders } from "../../lib/useDirectProviders";
import { useRoutes } from "../../lib/useRoutes";
import { Collapsible } from "../ui";
import { OnboardingDirectKey } from "./OnboardingDirectKey";
import { RoleRoute } from "./RoleRoute";
import { useLocalFacts } from "./useLocalFacts";
import { say } from "../../kit/lib/words";

/** The setup has no Local AI tab or switch under its lists: the "This computer" choice above them
 *  is where this computer is turned on and its model picked, so the picker says so. */
const SETUP_LOCAL_WHERE = {
  off: say("Choose This computer above to use a model on this computer."),
  noModel: say("Pick a model under This computer above first."),
};

/**
 * The first-run wizard's models: the same ordered list per role as AI & Models ("PM tries these top
 * to bottom"), then "Your own key (optional)". The wizard has no editor of its own any more: every
 * button here is a list edit, written the moment it is pressed and checked in Rust, so "Get started"
 * has no models to save and nothing the person did here waits on it. Rows that sit together on
 * OpenRouter go as one request, as everywhere (the list says so under them).
 */
export function OnboardingModels({
  dp,
  openRouterKey,
  onError,
  keepRoutes = false,
}: {
  dp: UseDirectProviders;
  /** An OpenRouter key is saved or typed into the wizard. */
  openRouterKey: boolean;
  onError: (message: string | null) => void;
  /** Setup run again: saving a key there never moves a role to it. */
  keepRoutes?: boolean;
}) {
  const routes = useRoutes();
  // Re-read what this computer has chosen whenever a list changes: the setup picks a local model
  // while it is open.
  const listKeys = [routes.chat, routes.background]
    .map((r) => r?.entries.map((e) => e.key).join(",") ?? "")
    .join("|");
  const localFacts = useLocalFacts(listKeys, SETUP_LOCAL_WHERE);
  const [start, setStart] = useState<{ chat?: string; background?: string }>({});
  useEffect(() => {
    let alive = true;
    // The model each role uses on OpenRouter today (the first of its saved models): what the backup
    // box adds behind a provider of the person's own, as the wizard's own lists used to hand it.
    void getSettings()
      .then((d) => {
        if (alive) setStart({ chat: d.chat_models[0], background: d.background_models[0] });
      })
      .catch(() => {
        /* the backup box simply isn't offered without a model to add */
      });
    return () => {
      alive = false;
    };
  }, []);
  const role = (name: RoleName, helpId: string) => (
    <RoleRoute
      role={name}
      route={routes[name]}
      dp={dp.state as DirectProvidersState | null}
      openRouterKey={openRouterKey}
      local={localFacts[name]}
      helpId={helpId}
      onRoute={(r, route) => {
        routes.set(r, route);
        void dp.reload();
      }}
      onChanged={() => void routes.reload()}
      onError={onError}
      failed={routes.failed}
    />
  );
  // Behind two folds: most people never need either. The own-key one starts open for someone who has
  // already turned a provider on.
  const ownKeyOn = dp.state?.providers.some((p) => p.opted_in) ?? false;
  const [ownKeyOpen, setOwnKeyOpen] = useState<boolean | null>(null);
  return (
    <div className="mt-5 space-y-3">
      <Collapsible title={say("Choose the models")} defaultOpen={false}>
        <div className="space-y-5 pt-3">
          {role("chat", "settings-chat-models")}
          {role("background", "settings-background-models")}
        </div>
      </Collapsible>
      <Collapsible
        title={say("Use your own provider key instead")}
        open={ownKeyOpen ?? ownKeyOn}
        onOpenChange={setOwnKeyOpen}
      >
        <OnboardingDirectKey
          dp={dp}
          hasOpenRouterKey={openRouterKey}
          openRouterModels={start}
          onError={onError}
          keepRoutes={keepRoutes}
        />
      </Collapsible>
    </div>
  );
}
