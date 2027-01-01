// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useRef, useState } from "react";

import {
  adoptRoles,
  BACKGROUND_NOT_SET_UP,
  directInfo,
  eligibleProviders,
  providerView,
  wizardModelsLine,
} from "../../lib/directProviders";
import { routeAdd, routeRemove, routeStatus } from "../../lib/ipc";
import { type BackupOffer, backupOffer } from "../../lib/roleRoute";
import { adoptProvider } from "../../lib/routeSteps";
import type { CloudProviderId, DirectProvidersState, RoleName } from "../../lib/types";
import type { UseDirectProviders } from "../../lib/useDirectProviders";
import { useRoutes } from "../../lib/useRoutes";
import { DirectProviderCard } from "./DirectProviderCard";
import { say } from "../../kit/lib/words";

const ROLES: RoleName[] = ["chat", "background"];

/** The companies whose own key PM takes, in setup's order, and the models a key there is for. */
const SHORT: Partial<Record<CloudProviderId, { name: string; line: string }>> = {
  anthropic: { name: "Anthropic", line: say("For Claude") },
  openai: { name: "OpenAI", line: say("For GPT") },
  gemini: { name: "Google", line: say("For Gemini") },
};
const ORDER = Object.keys(SHORT);

/**
 * Setup's rows for a company's own key, under OpenRouter's: the same card as Settings (off until the
 * person turns it on, with its warning), and the one-click backup offer once a key has checked out.
 * The card writes through IPC the moment a key is checked, so nothing here waits for "Get started".
 *
 * With no OpenRouter key the roles are pointed at the new provider the moment its key is good,
 * because "Get started" would otherwise finish onboarding with an app that has nothing to answer
 * with. With one, both roles stay on OpenRouter, the default, and the person changes them on
 * the next page (this block has no setter of its own for a role's provider).
 */
export function OnboardingDirectKey({
  dp,
  hasOpenRouterKey,
  openRouterModels = {},
  onError,
  keepRoutes = false,
}: {
  dp: UseDirectProviders;
  /** An OpenRouter key is saved or typed in the wizard. */
  hasOpenRouterKey: boolean;
  /** The model each role would use on OpenRouter (the first of the wizard's own lists), which the
   *  backup offer adds behind a provider of the person's own. */
  openRouterModels?: { chat?: string; background?: string };
  onError: (message: string | null) => void;
  /** Setup run again over a vault in use: a saved key moves no role. */
  keepRoutes?: boolean;
}) {
  const [saved, setSaved] = useState(false);
  const routes = useRoutes();
  // The checkbox the person ticked: the offer as it was when they ticked it (the live offer goes
  // away the moment its rows exist), and the rows it added, so unticking can take them out again.
  const [ticked, setTicked] = useState<BackupOffer | null>(null);
  const busy = useRef(false);
  const state = dp.state;
  if (!state) return null;
  const eligible = eligibleProviders(state);
  const ordered = [...state.providers].sort(
    (a, b) => ORDER.indexOf(a.provider) - ORDER.indexOf(b.provider),
  );
  const live = backupOffer(state, hasOpenRouterKey, routes, openRouterModels);
  const offer = ticked ?? live;

  /** Ticking adds the other provider's default row behind the role's own, through the same list
   *  edit as the editor (which checks it again). Unticking takes those rows out. Nothing is added
   *  unless this is ticked. */
  async function toggleBackup(on: boolean) {
    if (!offer || busy.current) return;
    busy.current = true;
    onError(null);
    /** Take the rows this offer adds out of the lists as they are NOW (an index read earlier may have
     *  moved). A row that is the list's only one stays: a list is never emptied. */
    async function takeOut(rows: BackupOffer["rows"]) {
      const now = await routeStatus();
      for (const r of rows) {
        const list = r.role === "chat" ? now.chat : now.background;
        const key = `${offer!.to}:${r.model}`;
        const at = list.entries.findIndex((e) => e.key === key);
        if (at >= 0 && list.entries.length > 1) await routeRemove(r.role, at, key);
      }
    }
    const added: BackupOffer["rows"] = [];
    try {
      if (on) {
        for (const r of offer.rows) {
          await routeAdd(r.role, offer.to, r.model);
          added.push(r);
        }
        setTicked(offer);
      } else {
        await takeOut(offer.rows);
        setTicked(null);
      }
    } catch (e) {
      onError(String(e));
      // A half-done tick is put back, so the box and the lists agree.
      try {
        await takeOut(added);
      } catch {
        /* the next read shows what is there */
      }
    } finally {
      busy.current = false;
      await routes.reload();
      await dp.reload();
    }
  }

  /** The model a role starts with on a provider of the person's own: its default for the role. */
  function modelFor(
    provider: CloudProviderId,
    role: RoleName,
    from: DirectProvidersState | null,
  ): string {
    const model = from && providerView(from, provider)?.roles[role].model;
    if (!model) throw new Error(say("PM has no model for that provider."));
    return model;
  }

  async function adopt(provider: CloudProviderId, next: DirectProvidersState | null) {
    setSaved(true);
    if (keepRoutes || hasOpenRouterKey || !next) return;
    try {
      // A paid key takes both roles. A key that reads as free takes CHAT only: pointing background
      // at it would send documents to be trained on with no choice made (S8). A key that can't be
      // picked at all (paused, out of credit) takes neither.
      const take = adoptRoles(providerView(next, provider));
      for (const role of ROLES) {
        if (take.includes(role) && next.roles[role].effective === "openrouter") {
          await adoptProvider(role, provider, modelFor(provider, role, next));
        }
      }
      await dp.reload();
      // The roles moved: the lists are read again, and a tick made before it no longer stands (the
      // move replaced the cloud rows).
      setTicked(null);
      await routes.reload();
    } catch (e) {
      onError(String(e));
    }
  }

  return (
    <div>
      <div>
        {ordered.map((view) => {
          const info = directInfo(view.provider);
          if (!info) return null;
          return (
            <div key={view.provider}>
              <DirectProviderCard
                info={info}
                short={SHORT[view.provider]}
                view={view}
                reload={dp.reload}
                orKey={{ chat: hasOpenRouterKey, background: hasOpenRouterKey }}
                onError={onError}
                onKeySaved={(_r, next) => void adopt(view.provider, next)}
              />
              {saved && view.key === "present" && (
                <p className="text-xs font-medium text-st-track">
                  {say("✓ Saved to your keychain.")}
                </p>
              )}
            </div>
          );
        })}
        {eligible.length > 0 && (
          <div className="mt-2 space-y-2">
            {eligible.map((p) => {
              const line = wizardModelsLine(
                p,
                p.roles.chat.uses_this_provider,
                p.roles.background.uses_this_provider,
              );
              return line ? (
                <p key={p.provider} className="text-xs text-ink4">
                  {line}
                </p>
              ) : null;
            })}
            {/* A free key took chat only, and nothing else answers background work yet. */}
            {!hasOpenRouterKey && state.roles.background.effective === "openrouter" && (
              <p className="text-xs text-st-due">{BACKGROUND_NOT_SET_UP}</p>
            )}
            {/* Unticked, and shown only where the other provider could answer at once: nothing is
                added unless the person ticks it. */}
            {offer && (
              <label className="flex cursor-pointer items-start gap-2 text-sm text-ink2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                  checked={ticked !== null}
                  onChange={(e) => void toggleBackup(e.target.checked)}
                />
                <span>{offer.text}</span>
              </label>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
