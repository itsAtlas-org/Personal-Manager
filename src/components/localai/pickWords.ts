// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words for PM's pick, as pure readings of the payload: why this model, what it costs this
// machine, and what to set on the server so it runs the way PM sized it.
//
// The pick ranks on memory and size, never on speed (better_fit.rs). On a discrete graphics card
// speed is a gate as well: a build counts only if PM expects it to reply at the chat floor or more
// (`chat_speed`, which the backend owns — copy prints its figure, never a literal). So "why" states
// the floor there and never mentions speed off the card, the figure itself sits among the facts with
// its own qualifier beside it, and a larger model passed over for being too slow is named — by
// `passedOverLine`, or by `inUseLine` when it is the one a job runs on. "Room to spare" is said only
// of a Comfortable fit: a Tight one is a fit, but saying it has room would be the one reassurance
// the verdict exists to withhold.

import { formatGib } from "../../lib/format";
import type {
  LocalAppliedCorrection,
  LocalChatSpeed,
  LocalDiskSource,
  LocalFitResult,
  LocalLlmConfig,
  LocalLlmStatus,
  LocalOwnedRef,
  LocalPassedOver,
  LocalPick,
  LocalPickBasis,
  LocalRecommendations,
  LocalSpeedMeasurement,
} from "../../lib/types";
import { powerOf } from "../../lib/powerRoute";
import type { RunnerName } from "../../lib/workbenchGuide";
import { TUNING_TITLE } from "./locate";
import { isLoopback, serverIgnoresCard, spillsOffCard } from "./readiness";
import { sectionLabel } from "./sections";
import { speedShort } from "./speedWords";
import { say, sayList } from "../../kit/lib/words";

const LANGUAGES: Record<string, string> = {
  de: say("German"),
  hi: say("Hindi"),
  zh: say("Chinese"),
};

/** Which languages a model was made for, of those PM speaks. The publisher's word, not a measurement. */
export function languagesLine(codes: string[]): string {
  const names = codes.map((c) => LANGUAGES[c]).filter((n) => n !== undefined);
  if (names.length === 0) return say("made for English");
  return say("also for {replace}", { replace: sayList(names) });
}

export type ShownPick = Exclude<LocalPick, { kind: "nothing" }>;
export type NothingPick = Extract<LocalPick, { kind: "nothing" }>;
export type CataloguePick = Extract<LocalPick, { kind: "catalogue" }>;

/** "32k". */
function kOf(context: number | null): string {
  return `${((context ?? 0) / 1024).toFixed(0)}k`;
}

/** What the fit leaves free, said only for a fit that has it. */
function room(fit: LocalFitResult): string {
  if (fit.verdict === "comfortable") return say(", with room to spare");
  if (fit.verdict === "tight") return ` ${say("— with only a little room to spare")}`;
  return "";
}

/** Where a model of this basis fits, for the owned sentences. */
const FITS_IN: Record<LocalPickBasis, string> = {
  gpu: say("entirely on your graphics card"),
  shared: say("the memory this computer shares between its processor and graphics"),
  system: say("the memory you have free"),
};

const FOLDER: Record<LocalDiskSource, string> = {
  ollama: say("Ollama's folder"),
  lm_studio: say("LM Studio's folder"),
  hugging_face: say("your Hugging Face folder"),
  folder: say("the folder you added"),
};

/** Whether the pick is the model both jobs already run on locally. */
export function pickInUse(
  pick: ShownPick,
  config: LocalLlmConfig | null,
  status: LocalLlmStatus | null,
  servedIds: ReadonlySet<string>,
): boolean {
  if (!config || !status) return false;
  // Served, either way: a job bound to a model the server isn't serving runs on nothing, whatever
  // its route says — and an owned pick may be a file on disk.
  const id = pick.kind === "owned" ? pick.id.toLowerCase() : pick.tag.toLowerCase();
  if (!((pick.kind === "owned" && pick.served) || servedIds.has(id))) return false;
  const power = powerOf(status);
  const local = (e: string | undefined) => e === "local_only" || e === "local_then_cloud";
  return (
    (config.chat_model ?? "").toLowerCase() === id &&
    (config.background_model ?? "").toLowerCase() === id &&
    local(power.chat.effective) &&
    local(power.background.effective)
  );
}

/** The line above the pick's name. */
export function eyebrow(pick: ShownPick, inUse: boolean): string {
  if (inUse) return say("In use — PM's pick for this computer");
  if (pick.kind === "owned") return say("PM's pick for this computer — you already have it");
  return say("PM's pick for this computer");
}

/** "30", the chat floor as the copy prints it. */
function floorOf(speed: LocalChatSpeed): string {
  return speed.floor_tps.toFixed(0);
}

/** Why this model, from its verdict and what it was judged against. Speed only on the graphics
 *  card, where it is part of the rule: the floor, never the pick's own figure.
 *
 *  "Fits entirely on your graphics card" is a claim about one context: every model is judged at
 *  the context PM sizes it for (better_fit.rs `pick_context`: 32k tokens, less for a model made for
 *  less, more for one the server is proven to run with more), and a larger one that only fits with
 *  less than that is passed over — so the sentence says which context. */
export function why(pick: ShownPick, speed: LocalChatSpeed): string {
  const r = room(pick.fit);
  const floor = floorOf(speed);
  let text: string;
  if (pick.kind === "catalogue") {
    switch (pick.basis) {
      case "gpu":
        text = say(
          "The largest model in PM's list that fits entirely on your graphics card at the context PM sizes it for{r}, and that PM expects to reply at {floor} tok/s or more.",
          { r, floor },
        );
        break;
      case "shared":
        text = say(
          "The largest model in PM's list that fits the memory this computer shares between its processor and graphics{r}, and that PM's cautious estimate says is quick enough for its background work.",
          { r },
        );
        break;
      default:
        text = say(
          "Without a separate graphics card, models run from system memory. This is the largest in PM's list that fits what you have free{r}, and that PM's cautious estimate says is quick enough for its background work.",
          { r },
        );
    }
  } else {
    const where = pick.served
      ? say("It's on your server")
      : say("It's already on this computer, in {x}", { x: FOLDER[pick.source ?? "folder"] });
    text =
      pick.basis === "gpu"
        ? say(
            "{where}, it fits entirely on your graphics card{r}, PM expects it to reply at {floor} tok/s or more, and nothing in PM's list that does both is at least 15% larger.",
            { where, r, floor },
          )
        : say(
            "{where}, it fits {basis}{r}, and nothing in PM's list that fits is at least 15% larger.",
            { where, basis: FITS_IN[pick.basis], r },
          );
  }
  if (pick.kind === "owned" && !pick.measured)
    text += ` ${say("PM can't see which file your server loaded, so these figures are for the largest version of it in PM's list.")}`;
  return text;
}

/** The facts row, plus the two Depth-revealed extras: the parameter count (standard and up) and
 *  the reserve arithmetic behind the memory figure (Everything). Every figure the pick is justified by —
 *  memory against the card or free memory, quant, context, cache, speed — is in `row`. */
export function facts(
  pick: ShownPick,
  recs: LocalRecommendations,
): { row: string[]; params: string | null; reserve: string } {
  const f = pick.fit;
  const mem = formatGib(f.est_memory_gb);
  const free = formatGib(recs.live_available_ram_gb);
  const vram = formatGib(recs.hardware.vram_gb);
  const row = [
    pick.basis === "gpu"
      ? say("{mem} of your {vram} graphics card", { mem, vram })
      : pick.basis === "shared"
        ? say("{mem} of shared memory", { mem })
        : say("{mem} of the {free} free", { mem, free }),
  ];
  if (f.quant) row.push(f.quant);
  if (f.context != null) row.push(say("{context} context", { context: kOf(f.context) }));
  if (f.kv === "q8_0") row.push("compressed cache (q8_0)");
  const speed = speedShort(f);
  if (speed) row.push(speed);
  const rec = recs.curated.find((r) => r.repo === pick.repo);
  const params = rec
    ? rec.active_parameters_b + 0.01 < rec.parameters_b
      ? say("{parametersB}B parameters, {activeParametersB}B active", {
          parametersB: rec.parameters_b,
          activeParametersB: rec.active_parameters_b,
        })
      : say("{parametersB}B parameters", { parametersB: rec.parameters_b })
    : null;
  const reserve =
    pick.basis === "gpu"
      ? say("Sized against {vram} less the {gpuReserveGb} PM keeps free on the card.", {
          vram,
          gpuReserveGb: formatGib(recs.gpu_reserve_gb),
        })
      : say("Sized against {free} free, less the {reserveGb} PM keeps for everything else.", {
          free,
          reserveGb: formatGib(recs.reserve_gb),
        });
  return { row, params, reserve };
}

/**
 * What the server has to be set to for the model to run the way PM sized it — or null when PM sized
 * it at a server's usual settings (a 4k context on an f16 cache), with nothing to change.
 *
 * Worded for the server it is about, and pointing only at steps that are on the page:
 *   * `runner`: the connected server by its port — or, before anything is connected, the one PM
 *     found running, which step 1 offers to connect;
 *   * `setup`: the server guide step 1 is showing while nothing is connected or found — Ollama's
 *     carries its two settings as steps, LM Studio's has no number to set, so its line gives them;
 *   * Model server's tuning fold exists only once something is connected, so before then it is
 *     where the steps will be, not where they are;
 *   * `commandShown`: step 2 is showing a llama-server command, which already carries the settings.
 */
export function settingsLine(
  fit: Pick<LocalFitResult, "context" | "kv">,
  server: {
    configured: boolean;
    runner: RunnerName | null;
    setup: RunnerName | null;
    commandShown: boolean;
  },
): string | null {
  const longContext = (fit.context ?? 0) > 4096;
  const cache = fit.kv === "q8_0";
  if (!longContext && !cache) return null;
  const both = longContext && cache;
  const sized = cache
    ? say("PM sized this for a {context} context with a compressed (q8_0) cache", {
        context: kOf(fit.context),
      })
    : say("PM sized this for a {context} context", { context: kOf(fit.context) });
  const fold = say("under {sectionLabel}, in “{tuningtitle}”", {
    sectionLabel: sectionLabel("sec-localai-endpoint"),
    tuningtitle: TUNING_TITLE,
  });
  // Before connecting, the guide step 1 is showing is the server the reader is about to set up.
  const runner = server.configured ? server.runner : (server.setup ?? server.runner);
  if (runner === "Ollama") {
    const where = server.configured
      ? fold
      : server.setup === "Ollama"
        ? say("in step 1 below")
        : say("{fold}, once you've connected", { fold });
    return both
      ? say("{sized}. Ollama only runs it that way once both are set — the steps are {where}.", {
          sized,
          where,
        })
      : say("{sized}. Ollama only runs it that way once that's set — the steps are {where}.", {
          sized,
          where,
        });
  }
  if (runner === "LM Studio") {
    // LM Studio's V cache compresses only with Flash Attention on. Model server's tuning step says
    // so too, but only once something is connected — before that, this line is all there is.
    return cache
      ? say(
          "{sized}. In LM Studio, set the context length to {x} and the K and V cache quantization to Q8_0, with Flash Attention on, in the model's load settings.",
          { sized, x: fit.context ?? "" },
        )
      : say("{sized}. In LM Studio, set the context length to {x} in the model's load settings.", {
          sized,
          x: fit.context ?? "",
        });
  }
  if (runner === "llama-server" && server.commandShown) {
    return both
      ? say("{sized} — the command in step 2 includes both settings.", { sized })
      : say("{sized} — the command in step 2 includes that setting.", { sized });
  }
  if (runner === "llama-server" && server.configured) {
    const cacheFlags = cache ? " -fa on -ctk q8_0 -ctv q8_0" : "";
    return say("{sized}. Start llama-server with {flags} too, or the model may not fit.", {
      sized,
      flags: `--ctx-size ${fit.context ?? ""}${cacheFlags}`,
    });
  }
  return say("{sized}; your server needs {x} too, or the model may not fit.", {
    sized,
    x: both ? say("both settings") : say("that setting"),
  });
}

/** The download and the disk it lands on, with a warning when it doesn't fit there. */
export function diskLine(
  pick: CataloguePick,
  recs: LocalRecommendations,
): { line: string; over: string | null } {
  const disk = recs.hardware.disk_free_gb;
  return {
    line: say("{downloadGb} download · {disk} free on disk", {
      downloadGb: formatGib(pick.download_gb),
      disk: formatGib(disk),
    }),
    over:
      disk != null && pick.download_gb > disk
        ? say("That's more than the {disk} free on this computer's disk.", {
            disk: formatGib(disk),
          })
        : null,
  };
}

/** Why PM isn't picking a model — a full sentence, with what the reader can still do. `hasCloud`:
 *  some cloud key exists, so "keep using your cloud model" is advice and not a fiction.
 *  `too_slow_for_chat` is a card that holds models but, by PM's estimate, runs none at the chat
 *  floor — only on a card far slower than any PM lists. */
export function nothingSentence(
  pick: NothingPick,
  recs: LocalRecommendations,
  hasCloud: boolean,
): string {
  const allModels = sectionLabel("sec-localai-models");
  const meanwhile = hasCloud
    ? say("Keep using your cloud model for now, or choose one yourself under {allModels}", {
        allModels,
      })
    : say("You can still choose one yourself under {allModels}", { allModels });
  const vram = formatGib(recs.hardware.vram_gb);
  switch (pick.reason) {
    case "too_slow_for_chat":
      return say(
        "Every model in PM's list that fits your {vram} graphics card would reply at under {chatSpeed} tok/s by PM's estimate, too slow for PM to pick one for chat. {meanwhile}, where each says how fast PM expects it to be.",
        { vram, chatSpeed: floorOf(recs.chat_speed), meanwhile },
      );
    case "nothing_on_gpu":
      return pick.system_fallback
        ? say(
            "Nothing in PM's list fits your {vram} graphics card with the room PM keeps free. Some would run from system memory instead, several times slower, and PM doesn't pick one of those on a computer with a graphics card. You can still choose one yourself under {allModels}, where each says how it would run.",
            { vram, allModels },
          )
        : say(
            "Nothing in PM's list fits your {vram} graphics card with the room PM keeps free, and the models that fit system memory would reply too slowly for PM's background work to finish in time, by PM's cautious estimate. {meanwhile}.",
            { vram, meanwhile },
          );
    case "too_slow":
      return pick.basis === "shared"
        ? say(
            "Every model PM could fit here would run from this computer's shared memory too slowly for PM's background work to finish in time, by PM's cautious estimate. {meanwhile} — it may be fine for chat.",
            { meanwhile },
          )
        : say(
            "Every model PM could fit here would run from system memory too slowly for PM's background work to finish in time, by PM's cautious estimate. {meanwhile} — it may be fine for chat.",
            { meanwhile },
          );
    case "too_little_memory":
      return say(
        "Nothing in PM's list fits the {liveAvailableRamGb} of memory free right now, after the {reserveGb} PM keeps for everything else. Closing some apps and pressing Check again may change that.",
        {
          liveAvailableRamGb: formatGib(recs.live_available_ram_gb),
          reserveGb: formatGib(recs.reserve_gb),
        },
      );
  }
}

/** The parameter count of a model the user has, by its served id or on-disk name, through the
 *  catalogue entry it matched. */
function paramsOfOwned(id: string, recs: LocalRecommendations): number | null {
  const repo =
    recs.installed.find((m) => m.id === id)?.matched_repo ??
    recs.on_disk.find((m) => m.name === id)?.matched_repo ??
    null;
  return repo ? (recs.curated.find((r) => r.repo === repo)?.parameters_b ?? null) : null;
}

/** "You already have X, which fits too", when the user has a model that lost to the pick only on
 *  the 15% rule. */
export function alsoHaveLine(pick: CataloguePick, recs: LocalRecommendations): string | null {
  const have = pick.also_have;
  if (!have) return null;
  const p = recs.curated.find((r) => r.repo === pick.repo)?.parameters_b ?? null;
  const q = paramsOfOwned(have.id, recs);
  const sizes = p != null && q != null ? ` ${say("({p}B parameters against {q}B)", { p, q })}` : "";
  return say(
    "You already have {displayName}, which fits too — {displayName2} is at least 15% larger{sizes}, so it's the one PM picks.",
    { displayName: have.display_name, displayName2: pick.display_name, sizes },
  );
}

/**
 * Whether the user's copy of a model runs where this computer's graphics card says nothing about
 * it: served by a server on another computer (`baseUrl` not loopback — "a server on another computer
 * runs at that computer's speed, whatever this card is"). A copy on disk is a file on this one. The
 * backend holds a served row's own speed to the same rule (`under_chat_floor_tps`); the pick does
 * not, judging every copy against this card, so the words have to.
 */
function servedElsewhere(have: LocalOwnedRef, baseUrl: string | null | undefined): boolean {
  return have.served && !isLoopback(baseUrl);
}

/** "PM expects it to reply at about 26 tok/s", for the middle of a sentence, with where the figure comes
 *  from when a measurement on this computer corrected it. */
function expects(
  tps: number,
  corrected: LocalAppliedCorrection | undefined,
  what: "it" | "that build" = "it",
): string {
  const values = {
    from: corrected ? `${say("going by your measurements,")} ` : "",
    tps: tps.toFixed(0),
  };
  return what === "it"
    ? say("{from}PM expects it to reply at about {tps} tok/s", values)
    : say("{from}PM expects that build to reply at about {tps} tok/s", values);
}

/** PM's figure for the user's copy on this card, said of this card and not of the server elsewhere
 *  that runs it. */
function slowOnThisCard(po: LocalPassedOver, recs: LocalRecommendations): string {
  return say(
    "It's larger than PM's pick, and {estTokensPerSec} on this computer's graphics card — under the {chatSpeed} tok/s it wants for chat — but your server runs it on its own hardware, so PM can't say how fast it is there.",
    {
      estTokensPerSec: expects(po.est_tokens_per_sec, po.speed_correction),
      chatSpeed: floorOf(recs.chat_speed),
    },
  );
}

/**
 * The larger model PM passed over because it expects it to reply under the chat floor on this card
 * (better_fit.rs `passed_over`) — the user's own copy of it when they have one. null when nothing
 * was, or when that copy is the model a job runs on (`bound`): `inUseLine` says it then, as the
 * model in use. `baseUrl` is the configured server's: a copy it serves from another computer is
 * given this card's figure as this card's, never as its own speed "here".
 */
export function passedOverLine(
  pick: ShownPick,
  recs: LocalRecommendations,
  bound: string | null,
  baseUrl: string | null | undefined,
): string | null {
  const po = pick.passed_over;
  if (!po) return null;
  const have = po.have;
  if (have && bound && have.id.toLowerCase() === bound.toLowerCase()) return null;
  if (have && servedElsewhere(have, baseUrl))
    return say("You already have {displayName} on your model server. {po}", {
      displayName: have.display_name,
      po: slowOnThisCard(po, recs),
    });
  if (have && saidTooSlow(recs, po.repo, po.est_tokens_per_sec)) return null;
  const slow = say("{estTokensPerSec} here — under the {chatSpeed} tok/s it wants for chat", {
    estTokensPerSec: expects(po.est_tokens_per_sec, po.speed_correction),
    chatSpeed: floorOf(recs.chat_speed),
  });
  if (have)
    return say(
      "You already have {displayName}, which is larger and also fits your graphics card, but {slow}.",
      { displayName: have.display_name, slow },
    );
  return say(
    "{displayName} is larger and also fits your graphics card, but {slow}. It's under {sectionLabel} if you'd rather have the larger model.",
    { displayName: po.display_name, slow, sectionLabel: sectionLabel("sec-localai-models") },
  );
}

/**
 * When a job already runs on a different local model than the pick: what the difference is. null
 * when the bound model is the pick, or when PM can't say something true about the pair. `baseUrl` as
 * for `passedOverLine`.
 */
export function inUseLine(
  pick: ShownPick,
  bound: string | null,
  recs: LocalRecommendations,
  baseUrl: string | null | undefined,
): string | null {
  if (!bound) return null;
  const b = bound.toLowerCase();
  if (b === (pick.kind === "owned" ? pick.id : pick.tag).toLowerCase()) return null;
  const row = recs.installed.find((m) => m.id === bound);
  // A server not using the card at all runs any model from system memory, the pick included, so it
  // is said without pointing at the pick.
  if (pick.basis === "gpu" && serverIgnoresCard(recs, bound))
    return say(
      "You're using {bound}, which runs entirely from system memory because your server isn't using your graphics card.",
      { bound },
    );
  // Only when the backend showed it doesn't fit the card (`spills_gpu`, via `spillsOffCard`) — never
  // from the row's sizing, which is f16 first and high by design.
  if (pick.basis === "gpu" && spillsOffCard(recs, bound))
    return say(
      "You're using {bound}, which runs at least partly from system memory rather than your graphics card, so it replies slowly. PM's pick is sized to fit on the card.",
      { bound },
    );
  // The model in use is the larger one PM passed over for speed: it fits the card, so the reason it
  // isn't the pick is the chat floor, and the line says that rather than comparing sizes.
  const po = pick.passed_over;
  if (po?.have && po.have.id.toLowerCase() === b) {
    // On a server elsewhere the pick's figure is this card's too, so it is no comparison either.
    if (servedElsewhere(po.have, baseUrl))
      return say("You're using {bound} on your model server. {po}", {
        bound,
        po: slowOnThisCard(po, recs),
      });
    if (saidTooSlow(recs, po.repo, po.est_tokens_per_sec)) return usingIt(bound);
    const m = pick.fit.est_tokens_per_sec?.toFixed(0);
    return m != null
      ? say(
          "You're using {bound}, which is larger, but {estTokensPerSec} here — under the {chatSpeed} tok/s it wants for chat. PM's pick should reply at about {m}.",
          {
            bound,
            estTokensPerSec: expects(po.est_tokens_per_sec, po.speed_correction),
            chatSpeed: floorOf(recs.chat_speed),
            m,
          },
        )
      : say(
          "You're using {bound}, which is larger, but {estTokensPerSec} here — under the {chatSpeed} tok/s it wants for chat.",
          {
            bound,
            estTokensPerSec: expects(po.est_tokens_per_sec, po.speed_correction),
            chatSpeed: floorOf(recs.chat_speed),
          },
        );
  }
  // A build PM can show fits the card but is too slow for chat there, which `passed_over` never names
  // when it isn't larger than the pick — most often a heavier build of the pick's own model.
  if (pick.basis === "gpu" && row?.under_chat_floor_tps != null) {
    const tps = row.under_chat_floor_tps;
    if (saidTooSlow(recs, row.matched_repo, tps)) return usingIt(bound);
    const corrected = row.under_chat_floor_correction;
    const floor = floorOf(recs.chat_speed);
    const m = pick.fit.est_tokens_per_sec?.toFixed(0);
    if (row.matched_repo === pick.repo)
      return m != null
        ? say(
            "You're using {bound}, but {tps} here — under the {floor} tok/s it wants for chat. PM's pick is a quicker build of the same model, at about {m}.",
            { bound, tps: expects(tps, corrected, "that build"), floor, m },
          )
        : say(
            "You're using {bound}, but {tps} here — under the {floor} tok/s it wants for chat. PM's pick is a quicker build of the same model.",
            { bound, tps: expects(tps, corrected, "that build"), floor },
          );
    const p = recs.curated.find((r) => r.repo === pick.repo)?.parameters_b ?? null;
    const q = row.matched_repo
      ? (recs.curated.find((r) => r.repo === row.matched_repo)?.parameters_b ?? null)
      : null;
    const larger = p != null && q != null && q > p ? say(", which is larger,") : ",";
    return m != null
      ? say(
          "You're using {bound}{larger} but {tps} here — under the {floor} tok/s it wants for chat. PM's pick should reply at about {m}.",
          { bound, larger, tps: expects(tps, corrected), floor, m },
        )
      : say(
          "You're using {bound}{larger} but {tps} here — under the {floor} tok/s it wants for chat.",
          { bound, larger, tps: expects(tps, corrected), floor },
        );
  }
  if (row && row.matched_repo === null)
    return say("You're using {bound}, which isn't in PM's list, so PM can't compare the two.", {
      bound,
    });
  const p = recs.curated.find((r) => r.repo === pick.repo)?.parameters_b ?? null;
  const q = row?.matched_repo
    ? (recs.curated.find((r) => r.repo === row.matched_repo)?.parameters_b ?? null)
    : null;
  if (p != null && q != null && p >= q * 1.15)
    return say("You're using {bound}. PM's pick is at least 15% larger and also fits.", { bound });
  return null;
}

/** The one build whose measurement stands behind every corrected figure, or null when there are more. */
function theOneMeasured(recs: LocalRecommendations): LocalSpeedMeasurement | null {
  const used = recs.speed_measurements.filter((m) => m.standing === "corrects");
  return new Set(used.map((m) => m.name)).size === 1 ? used[0] : null;
}

/** Under the floor is the reason only for a model that proved slower than expected. One that beat the
 *  estimate lifted the figures of others, and it is one of those that is quick enough now. */
function provedTooSlow(one: LocalSpeedMeasurement, recs: LocalRecommendations): boolean {
  const measured = Number(one.applied_tps?.toFixed(0));
  const expected = one.estimate_tps === null ? null : Number(one.estimate_tps.toFixed(0));
  return measured < Number(floorOf(recs.chat_speed)) && (expected === null || measured < expected);
}

/** Whether `measuredLine` already says that this model, at this figure, is too slow for chat. */
function saidTooSlow(recs: LocalRecommendations, repo: string | null, tps: number): boolean {
  const one = recs.pick_changed_by_measurement ? theOneMeasured(recs) : null;
  return (
    one?.applied_tps != null &&
    one.repo === repo &&
    one.applied_tps.toFixed(0) === tps.toFixed(0) &&
    provedTooSlow(one, recs)
  );
}

/** What is left to say of a model in use when `measuredLine` has said the rest. */
const usingIt = (bound: string) => say("You're using {bound} now.", { bound });

/**
 * Why the pick is this one, when it would be another without the speeds measured on this computer
 * (#1305); null when it would not. The pick is named with its own build and figure.
 *
 * One measured build is quoted. With more, which of them moved the pick is not for the page to guess,
 * so it points at them all.
 */
export function measuredLine(recs: LocalRecommendations): string | null {
  if (!recs.pick_changed_by_measurement) return null;
  const one = theOneMeasured(recs);
  const pick = recs.pick && recs.pick.kind !== "nothing" ? recs.pick : null;
  const tps = pick?.fit.est_tokens_per_sec;
  const now = pick
    ? tps != null
      ? say("PM's pick for this computer is now {join}, at about {tps} tok/s.", {
          join: [pick.display_name, pick.fit.quant].filter(Boolean).join(" "),
          tps: tps.toFixed(0),
        })
      : say("PM's pick for this computer is now {join}.", {
          join: [pick.display_name, pick.fit.quant].filter(Boolean).join(" "),
        })
    : say("PM has no pick for this computer now.");
  if (one?.applied_tps == null)
    return say("Going by your measurements on this computer, {now}", { now });
  const measured = one.applied_tps.toFixed(0);
  const floor = floorOf(recs.chat_speed);
  const expected = one.estimate_tps?.toFixed(0);
  let against = "";
  if (provedTooSlow(one, recs)) against = say(", under the {floor} tok/s chat needs", { floor });
  else if (expected !== undefined && expected !== measured)
    against = ` ${say("where PM expected {expected}", { expected })}`;
  return say("Measured here, {name} runs at {measured} tok/s{against}. {now}", {
    name: one.name,
    measured,
    against,
    now,
  });
}

/** "How PM picks", the folded explainer under the start card. The chat-floor sentence needs the
 *  backend's figure, so with no payload (`speed` null) it is left out rather than guessed. */
export function howPmPicks(speed: LocalChatSpeed | null): string {
  const chat = speed
    ? `${say("On a graphics card it must also be quick enough for chat: PM wants at least {speed} tok/s, enough to write an answer of a few paragraphs in about {replySecs} seconds, and when a model's best build is slower than that, PM tries its smaller builds before passing it over. Those speeds are PM's own estimates, from your card's published memory speed (or a typical one when PM doesn't recognise the card) and tests on one laptop graphics card, corrected by the speeds you've measured on this computer, where PM can use them.", { speed: floorOf(speed), replySecs: speed.reply_secs.toFixed(0) })} `
    : "";
  return say(
    "PM looks for the largest model in its list that runs entirely on your graphics card with the room PM keeps free, at the context PM sizes it for — 32k tokens, less for a model made for less, and more for one your server already runs with more — because a model that spills into system memory replies many times slower. {chat}On a computer without a separate graphics card, it only considers models its cautious estimate says are quick enough for PM's background work. If you already have a model that passes the same tests and nothing in the list is at least 15% larger, PM points at the one you have. It never downloads or switches anything for you.",
    { chat },
  );
}
