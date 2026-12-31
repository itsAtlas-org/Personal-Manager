// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a speed estimate is worded, wherever it is shown — from what it was worked out from.
//
// The figure is an estimate (fit.rs, `tokens_per_sec`), and stays one until Measure speed has timed a
// model on this computer (#1305): then the backend multiplies it by what that found, and marks the
// figure with `speed_correction`. Only a marked figure is said to be corrected. The estimate is memory
// bandwidth divided by the bytes the model file says each token reads. On a discrete graphics card
// that is scaled by how fast ten builds of eight models really ran on one laptop card PM tested
// (07-10-2026),
// where it came within -10.9% to +23.0% of each (leave-one-out 8.4% mean, 26.6% worst): within 12%
// of all but gemma 3 4b, whose figure was 23% too high. That card spends most replies, a chat reply
// from idle among them, on a reduced power budget (a fixed 1552 MHz), and the figure is fitted
// there; when it got its full power it ran 1.19-1.38x faster, so a desktop card, or a laptop that
// keeps its card at full power, may well beat the figure. From system RAM it rests on a typical
// bandwidth and can be wrong either way. Every figure says "about"; on memory shared with the
// processor PM puts no number on it at all, unless a measurement corrected it. No "~" anywhere: the
// copy says how far to trust the figure in words, beside it.

import { formatDate } from "../../lib/format";
import type {
  LocalChatSpeed,
  LocalFitResult,
  LocalHardware,
  LocalRecommendation,
  LocalSpeedMeasurement,
} from "../../lib/types";
import { say, sayCount } from "../../kit/lib/words";

/** The line under a list of models, never folded: what every speed figure in it is. */
export const SPEED_LIST_NOTE = say(
  "Speeds are PM's estimates, not measurements on this computer: from published or typical memory speeds, and on a graphics card scaled by how fast models really ran on one laptop graphics card PM tested. “What do these numbers mean?” explains each one.",
);
/** The same once a figure in the list is a corrected one. */
export const SPEED_LIST_NOTE_MEASURED = say(
  "Some speeds are corrected by your measurements on this computer. The others are PM's estimates: from published or typical memory speeds, and on a graphics card scaled by how fast models really ran on one laptop graphics card PM tested. “What do these numbers mean?” explains each one.",
);

/** The note for these models, by the figures their cards show. A measurement by itself is no reason:
 *  on a small graphics card most of the list runs from system memory, which it doesn't correct. */
export function speedListNote(models: readonly Pick<LocalRecommendation, "fit" | "gpu">[]): string {
  const corrected = models.some(
    (m) => m.fit.speed_correction || (m.gpu.kind === "split" && m.gpu.fit.speed_correction),
  );
  return corrected ? SPEED_LIST_NOTE_MEASURED : SPEED_LIST_NOTE;
}

type SpeedFit = Pick<LocalFitResult, "est_tokens_per_sec" | "speed_basis" | "speed_correction">;

/** "about 71 tok/s" | "speed not estimated", or null when there is no figure. The whole number is
 *  the one the chat floor is compared on (fit.rs `shown_tps`), so a card never says "about 30" beside
 *  "under 30". */
export function speedShort(fit: SpeedFit): string | null {
  const n = fit.est_tokens_per_sec;
  switch (fit.speed_basis) {
    case "gpu_published":
    case "gpu_typical":
    case "system":
      return n == null ? null : say("about {n} tok/s", { n: n.toFixed(0) });
    case "shared":
      if (n == null || !fit.speed_correction) return say("speed not estimated");
      return say("about {n} tok/s", { n: n.toFixed(0) });
    default:
      return null;
  }
}

/** Said after either graphics-card sentence for a mixture-of-experts model: the card's figure for
 *  one is halved (fit.rs `MOE_GPU_FACTOR`), going by one published report rather than PM's own
 *  timing. */
const MOE_SUFFIX = ` ${say("This model is a mixture of experts, which PM hasn't timed: going by one published report, PM halves its figure again, so take it with a pinch of salt.")}`;

/** The kept measurements, and the model a figure is for. */
export interface MeasuredFor {
  repo: string;
  rows: readonly LocalSpeedMeasurement[];
}

/** A figure corrected by a measurement of the very model it is for. Its halving as a mixture of
 *  experts no longer matters then: the measurement stands in its place. */
function ownMeasurement(measured: MeasuredFor | undefined): string {
  const behind = (measured?.rows ?? []).filter(
    (m) => m.standing === "corrects" && m.repo === measured?.repo,
  );
  // Newest first, as the backend sends them.
  const newest = behind[0];
  if (!newest) return say("Corrected by your measurement of this model on this computer.");
  const date = formatDate(newest.measured_at);
  return behind.length === 1
    ? say("Corrected by your measurement of {name} on {date}.", { name: newest.name, date })
    : say("Corrected by your measurements of this model on this computer, the last on {date}.", {
        date,
      });
}

/**
 * Where the figure comes from and how far to trust it, as a sentence — or null when there is no
 * figure. Shown beside a figure, never folded: it is the half of the number that makes it honest.
 *
 * `moe`: the model reads fewer parameters per token than it holds, and on a graphics card PM halves
 * its figure on one published report, not a model it has timed — said on both card bases, and never
 * from system memory, where no such factor applies.
 *
 * `measured`: the measurements on this computer and which model the figure is for, to name the one
 * behind a corrected figure.
 */
export function speedLong(
  fit: SpeedFit,
  hw: Pick<LocalHardware, "gpu_bandwidth_gbps"> | null,
  { moe = false, measured }: { moe?: boolean; measured?: MeasuredFor } = {},
): string | null {
  const suffix = moe ? MOE_SUFFIX : "";
  if (fit.speed_correction && fit.speed_basis !== null) {
    if (fit.speed_correction.own) return ownMeasurement(measured);
    const onCard = fit.speed_basis === "gpu_published" || fit.speed_basis === "gpu_typical";
    return say(
      "PM's estimate for this model, corrected by your measurements on this computer.{x}",
      { x: onCard ? suffix : "" },
    );
  }
  switch (fit.speed_basis) {
    case "gpu_published": {
      const bw = hw?.gpu_bandwidth_gbps;
      return bw != null
        ? say(
            "PM's estimate, not a measurement on this computer: your graphics card's published memory speed ({bw} GB/s), scaled by how fast ten builds of eight models really ran on one laptop graphics card PM tested — there, it came within about a quarter of each, and within about 12% of all but one. That laptop runs its card on a reduced power budget for most replies, so on a desktop card, or a laptop that keeps its card at full power, replies may well come faster than this: at full power, that laptop's own card was about 1.2 to 1.4 times as fast.{suffix}",
            { bw: Math.round(bw), suffix },
          )
        : say(
            "PM's estimate, not a measurement on this computer: your graphics card's published memory speed, scaled by how fast ten builds of eight models really ran on one laptop graphics card PM tested — there, it came within about a quarter of each, and within about 12% of all but one. That laptop runs its card on a reduced power budget for most replies, so on a desktop card, or a laptop that keeps its card at full power, replies may well come faster than this: at full power, that laptop's own card was about 1.2 to 1.4 times as fast.{suffix}",
            { suffix },
          );
    }
    case "gpu_typical":
      // Said on its own (a machine has one basis), so it names the scaling rather than pointing at
      // the published-speed sentence for it.
      return say(
        "PM doesn't recognise your graphics card, so this assumes a typical memory speed (400 GB/s), scaled by how fast ten builds of eight models really ran on one laptop graphics card PM tested. Your card's memory speed could be half that, or double.{suffix}",
        { suffix },
      );
    case "system":
      return say(
        "From a typical memory speed (40 GB/s), not measured on this computer — a rough guide in either direction.",
      );
    case "shared":
      return say(
        "PM doesn't estimate speed on chips that share memory with the processor yet — how fast that memory is varies too much from chip to chip.",
      );
    default:
      return null;
  }
}

/** How long an answer of a few paragraphs (`speed.reply_tokens`) takes to stream at `tps`: "1 second"
 *  or "N seconds", never under one. */
export function replySecs(tps: number, speed: LocalChatSpeed): string {
  const n = Math.max(1, Math.round(speed.reply_tokens / tps));
  return sayCount(n, "{n} second", "{n} seconds");
}
