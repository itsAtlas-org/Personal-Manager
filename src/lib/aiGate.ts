// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AiProviderStatus } from "./types";

/**
 * Whether PM has an AI provider ready, so the first-run onboarding wizard can be dismissed (#295).
 * ANY one suffices: a cloud key, a configured local endpoint, or an explicit "set up AI later".
 * Pure. Existing keyed users satisfy `has_cloud_key`, so this is a strict SUPERSET of the old
 * key-only gate — no migration, no backfill, and a keyed user who later deletes the key falls back
 * to the wizard exactly as before.
 *
 * A first set-up that was begun and left (`setup_left`) goes on first, whatever it has set up already.
 *
 * `has_cloud_key` and `local_configured` are CHAT's, deliberately: onboarding asks "can PM answer a
 * chat?". Background work asks [`backgroundAiReady`] instead.
 */
export function aiReady(s: AiProviderStatus): boolean {
  if (s.setup_left) return false;
  return s.onboarding_done || s.has_cloud_key || s.local_configured;
}

/**
 * Whether background work (filing suggestions) has a model to run on. It asks the Background role
 * alone, since either role can have one without the other: a local model for one role only, or a
 * restore that leaves Chat on OpenRouter and Background on your own provider with no key here.
 */
export function backgroundAiReady(s: AiProviderStatus): boolean {
  return s.background_has_cloud_key || s.background_local_configured;
}
