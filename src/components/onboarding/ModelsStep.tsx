// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "Which model does what?": for chat, background work and the assistant, the model PM asks first
// and the one it asks when that can't answer. They are the first two rows of each job's list in Settings,
// and every choice is an edit of that list, checked in Rust. What the keys and this computer can't run
// isn't offered.

import { useState } from "react";

import { directPickerRows, isEligible, providerName } from "../../lib/directProviders";
import { routeAdd, routeAssistantOwn, routeMove, routeRemove, routeStatus } from "../../lib/ipc";
import { needsCloudAsk } from "../../lib/ollamaCloud";
import { plainModelName } from "../../lib/plainModelName";
import { assistantDataLine, rowName } from "../../lib/roleRoute";
import type { CloudProviderId, ListRole, RouteRow, RouteView } from "../../lib/types";
import type { UseDirectProviders } from "../../lib/useDirectProviders";
import { useRoutes } from "../../lib/useRoutes";
import { CloudModelDialog, type CloudAsk } from "../localai/CloudModelDialog";
import { AddModelPicker } from "../settings/AddModelPicker";
import { useLocalFacts } from "../settings/useLocalFacts";
import { Button, Select } from "../ui";
import { say } from "../../kit/lib/words";

const JOBS: { role: ListRole; name: string; line: string }[] = [
  { role: "chat", name: say("Chat"), line: say("Answers when you ask") },
  { role: "background", name: say("Background"), line: say("Sorts and sums up, all day") },
  { role: "assistant", name: say("Assistant"), line: say("Plans your day, reads all of PM") },
];

type Provider = CloudProviderId | "local";

/** Settings names its own panels here; setup has the page before this one. */
const NO_LOCAL = say("No model on this computer yet. Go back to set one up.");
interface Offer {
  key: string;
  provider: Provider;
  model: string;
  name: string;
}
const MORE = "more";
const NONE = "none";

const keyOf = (provider: Provider, model: string) =>
  provider === "local" ? "local" : `${provider}:${model}`;

/** A model and who is asked for it. */
const named = (provider: Provider, name: string) =>
  provider === "local"
    ? name
    : say("{model}, {company}", { model: name, company: providerName(provider) });

/** `slot` (0, 1) of a job's list becomes `to`, or goes. Worked out from the list as it is now. */
async function put(role: ListRole, slot: number, to: Omit<Offer, "name" | "key"> | null) {
  const now = await routeStatus();
  const rows = (role === "assistant" ? (now.assistant ?? now.background) : now[role]).entries;
  const old = rows[slot] as RouteRow | undefined;
  if (!to) {
    if (old && rows.length > 1) await routeRemove(role, slot, old.key);
    return;
  }
  const key = keyOf(to.provider, to.model);
  const at = rows.findIndex((r) => r.key === key);
  if (at === slot) return;
  if (at >= 0) {
    // Already in the list: the two change places.
    await routeMove(role, at, slot, key);
    return;
  }
  await routeAdd(role, to.provider, to.model, null, Math.min(slot, rows.length));
  if (old) await routeRemove(role, slot + 1, old.key);
}

export function ModelsStep({
  dp,
  openRouterKey,
  onKeys,
  onError,
}: {
  dp: UseDirectProviders;
  openRouterKey: boolean;
  /** Back to the keys. */
  onKeys: () => void;
  onError: (message: string | null) => void;
}) {
  const routes = useRoutes();
  const facts = useLocalFacts(routes.assistantOwn);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState<{ role: ListRole; slot: number } | null>(null);
  const [cloudAsk, setCloudAsk] = useState<CloudAsk | null>(null);

  const lists: Record<ListRole, RouteView | null> = {
    chat: routes.chat,
    background: routes.background,
    assistant: routes.assistant ?? routes.background,
  };

  /** What `role` can be given: what stands in any list, this computer, and the models of each key. */
  function offers(role: ListRole): Offer[] {
    const out = new Map<string, Offer>();
    const offer = (provider: Provider, model: string, name: string) => {
      const key = keyOf(provider, model);
      if (!out.has(key)) out.set(key, { key, provider, model, name });
    };
    const from = (row: RouteRow) =>
      offer(
        row.provider,
        row.model,
        named(
          row.provider,
          rowName(row.kind === "local" ? { ...row, name: plainModelName(row.name) } : row),
        ),
      );
    lists[role]?.entries.forEach(from);
    for (const list of Object.values(lists))
      list?.entries.filter((r) => r.kind === "cloud").forEach(from);
    const local = facts[role];
    if (local.on && local.model)
      offer(
        "local",
        "",
        rowName({
          name: plainModelName(local.model),
          model: local.model,
          provider: "local",
          local_elsewhere: local.elsewhere,
        }),
      );
    for (const view of dp.state?.providers ?? []) {
      if (!isEligible(view)) continue;
      for (const m of directPickerRows(view))
        offer(view.provider, m.id, named(view.provider, m.name));
    }
    return [...out.values()].filter(
      (o) =>
        o.provider !== "openrouter" ||
        openRouterKey ||
        lists[role]?.entries.some((e) => e.key === o.key),
    );
  }

  async function change(role: ListRole, slot: number, to: Omit<Offer, "name" | "key"> | null) {
    setBusy(true);
    onError(null);
    try {
      // The assistant is on Background's list until it is given something of its own.
      if (role === "assistant" && !routes.assistantOwn) await routeAssistantOwn(true);
      await put(role, slot, to);
    } catch (e) {
      onError(String(e));
      throw e;
    } finally {
      await routes.reload();
      setBusy(false);
    }
  }

  function choose(role: ListRole, slot: number, value: string, from: Offer[]) {
    if (value === MORE) {
      onError(null);
      setMore({ role, slot });
      return;
    }
    const to = value === NONE ? null : from.find((o) => o.key === value);
    if (to === undefined) return;
    const go = () => void change(role, slot, to).catch(() => {});
    // A job left to this computer alone is asked about when the model runs in Ollama's cloud.
    const first = lists[role]?.entries[0];
    if (!to && first?.kind === "local" && needsCloudAsk(first.model))
      setCloudAsk({ model: first.model, roles: [role], removingRow: true, go });
    else go();
  }

  return (
    <section aria-label={say("Your models")} className="setup-panel">
      <div className="divide-y divide-rule">
        {JOBS.map(({ role, name, line }) => {
          const list = lists[role];
          const from = offers(role);
          const select = (slot: 0 | 1) => {
            const label = slot === 0 ? say("First") : say("If it can’t");
            return (
              <label className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2 text-sm text-ink3">
                {label}
                <Select
                  aria-label={
                    slot === 0
                      ? say("{job}, first", { job: name })
                      : say("{job}, if it can’t", { job: name })
                  }
                  value={list?.entries[slot]?.key ?? NONE}
                  disabled={busy || !list}
                  onChange={(e) => choose(role, slot, e.target.value, from)}
                  className="w-full"
                >
                  {(slot === 1 || !list?.entries.length) && (
                    <option value={NONE}>{say("Nothing else")}</option>
                  )}
                  {from.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.name}
                    </option>
                  ))}
                  {openRouterKey && <option value={MORE}>{say("More models…")}</option>}
                </Select>
              </label>
            );
          };
          return (
            <div key={role} className="grid gap-x-8 gap-y-3 py-4 first:pt-0 sm:grid-cols-[2fr_3fr]">
              <div>
                <h2 className="text-base font-semibold text-ink">{name}</h2>
                <p className="text-sm text-ink3">{line}</p>
                {/* The assistant reads everything, so where that goes is always said. */}
                {role === "assistant" && list && (
                  <p className="mt-1 text-xs text-ink2">{assistantDataLine(list)}</p>
                )}
              </div>
              <div className="space-y-2">
                {select(0)}
                {select(1)}
              </div>
            </div>
          );
        })}
      </div>
      {routes.failed && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-ink3">
          <span>{say("PM couldn't read this list.")}</span>
          <Button size="sm" variant="secondary" onClick={() => void routes.reload()}>
            {say("Try again")}
          </Button>
        </div>
      )}
      <div className="-ml-2">
        <Button variant="tertiary" onClick={onKeys}>
          {say("Missing a model? Add a key")}
        </Button>
      </div>
      {more && (
        <AddModelPicker
          role={more.role}
          open
          entries={lists[more.role]?.entries ?? []}
          dp={
            dp.state
              ? { ...dp.state, providers: dp.state.providers.filter((p) => isEligible(p)) }
              : null
          }
          openRouterKey={openRouterKey}
          local={{ ...facts[more.role], where: { off: NO_LOCAL, noModel: NO_LOCAL } }}
          subtitle={
            more.slot === 0
              ? say("PM asks it first.")
              : say("PM asks it when the first can’t answer.")
          }
          onClose={() => setMore(null)}
          onAdd={async (provider, model) => {
            await change(more.role, more.slot, { provider, model });
            setMore(null);
          }}
        />
      )}
      <CloudModelDialog ask={cloudAsk} onClose={() => setCloudAsk(null)} />
    </section>
  );
}
