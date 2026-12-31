// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words for "Measure speed" (#1305), as pure readings of the tab's state, of the running job and
// of a stored result. Rust does the measuring and decides what a result may claim; this only words it.
//
// The six sentences the button is greyed out with are the ones Rust refuses in, and a Rust test
// (local_measure/tests.rs) holds the two equal.

import type { ReactNode } from "react";

import { formatDate } from "../../lib/format";
import type {
  LocalMeasure,
  LocalMeasureEnding,
  LocalServedModel,
  LocalSpeedMeasurement,
  LocalSpeedResidency,
  LocalSpeedStanding,
} from "../../lib/types";
import { say, sayWith } from "../../kit/lib/words";

export const NO_SERVER = say("Connect a model server first.");
export const ELSEWHERE = say(
  "Your model server is on another computer, so its speed says nothing about this one.",
);
export const NO_LIST = say(
  "Waiting for your server's list of models. If this stays, check that the server is running.",
);
export const NO_CHAT_MODEL = say("Your server has no chat model to measure yet.");
export const ONLY_CLOUD = say(
  "Your server's chat models all run in Ollama's cloud, so there is none on this computer to measure.",
);
export const ON_BATTERY = say(
  "This computer is on battery, which can slow it down. Plug in to measure.",
);
export const TESTING = say("A model test is running. Measure when it has finished.");
export const DOWNLOADING = say("A model is downloading. Measure when it has finished.");
/** Why a model test can't be started while a measurement runs. */
export const MEASURING = say("A speed measurement is running. Wait for it, or cancel it first.");
/** How a model Ollama hands on to its cloud is named, wherever it could pass for one that runs here. */
export const inCloudName = (model: string) => say("{model} (runs in Ollama's cloud)", { model });
/** Said under a role that has one chosen. */
export const CLOUD_READS = say("Ollama sends what this model reads to its own cloud.");

/** What the button is greyed out on. All of it is the tab's to know: the section only shows it. */
export interface MeasureGate {
  /** The stored config has been read. Until then nothing is known, so nothing is said. */
  configRead: boolean;
  configured: boolean;
  elsewhere: boolean;
  /** The server has answered with its list: before that, an empty one says nothing. */
  servedLoaded: boolean;
  models: readonly string[];
  cloudModels: readonly string[];
  battery: boolean;
  testing: boolean;
  downloading: boolean;
}

/** Why there is nothing to measure just now, or null. The first that applies, in the order the person
 *  can do something about it. */
export function whyNot(gate: MeasureGate): string | null {
  if (!gate.configRead) return null;
  if (!gate.configured) return NO_SERVER;
  if (gate.elsewhere) return ELSEWHERE;
  if (!gate.servedLoaded) return NO_LIST;
  if (gate.models.length === 0) return gate.cloudModels.length > 0 ? ONLY_CLOUD : NO_CHAT_MODEL;
  if (gate.battery) return ON_BATTERY;
  if (gate.testing) return TESTING;
  if (gate.downloading) return DOWNLOADING;
  return null;
}

/** The served models that can answer a chat on the server itself: an embedder has no chat speed. */
export function measurable(served: readonly LocalServedModel[]): string[] {
  return served.filter((m) => !m.embedding && !m.cloud).map((m) => m.id);
}

/** The chat models that run in Ollama's cloud, so there is nothing of this computer's to time. */
export function inTheCloud(served: readonly LocalServedModel[]): string[] {
  return served.filter((m) => !m.embedding && m.cloud).map((m) => m.id);
}

/** Chat's model if the server has it, else background's, else the first. */
export function defaultModel(
  models: readonly string[],
  chat: string | null | undefined,
  background: string | null | undefined,
): string | null {
  return [chat, background].find((m) => !!m && models.includes(m)) ?? models[0] ?? null;
}

/** What it costs, said before Start and again while it runs. */
const COST = say(
  "It takes about 3 minutes, longer on a slow computer. PM's background work and mods that use a model on this computer wait until it finishes. A chat that uses one stops it.",
);
export const INTRO = say("PM asks this model for three chat-sized answers and times them. {cost}", {
  cost: COST,
});
export const runningLine = (name: string) => say("Measuring {name}. {cost}", { name, cost: COST });
export const MAY_RELOAD = say("Your chat model may need to load again afterwards.");

export function phaseLine({ phase, run, runs }: LocalMeasure): string {
  switch (phase) {
    case "waiting":
      return say("Waiting for PM to finish other work…");
    case "loading":
      return say("Loading the model…");
    case "resting":
      return say("Letting the computer rest before run {run} of {runs}…", { run, runs });
    case "running":
      return say("Run {run} of {runs}…", { run, runs });
  }
}

/** The bar's figures: the runs behind it, out of all of them once the model is loaded. */
export function progressOf({ phase, run, runs }: LocalMeasure): {
  processed: number;
  total: number | null;
} {
  return {
    processed: Math.max(run - 1, 0),
    total: phase === "waiting" || phase === "loading" ? null : runs,
  };
}

/** `done` says nothing of its own: the stored result says it. */
const ENDINGS: Record<LocalMeasureEnding, string | null> = {
  done: null,
  chat: say("Stopped: you started a chat."),
  unplugged: say("Stopped: this computer was unplugged."),
  cancelled: say("Cancelled."),
  server_changed: say("Stopped: the model server changed."),
  switched_off: say("Stopped: Local AI was switched off."),
  released: say("Stopped: you asked for the graphics card back."),
  wait_timeout: say("PM's other work didn't finish within 5 minutes. Try again later."),
  server_failed: say("PM couldn't get what it needed from your server, so there's no result."),
  too_short: say(
    "PM couldn't time the answers: they were too short, or came too fast or too slowly. There's no result.",
  ),
  not_saved: say("PM couldn't save a result here, so nothing was kept."),
};

/** How a finished measurement with no result ended, or null. */
export function endingLine({ ending, detail }: LocalMeasure): string | null {
  if (ending === null) return null;
  // Rust sends a reason only when the model never loaded, which is not stopping partway.
  if (ending === "server_failed" && detail)
    return say("Your server couldn't run this model: {detail}", { detail });
  return ENDINGS[ending];
}

/** A result's first line. `figure` makes the speed stand out in it. */
export function headline(row: LocalSpeedMeasurement, figure: (speed: ReactNode) => ReactNode) {
  const parts = {
    b: figure,
    date: formatDate(row.measured_at),
    tps: row.tps.toFixed(0),
    name: row.name,
  };
  return row.this_computer
    ? sayWith("Measured on this computer on {date}: <b>{tps} tok/s</b> for {name}.", parts)
    : sayWith("Measured on another computer on {date}: <b>{tps} tok/s</b> for {name}.", parts);
}

export const NO_ESTIMATE = say(
  "PM has no estimate for this build, so there is nothing to compare against.",
);

/** PM's estimate for where the model ran, worded for it. Null where there is nothing to set beside
 *  the figure: a model on none of its shared graphics, or in a place PM couldn't see. */
const ESTIMATES: Record<LocalSpeedResidency, ((n: string) => string) | null> = {
  resident: (n) => say("PM's estimate was {n}.", { n }),
  spilled: (n) => say("PM's estimate, all on the graphics card, was {n}.", { n }),
  card_unused: (n) => say("PM's estimate for system memory was {n}.", { n }),
  system: (n) => say("PM's estimate for system memory was {n}.", { n }),
  graphics_unused: null,
  unknown: null,
};

export function estimateLine(row: LocalSpeedMeasurement): string | null {
  const worded = ESTIMATES[row.residency];
  // PM puts no estimate beside a model on shared memory, so here it says which figure this is. Only
  // for one wholly on the graphics: the figure is about that and nothing else.
  if (row.shared_memory)
    return row.residency === "resident" && row.build_known && row.estimate_tps !== null
      ? say(
          "PM's own figure, which it doesn't show by itself for shared memory, was {estimateTps}.",
          { estimateTps: row.estimate_tps.toFixed(0) },
        )
      : null;
  if (worded === null) return null;
  if (!row.build_known) return NO_ESTIMATE;
  return row.estimate_tps === null ? null : worded(row.estimate_tps.toFixed(0));
}

/** The estimate to one decimal, only beside a line that shows one. */
export function exactEstimate(row: LocalSpeedMeasurement): string | null {
  return estimateLine(row) === null || !row.build_known || row.estimate_tps === null
    ? null
    : row.estimate_tps.toFixed(1);
}

export function verdictLine(row: LocalSpeedMeasurement, floorTps: number): string | null {
  if (row.quick_enough === null) return null;
  return row.quick_enough
    ? say("Quick enough for chat.")
    : say("Slower than the {floorTps} tok/s chat needs.", { floorTps: floorTps.toFixed(0) });
}

/** What where it ran says about the figure. The two that send the person to their server are only
 *  true of this computer's. */
const RAN: Record<LocalSpeedResidency, ((row: LocalSpeedMeasurement) => string | null) | null> = {
  resident: null,
  system: null,
  spilled: (row) =>
    row.off_card_pct === null
      ? null
      : say("About {offCardPct}% of it ran from system memory, which slows it down.", {
          offCardPct: row.off_card_pct,
        }),
  card_unused: (row) =>
    row.this_computer
      ? say(
          "Your server isn't using your graphics card, so this ran on the processor. Check that it can see the card.",
        )
      : null,
  graphics_unused: (row) =>
    row.this_computer
      ? say("Your model server isn't using this computer's graphics, so this ran on the processor.")
      : null,
  unknown: () => say("PM can't see how your server loaded this model."),
};

/** The reasons `standingLine` gives that where it ran would give again. */
const SAID_OF_WHERE: readonly LocalSpeedStanding[] = [
  "spilled",
  "card_unused",
  "graphics_unused",
  "place_unknown",
];

/** What to know before trusting a result, each only when it is true, and only when it isn't already
 *  the reason PM doesn't use it (`standingLine`). */
export function caveats(row: LocalSpeedMeasurement): string[] {
  const { standing } = row;
  return [
    row.varied && standing !== "varied"
      ? say("The runs varied by {spreadPct}%, so try again when the computer is idle.", {
          spreadPct: row.spread_pct,
        })
      : null,
    SAID_OF_WHERE.includes(standing) ? null : (RAN[row.residency]?.(row) ?? null),
    standing === "card_unused" ? say("Check that your server can see the graphics card.") : null,
    row.thinking
      ? say(
          "The model was thinking while PM timed it, so these are the speeds of its thoughts too.",
        )
      : null,
    row.power_unknown && standing !== "not_on_mains"
      ? say("PM couldn't tell whether the computer was plugged in.")
      : null,
  ].filter((line): line is string => line !== null);
}

/** Which of PM's figures a result is about: those for models that run where this one did. */
function place(row: LocalSpeedMeasurement): string {
  if (row.residency === "system") return say("from system memory");
  return row.shared_memory ? say("in this computer's shared memory") : say("on this graphics card");
}

const NOT_USED = say("PM's figures don't use this:");

const STANDINGS: Record<LocalSpeedStanding, (row: LocalSpeedMeasurement) => string> = {
  corrects: (row) => {
    const figure = (row.applied_tps ?? row.tps).toFixed(0);
    const now = say("its figure for this build {row} is now {figure} tok/s", {
      row: place(row),
      figure,
    });
    // Another figure than the one measured looks like a mistake until it is said where it comes from.
    const pooled =
      figure === row.tps.toFixed(0)
        ? ""
        : ` ${say("together with your other measurements of this build")}`;
    return row.moe
      ? say(
          "PM uses this{x} for this model only: {now}. This kind of model, a mixture of experts, says little about how fast others run.",
          { x: pooled && `${pooled},`, now },
        )
      : say(
          "PM uses this{pooled}: {now}, and it helps correct the figures there for models you haven't measured.",
          { pooled, now },
        );
  },
  agrees: (row) =>
    say(
      "PM's figure for this build stays at {x} tok/s: this isn't different enough from your earlier measurements to move it.",
      { x: (row.applied_tps ?? row.tps).toFixed(0) },
    ),
  replaced: () => say("PM's figures don't use this any more: newer measurements of this build do."),
  other_computer: () => say("PM's figures for this computer don't use it."),
  other_card: (row) =>
    row.gpu_name
      ? say(
          "{notused} it was measured on a graphics card PM doesn't see in this computer now ({gpuName}).",
          { notused: NOT_USED, gpuName: row.gpu_name },
        )
      : say("{notused} it was measured when PM saw no graphics card in this computer.", {
          notused: NOT_USED,
        }),
  spilled: (row) =>
    row.off_card_pct === null
      ? say("{notused} part of it ran from system memory, which slows it down.", {
          notused: NOT_USED,
        })
      : say("{notused} about {offCardPct}% of it ran from system memory, which slows it down.", {
          notused: NOT_USED,
          offCardPct: row.off_card_pct,
        }),
  card_unused: () =>
    say("{notused} your server wasn't using your graphics card, so this ran on the processor.", {
      notused: NOT_USED,
    }),
  graphics_unused: () =>
    say(
      "{notused} your model server wasn't using this computer's graphics, so this ran on the processor.",
      { notused: NOT_USED },
    ),
  place_unknown: () =>
    say("{notused} PM can't see how your server loaded this model.", { notused: NOT_USED }),
  not_on_mains: () =>
    say("{notused} PM couldn't be sure the computer was plugged in the whole time.", {
      notused: NOT_USED,
    }),
  varied: (row) =>
    say("{notused} the runs varied by {spreadPct}%. Try again when the computer is idle.", {
      notused: NOT_USED,
      spreadPct: row.spread_pct,
    }),
  miscounted: () =>
    say(
      "{notused} the amount of text your server reported doesn't match what PM received, so PM can't be sure of the speed.",
      { notused: NOT_USED },
    ),
  build_unknown: () =>
    say("{notused} PM can't match it to a build in its own list.", { notused: NOT_USED }),
  size_differs: () =>
    say(
      "{notused} its file doesn't match the size of the one in PM's list, so PM can't be sure it's the same model.",
      { notused: NOT_USED },
    ),
  no_estimate: () =>
    say(
      "{notused} PM couldn't read how much memory your graphics has, so it has no figure to correct.",
      { notused: NOT_USED },
    ),
  far_off: () =>
    say(
      "{notused} it's so far from PM's estimate that something else may have sped it up or slowed it down.",
      { notused: NOT_USED },
    ),
};

/** "Different" and not "older": a driver can be put back to an earlier one. */
const CHANGED = {
  driver: ` ${say("It was measured with a different version of your graphics driver. Measure again to refresh it.")}`,
  server: ` ${say("It was measured with a different version of Ollama. Measure again to refresh it.")}`,
};

/** What a result does to PM's figures now, or the one reason it does nothing. Every result says one,
 *  the older ones too. */
export function standingLine(row: LocalSpeedMeasurement): string {
  return `${STANDINGS[row.standing](row)}${row.changed_since ? CHANGED[row.changed_since] : ""}`;
}
