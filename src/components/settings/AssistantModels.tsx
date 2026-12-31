// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState } from "react";

import { routeAssistantOwn } from "../../lib/ipc";
import {
  assistantDataLine,
  backgroundStillSends,
  cloudCompanies,
  type LocalFacts,
  sectionName,
} from "../../lib/roleRoute";
import type { DirectProvidersState, ListRole, RouteView } from "../../lib/types";
import type { UseRoutes } from "../../lib/useRoutes";
import { Button, ConfirmDialog } from "../ui";
import { RoleRoute } from "./RoleRoute";
import { say, sayCommas } from "../../kit/lib/words";

/**
 * The assistant's models, under Chat's and Background's. It uses Background's list until the person gives
 * it one of its own, so nothing moves to another company because PM was updated. Where what it reads goes
 * is always on screen here, never folded: the assistant reads everything in PM.
 */
export function AssistantModels({
  routes,
  dp,
  openRouterKey,
  local,
  onRoute,
  onError,
}: {
  routes: UseRoutes;
  dp: DirectProvidersState | null;
  /** The assistant uses the background key, or the main one. */
  openRouterKey: boolean;
  local: LocalFacts;
  onRoute: (role: ListRole, route: RouteView) => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const switched = useRef(false);
  const { assistant: route, assistantOwn: own, background } = routes;

  // The button that was pressed is gone once the section redraws: focus goes to its heading.
  useEffect(() => {
    if (!switched.current) return;
    switched.current = false;
    box.current?.querySelector("h2")?.focus();
  }, [own]);

  async function choose(next: boolean) {
    setAsking(false);
    setBusy(true);
    onError(null);
    try {
      await routeAssistantOwn(next);
      switched.current = true;
      await routes.reload();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // A list that kept everything off the cloud, about to follow one that doesn't, is asked about first.
  const companies = background ? cloudCompanies(background) : [];
  const leavesLocal = !!route && cloudCompanies(route).length === 0 && companies.length > 0;

  const where = route && (
    <div className="space-y-1 text-xs text-ink2">
      <p>{assistantDataLine(route)}</p>
      {own && <StillSends line={backgroundStillSends(route, background)} />}
    </div>
  );

  if (!route) return null;
  return (
    <div ref={box} className="space-y-2">
      {own ? (
        <RoleRoute
          role="assistant"
          route={route}
          dp={dp}
          openRouterKey={openRouterKey}
          local={local}
          helpId="settings-assistant-models"
          onRoute={onRoute}
          onChanged={() => void routes.reload()}
          onError={onError}
          notes={false}
        />
      ) : (
        <section
          id="sec-ai-route-assistant"
          aria-labelledby="ai-assistant-heading"
          data-help="settings-assistant-models"
        >
          <h2
            id="ai-assistant-heading"
            tabIndex={-1}
            className="pm-h3 font-head text-sm font-semibold text-ink"
          >
            {sectionName("assistant")}
          </h2>
          <p className="mt-1 text-xs text-ink3">{say("The same as Background.")}</p>
        </section>
      )}
      {where}
      <Button
        type="button"
        variant={own ? "tertiary" : "secondary"}
        size="sm"
        disabled={busy}
        onClick={() => (own && leavesLocal ? setAsking(true) : void choose(!own))}
      >
        {own ? say("Use the same as Background") : say("Choose the assistant's own models")}
      </Button>
      <ConfirmDialog
        open={asking}
        title={say("Let the assistant use the cloud?")}
        confirmLabel={say("Use the same as Background")}
        initialFocus="cancel"
        onConfirm={() => void choose(false)}
        onClose={() => setAsking(false)}
      >
        <p>
          {say(
            "The assistant keeps to your local model now. Background's list also uses {join}, so what the assistant reads could go there.",
            { join: sayCommas(companies) },
          )}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function StillSends({ line }: { line: string | null }) {
  return line ? <p>{line}</p> : null;
}
