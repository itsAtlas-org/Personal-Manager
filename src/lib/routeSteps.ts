// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the first-run setup and the Local AI cards do to a role's list, said as list edits.
//
// WHY THIS FILE EXISTS. These places used to call their own setters (a role's provider, its models
// and auto-switch, its routing word), each a second way to write what the list now owns. They make
// the same edits the editor's buttons make, one command each, and every command is checked in Rust
// (a provider must be on, keyed and not paused; this computer needs Local AI on and a model), so
// nothing here is trusted and a refused step stops the sequence with Rust's own sentence.
//
// Each helper reads the list as it is NOW between steps, so an index read earlier never decides
// which row goes: the same rule the backup box keeps.

import { adoptRoles, eligibleProviders, readsFree } from "./directProviders";
import {
  directProvidersState,
  getSettings,
  hasOpenRouterKey,
  promoteEntry,
  routeAdd,
  routeMove,
  routeRemove,
  routeStatus,
} from "./ipc";
import type { CloudProviderId, RoleName, RouteRow } from "./types";

/** Where a role's answers come from, in the older routing words the Local AI cards still speak (and the
 *  one they have no word for: the cloud first, this computer when it can't answer). */
export type Where = "cloud" | "local" | "local-then-cloud" | "cloud-then-local";

async function rowsOf(role: RoleName): Promise<RouteRow[]> {
  const now = await routeStatus();
  return (role === "chat" ? now.chat : now.background).entries;
}

/** Take out every row `drop` names, last first so the rows still to come keep their places, and
 *  never the last row standing (a list is never emptied: Rust refuses it too). */
async function takeOut(role: RoleName, drop: (row: RouteRow) => boolean): Promise<void> {
  const rows = await rowsOf(role);
  let left = rows.length;
  for (let i = rows.length - 1; i >= 0 && left > 1; i--) {
    if (!drop(rows[i])) continue;
    await routeRemove(role, i, rows[i].key);
    left -= 1;
  }
}

/**
 * A role goes to one provider, as the role's provider setting used to do it: that provider's row
 * takes the place of the cloud rows (where the first of them stood, so this computer's row keeps
 * its place) and the other cloud rows go. `model` is the provider's own default for the role
 * (`DirectRoleView.model`, or the OpenRouter model the wizard starts a role with). OpenRouter's rows
 * the list already holds stay as they are: they ARE what "OpenRouter answers this role" means.
 * Every step is a list edit Rust checks again (provider on, keyed and not paused).
 */
export async function adoptProvider(
  role: RoleName,
  provider: CloudProviderId,
  model: string,
): Promise<void> {
  const rows = await rowsOf(role);
  const cloud = rows.findIndex((r) => r.kind === "cloud");
  const already =
    provider === "openrouter"
      ? rows.some((r) => r.provider === "openrouter")
      : rows.some((r) => r.provider === provider && r.model === model);
  if (!already) await routeAdd(role, provider, model, null, cloud < 0 ? null : cloud);
  await takeOut(
    role,
    (row) =>
      row.kind === "cloud" &&
      (provider === "openrouter"
        ? row.provider !== "openrouter"
        : !(row.provider === provider && row.model === model)),
  );
}

/** OpenRouter's default model: what a role with no cloud row at all gets back (mirrors
 *  `settings::DEFAULT_MODEL`; a Rust test keeps the two the same). */
export const OPENROUTER_DEFAULT_MODEL = "inclusionai/ling-2.6-flash";

/**
 * Put a cloud row back at the end of a list that holds only this computer. Which row, in order:
 * the provider and model the role reads as its cloud answer today (a role nobody has edited still
 * carries its older provider setting there); else OpenRouter's first saved model; else, for a
 * person with no OpenRouter key whose own provider key took this role in the setup (going to this
 * computer alone took that row out), the provider the setup would give the role again
 * (`adoptRoles`, so a free key never takes Background); else OpenRouter's default. It is an ADD,
 * not `route_reset`: Reset deliberately writes nothing on a list that is only this computer (a
 * cloud row there is one the person never chose), so the person's own "use the cloud" click is
 * what adds it, and Rust asks the provider's gate again.
 */
async function cloudBack(role: RoleName): Promise<void> {
  const s = await getSettings();
  const provider = role === "chat" ? s.chat_provider : s.background_provider;
  const head = role === "chat" ? s.chat_cloud_model : s.background_cloud_model;
  const saved = (role === "chat" ? s.chat_models : s.background_models)[0];
  if (provider !== "openrouter" && head) {
    await routeAdd(role, provider, head, null, null);
    return;
  }
  if (!head && !saved && !(await hasOpenRouterKey())) {
    const state = await directProvidersState();
    // A paid key before a free one (each group in the provider list's own order): a free key's
    // content may be used for training, so when two keys could take the role, the one that was
    // taking it (the paid one) comes back, never the free one that merely sorts first.
    const eligible = eligibleProviders(state);
    const ordered = [...eligible.filter((v) => !readsFree(v)), ...eligible.filter(readsFree)];
    for (const view of ordered) {
      if (!adoptRoles(view).includes(role) || !view.roles[role].model) continue;
      await routeAdd(role, view.provider, view.roles[role].model, null, null);
      return;
    }
  }
  await routeAdd(role, "openrouter", head ?? saved ?? OPENROUTER_DEFAULT_MODEL, null, null);
}

/**
 * Where this computer sits in a role's list, in the three older words:
 * - `cloud`: this computer's row goes (a list with only that row gets its cloud row back first, so
 *   the role is never left with nothing and the "pick a model" wait ends);
 * - `local`: this computer answers alone, so every cloud row goes;
 * - `local-then-cloud`: this computer first and the cloud rows behind it (a list that had none
 *   gets one back first);
 * - `cloud-then-local`: the cloud rows first and this computer last.
 * A role that already reads that way is left exactly as it is.
 */
export async function placeThisComputer(role: RoleName, where: Where): Promise<void> {
  const rows = await rowsOf(role);
  const at = rows.findIndex((r) => r.kind === "local");
  const hasCloud = rows.some((r) => r.kind === "cloud");
  if (where === "cloud") {
    if (at < 0) return;
    // Add before remove, so the list is never empty between the two steps.
    if (!hasCloud) await cloudBack(role);
    await routeRemove(role, at, rows[at].key);
    return;
  }
  if (where === "local-then-cloud") {
    if (at === 0 && hasCloud) return;
    if (!hasCloud) await cloudBack(role);
    if (at !== 0) await promoteEntry(role, "local", "");
    return;
  }
  if (where === "cloud-then-local") {
    if (!hasCloud) await cloudBack(role);
    const now = await rowsOf(role);
    const here = now.findIndex((r) => r.kind === "local");
    if (here < 0) await routeAdd(role, "local", "", null, null);
    else if (here !== now.length - 1) await routeMove(role, here, now.length - 1, now[here].key);
    return;
  }
  // "local": this computer first, then no cloud row at all.
  await promoteEntry(role, "local", "");
  await takeOut(role, (row) => row.kind === "cloud");
}
