// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { tintedBadge } from "../kit/ui/tone";
import type { LocalLlmStatus } from "../lib/types";
import { localEndpointState, LOCAL_STATE_LABEL, LOCAL_STATE_TOKEN } from "../lib/localStatus";
import { inOllamaCloud } from "../lib/ollamaCloud";
import { composerPowerTitle, powerTag } from "../lib/powerRoute";
import { say } from "../kit/lib/words";

/**
 * A compact "Local · <state>" pill for the chat composer, next to the context meter. Renders
 * NOTHING (zero pixels) unless a local endpoint is configured — a cloud-only user sees no change at
 * all. States mirror the Local AI tab's status chip: connected / resting (using cloud) / unreachable.
 *
 * While the On battery policy has moved chat to the cloud (#432) it reads "Cloud · on battery"
 * instead, in neutral ink: "Local · connected" would be true of the server and false of the reply,
 * and the status colours are the health family — a policy the user chose is not a warning.
 */
export function ProviderChip({ status }: { status: LocalLlmStatus | null }) {
  const state = localEndpointState(status);
  if (state === null) return null;
  // Only ever true for a configured endpoint, so the zero-pixel return above still covers it.
  const onBattery = powerTag(status, "chat") === "on_battery";

  const label = onBattery ? say("on battery") : LOCAL_STATE_LABEL[state];
  const token = onBattery ? "--ink3" : LOCAL_STATE_TOKEN[state];
  // A chat model in Ollama's cloud is never called local; the state beside it is the server's.
  const inCloud = !onBattery && inOllamaCloud(status?.chat_local_model);

  return (
    <span
      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs font-medium"
      style={tintedBadge(token)}
      title={
        onBattery
          ? composerPowerTitle(status?.power?.chat.local_model ?? null)
          : inCloud
            ? say(
                "Chat's model runs in Ollama's cloud, through your model server. Manage it in Settings → AI & Models",
              )
            : say("Local model endpoint status — manage it in Settings → AI & Models")
      }
    >
      <span className="opacity-80">
        {onBattery ? say("Cloud") : inCloud ? "Ollama" : say("Local")}
      </span>
      <span>·</span>
      {label}
    </span>
  );
}
