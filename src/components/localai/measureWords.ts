// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words for "Measure speed" (#1305), as pure readings of the tab's state, of the running job and
// of a stored result. Rust does the measuring and decides what a result may claim; this only words it.
//
// The six sentences the button is greyed out with are the ones Rust refuses in, and a Rust test
// (local_measure/tests.rs) holds the two equal.

import { formatDate } from "../../lib/format";
import type {
  LocalMeasure,
  LocalMeasureEnding,
  LocalServedModel,
  LocalSpeedMeasurement,
  LocalSpeedResidency,
  LocalSpeedStanding,
} from "../../lib/types";

export const NO_SERVER = "Connect a model server first.";
export const ELSEWHERE =
  "Your model server is on another computer, so its speed says nothing about this one.";
export const NO_LIST =
  "Waiting for your server's list of models. If this stays, check that the server is running.";
export const NO_CHAT_MODEL = "Your server has no chat model to measure yet.";
export const ONLY_CLOUD =
  "Your server's chat models all run in Ollama's cloud, so there is none on this computer to measure.";
export const ON_BATTERY =
  "This computer is on battery, which can slow it down. Plug in to measure.";
export const TESTING = "A model test is running. Measure when it has finished.";
export const DOWNLOADING = "A model is downloading. Measure when it has finished.";
/** Why a model test can't be started while a measurement runs. */
export const MEASURING = "A speed measurement is running. Wait for it, or cancel it first.";
/** How a model Ollama hands on to its cloud is named, wherever it could pass for one that runs here. */
export const inCloudName = (model: string) => `${model} (runs in Ollama's cloud)`;
/** Said under a role that has one chosen. */
export const CLOUD_READS = "Ollama sends what this model reads to its own cloud.";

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
const COST =
  "It takes about 3 minutes, longer on a slow computer. PM's background work and mods that use a model on this computer wait until it finishes. A chat that uses one stops it.";
export const INTRO = `PM asks this model for three chat-sized answers and times them. ${COST}`;
export const runningLine = (name: string) => `Measuring ${name}. ${COST}`;
export const MAY_RELOAD = "Your chat model may need to load again afterwards.";

export function phaseLine({ phase, run, runs }: LocalMeasure): string {
  switch (phase) {
    case "waiting":
      return "Waiting for PM to finish other work…";
    case "loading":
      return "Loading the model…";
    case "resting":
      return `Letting the computer rest before run ${run} of ${runs}…`;
    case "running":
      return `Run ${run} of ${runs}…`;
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
  chat: "Stopped: you started a chat.",
  unplugged: "Stopped: this computer was unplugged.",
  cancelled: "Cancelled.",
  server_changed: "Stopped: the model server changed.",
  switched_off: "Stopped: Local AI was switched off.",
  released: "Stopped: you asked for the graphics card back.",
  wait_timeout: "PM's other work didn't finish within 5 minutes. Try again later.",
  server_failed: "PM couldn't get what it needed from your server, so there's no result.",
  too_short:
    "PM couldn't time the answers: they were too short, or came too fast or too slowly. There's no result.",
  not_saved: "PM couldn't save a result here, so nothing was kept.",
};

/** How a finished measurement with no result ended, or null. */
export function endingLine({ ending, detail }: LocalMeasure): string | null {
  if (ending === null) return null;
  // Rust sends a reason only when the model never loaded, which is not stopping partway.
  if (ending === "server_failed" && detail) return `Your server couldn't run this model: ${detail}`;
  return ENDINGS[ending];
}

/** A result's first line, in three parts so the figure can stand out. */
export function headline(row: LocalSpeedMeasurement) {
  const where = row.this_computer ? "this computer" : "another computer";
  return {
    lead: `Measured on ${where} on ${formatDate(row.measured_at)}: `,
    figure: `${row.tps.toFixed(0)} tok/s`,
    tail: ` for ${row.name}.`,
  };
}

export const NO_ESTIMATE =
  "PM has no estimate for this build, so there is nothing to compare against.";

/** PM's estimate for where the model ran, worded for it. Null where there is nothing to set beside
 *  the figure: a model on none of its shared graphics, or in a place PM couldn't see. */
const ESTIMATES: Record<LocalSpeedResidency, ((n: string) => string) | null> = {
  resident: (n) => `PM's estimate was ${n}.`,
  spilled: (n) => `PM's estimate, all on the graphics card, was ${n}.`,
  card_unused: (n) => `PM's estimate for system memory was ${n}.`,
  system: (n) => `PM's estimate for system memory was ${n}.`,
  graphics_unused: null,
  unknown: null,
};

export function estimateLine(row: LocalSpeedMeasurement): string | null {
  const worded = ESTIMATES[row.residency];
  // PM puts no estimate beside a model on shared memory, so here it says which figure this is. Only
  // for one wholly on the graphics: the figure is about that and nothing else.
  if (row.shared_memory)
    return row.residency === "resident" && row.build_known && row.estimate_tps !== null
      ? `PM's own figure, which it doesn't show by itself for shared memory, was ${row.estimate_tps.toFixed(0)}.`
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
    ? "Quick enough for chat."
    : `Slower than the ${floorTps.toFixed(0)} tok/s chat needs.`;
}

/** What where it ran says about the figure. The two that send the person to their server are only
 *  true of this computer's. */
const RAN: Record<LocalSpeedResidency, ((row: LocalSpeedMeasurement) => string | null) | null> = {
  resident: null,
  system: null,
  spilled: (row) =>
    row.off_card_pct === null
      ? null
      : `About ${row.off_card_pct}% of it ran from system memory, which slows it down.`,
  card_unused: (row) =>
    row.this_computer
      ? "Your server isn't using your graphics card, so this ran on the processor. Check that it can see the card."
      : null,
  graphics_unused: (row) =>
    row.this_computer
      ? "Your model server isn't using this computer's graphics, so this ran on the processor."
      : null,
  unknown: () => "PM can't see how your server loaded this model.",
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
      ? `The runs varied by ${row.spread_pct}%, so try again when the computer is idle.`
      : null,
    SAID_OF_WHERE.includes(standing) ? null : (RAN[row.residency]?.(row) ?? null),
    standing === "card_unused" ? "Check that your server can see the graphics card." : null,
    row.thinking
      ? "The model was thinking while PM timed it, so these are the speeds of its thoughts too."
      : null,
    row.power_unknown && standing !== "not_on_mains"
      ? "PM couldn't tell whether the computer was plugged in."
      : null,
  ].filter((line): line is string => line !== null);
}

/** Which of PM's figures a result is about: those for models that run where this one did. */
function place(row: LocalSpeedMeasurement): string {
  if (row.residency === "system") return "from system memory";
  return row.shared_memory ? "in this computer's shared memory" : "on this graphics card";
}

const NOT_USED = "PM's figures don't use this:";

const STANDINGS: Record<LocalSpeedStanding, (row: LocalSpeedMeasurement) => string> = {
  corrects: (row) => {
    const figure = (row.applied_tps ?? row.tps).toFixed(0);
    const now = `its figure for this build ${place(row)} is now ${figure} tok/s`;
    // Another figure than the one measured looks like a mistake until it is said where it comes from.
    const pooled =
      figure === row.tps.toFixed(0) ? "" : " together with your other measurements of this build";
    return row.moe
      ? `PM uses this${pooled && `${pooled},`} for this model only: ${now}. This kind of model, a mixture of experts, says little about how fast others run.`
      : `PM uses this${pooled}: ${now}, and it helps correct the figures there for models you haven't measured.`;
  },
  agrees: (row) =>
    `PM's figure for this build stays at ${(row.applied_tps ?? row.tps).toFixed(0)} tok/s: this isn't different enough from your earlier measurements to move it.`,
  replaced: () => "PM's figures don't use this any more: newer measurements of this build do.",
  other_computer: () => "PM's figures for this computer don't use it.",
  other_card: (row) =>
    row.gpu_name
      ? `${NOT_USED} it was measured on a graphics card PM doesn't see in this computer now (${row.gpu_name}).`
      : `${NOT_USED} it was measured when PM saw no graphics card in this computer.`,
  spilled: (row) =>
    `${NOT_USED} ${row.off_card_pct === null ? "part" : `about ${row.off_card_pct}%`} of it ran from system memory, which slows it down.`,
  card_unused: () =>
    `${NOT_USED} your server wasn't using your graphics card, so this ran on the processor.`,
  graphics_unused: () =>
    `${NOT_USED} your model server wasn't using this computer's graphics, so this ran on the processor.`,
  place_unknown: () => `${NOT_USED} PM can't see how your server loaded this model.`,
  not_on_mains: () => `${NOT_USED} PM couldn't be sure the computer was plugged in the whole time.`,
  varied: (row) =>
    `${NOT_USED} the runs varied by ${row.spread_pct}%. Try again when the computer is idle.`,
  miscounted: () =>
    `${NOT_USED} the amount of text your server reported doesn't match what PM received, so PM can't be sure of the speed.`,
  build_unknown: () => `${NOT_USED} PM can't match it to a build in its own list.`,
  size_differs: () =>
    `${NOT_USED} its file doesn't match the size of the one in PM's list, so PM can't be sure it's the same model.`,
  no_estimate: () =>
    `${NOT_USED} PM couldn't read how much memory your graphics has, so it has no figure to correct.`,
  far_off: () =>
    `${NOT_USED} it's so far from PM's estimate that something else may have sped it up or slowed it down.`,
};

/** "Different" and not "older": a driver can be put back to an earlier one. */
const CHANGED = {
  driver:
    " It was measured with a different version of your graphics driver. Measure again to refresh it.",
  server: " It was measured with a different version of Ollama. Measure again to refresh it.",
};

/** What a result does to PM's figures now, or the one reason it does nothing. Every result says one,
 *  the older ones too. */
export function standingLine(row: LocalSpeedMeasurement): string {
  return `${STANDINGS[row.standing](row)}${row.changed_since ? CHANGED[row.changed_since] : ""}`;
}
