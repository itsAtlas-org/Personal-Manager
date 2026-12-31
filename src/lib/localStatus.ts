// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { LocalLlmStatus } from "./types";
import { say } from "../kit/lib/words";

/** The health of a configured local endpoint. `resting` = inside the dead-host cooldown (repeated
 *  failures), during which background work goes to cloud until it lifts. `resting_background` =
 *  only background work is leaving it alone, after several slow replies; chat isn't affected. */
export type LocalEndpointState = "connected" | "resting" | "resting_background" | "unreachable";

/**
 * Classify a local-endpoint status snapshot into its health, or `null` when no endpoint is
 * configured — the caller renders NOTHING in that case (the zero-pixel contract: a cloud-only user
 * never sees the provider surfaces). Pure, so the chat sidebar line, the composer ProviderChip and
 * the tests all agree on the mapping.
 */
export function localEndpointState(status: LocalLlmStatus | null): LocalEndpointState | null {
  if (!status || !status.configured) return null;
  if (status.in_cooldown) return "resting";
  if (!status.reachable) return "unreachable";
  return status.background_cooldown_remaining_s > 0 ? "resting_background" : "connected";
}

/**
 * The words each endpoint state gets.
 *
 * One table because the two surfaces reading it had already drifted: the composer chip said
 * "resting (using cloud)" while the sidebar line said "resting - using cloud", and the test that
 * exists to stop exactly that asserted only the substring both happened to share. A shared
 * classifier does not make shared copy; this does.
 */
export const LOCAL_STATE_LABEL: Record<LocalEndpointState, string> = {
  connected: say("connected"),
  resting: say("resting (using cloud)"),
  resting_background: say("resting for background work"),
  unreachable: say("unreachable"),
};

/** The design-system status token (colour var) for each state: quick=green, look=amber, due=red. */
export const LOCAL_STATE_TOKEN: Record<LocalEndpointState, string> = {
  connected: "--st-quick",
  resting: "--st-look",
  resting_background: "--st-look",
  unreachable: "--st-due",
};
