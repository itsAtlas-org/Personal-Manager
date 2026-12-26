// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a model on the person's own server really runs in Ollama's cloud, and what PM calls it
// then. Ollama lists such models beside the ones on the computer, and what they read leaves it, so
// no screen may call one "This computer" or "local". This is the page's one copy of the rule.

import { useSyncExternalStore } from "react";

import type { LocalServedModel } from "./types";

export const OLLAMA_CLOUD = "Ollama's cloud";
export const YOUR_CLOUD_MODEL = `your model in ${OLLAMA_CLOUD}`;

/** Whether an Ollama id asks for the cloud by its tag: `gpt-oss:cloud`, `gpt-oss:120b-cloud`. The
 *  same rule as `names_a_cloud_model` in `src-tauri/src/openai_compat.rs`, with the same test cases:
 *  change the two together. */
export function namesACloudModel(id: string): boolean {
  const colon = id.lastIndexOf(":");
  if (colon < 0) return false;
  const tag = id
    .slice(colon + 1)
    .trim()
    .toLowerCase();
  return tag === "cloud" || (tag.endsWith("-cloud") && !tag.includes("/"));
}

// The server's last list, kept so a model copied to a name without the tag is still known away from
// the screen that read it. One server is connected at a time, so each list replaces the last.
let remembered: readonly LocalServedModel[] = [];
const listeners = new Set<() => void>();

export function rememberServed(served: readonly LocalServedModel[]): void {
  const key = (list: readonly LocalServedModel[]) =>
    list
      .filter((m) => m.cloud)
      .map((m) => m.id)
      .join("\n");
  const changed = key(served) !== key(remembered);
  remembered = served;
  if (changed) listeners.forEach((tell) => tell());
}

function subscribe(tell: () => void): () => void {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

/** The remembered list. Calling it redraws the component when what is in the cloud changes. */
export function useServedList(): readonly LocalServedModel[] {
  return useSyncExternalStore(subscribe, () => remembered);
}

/** The tag says so, or a list of the server's does: the one given, or the one remembered. The tag
 *  answers before a list has been read, and when the server can't be reached. */
export function inOllamaCloud(
  model: string | null | undefined,
  served: readonly LocalServedModel[] = remembered,
): boolean {
  if (!model) return false;
  return (
    namesACloudModel(model) ||
    [served, remembered].some((list) => list.some((m) => m.id === model && m.cloud))
  );
}

/** What a sentence calls the model or models a person chose in Local AI: theirs on the computer,
 *  theirs in Ollama's cloud, or one of each. Empty slots don't count. */
export function localModelWords(models: readonly (string | null | undefined)[]): string {
  const named = models.filter((m): m is string => !!m);
  const cloud = named.filter((m) => inOllamaCloud(m));
  if (cloud.length === 0) return "your local model";
  return cloud.length === named.length ? YOUR_CLOUD_MODEL : "your Local AI models";
}
