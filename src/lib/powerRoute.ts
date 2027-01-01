// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words for the On battery policy (#432), as pure readings of the status snapshot.
//
// Everything that DECIDES lives in Rust: the threshold, the return band, the one-minute guard, which
// role can move and why not. The backend computes `power` with the same functions routing uses, so
// the status cannot say one thing while the gateway does another. This file only words what it was
// handed — it never re-derives a level or a time, because a second copy of that arithmetic is
// exactly how a readout ends up promising a switch the router will not make.
//
// One wording rule runs through all of it: the cloud route REDUCES power use. It does not stop the
// battery draining — the card stays awake while the server holds a model — so `REDUCES_POWER` is
// the only way any of this copy says what the switch buys, and a test holds the rest of it to that.

import { directInfo, hasTiers, isDirect, providerName } from "./directProviders";
import type { LocalRole } from "./localModelState";
import { inOllamaCloud, localModelWords } from "./ollamaCloud";
import type {
  LocalLlmConfig,
  LocalLlmStatus,
  PowerBlocked,
  PowerRoleView,
  PowerScope,
  PowerView,
} from "./types";
import { say, sayCount, sayList } from "../kit/lib/words";

/** The locked phrase for what moving to the cloud buys. Never "stops draining your battery". */
export const REDUCES_POWER = say("reduces power use by not running inference on your GPU");

/** The level that means "as soon as it is unplugged" (power.rs `ANY_CHARGE`). */
export const ANY_CHARGE = 100;
/** The charges a move is offered at. The backend clamps to 80. */
const LEVELS = [80, 60, 40, 20] as const;

/** The one list of when. Unplugged at any charge comes first; a stored charge that isn't offered is
 *  shown as itself rather than snapping to a neighbour. */
export function whenOptions(level: number, wait: number): { value: string; label: string }[] {
  const waits = [5, 0];
  if (level === ANY_CHARGE && !waits.includes(wait)) waits.push(wait);
  const levels: number[] = [...LEVELS];
  if (level > 0 && level !== ANY_CHARGE && !levels.includes(level)) {
    levels.push(level);
    levels.sort((a, b) => b - a);
  }
  return [
    ...waits.map((w) => ({
      value: `any:${w}`,
      label: w === 0 ? say("At once") : sayCount(w, "After {n} second", "After {n} seconds"),
    })),
    ...levels.map((n) => ({ value: String(n), label: say("Only at {n}% charge or less", { n }) })),
  ];
}

/**
 * A role that reaches the local server AND has a model bound. Both halves are load-bearing.
 * Without the routing half the "not measured yet" line fires for someone entirely on cloud, who
 * has no local model to measure. Without the model half it fires for someone who flipped routing
 * to local and left the select on "— no local model —": `role_local_model` returns null for an
 * empty model, so the window would be null forever and the line would promise a reading that can
 * never arrive, because the gateway treats an absent model as unconfigured.
 */
export const anyLocalRole = (config: LocalLlmConfig | null): boolean =>
  (config?.chat_routing !== "cloud" && !!config?.chat_model?.trim()) ||
  (config?.background_routing !== "cloud" && !!config?.background_model?.trim()) ||
  (config?.assistant_routing !== "cloud" && !!config?.assistant_model?.trim());

/** What is chosen, as one of {@link whenOptions}. */
export const whenValue = (level: number, wait: number): string =>
  level === ANY_CHARGE ? `any:${wait}` : String(level);

/** One of {@link whenOptions}, as what is saved. A charge has no seconds to wait. */
export const readWhen = (value: string): { level: number; wait?: number } =>
  value.startsWith("any:")
    ? { level: ANY_CHARGE, wait: Number(value.slice(4)) }
    : { level: Number(value) };

/** A role the policy may move. The assistant is one of its own here: it reads all of PM. */
export type PowerRole = LocalRole | "assistant";

/** Typed fixture for the four LocalLlmStatus test factories; also the shape a missing power object
 *  would be read as. Nothing in it can move a role or ask a question. */
export const INERT_POWER_VIEW: PowerView = {
  source: "unknown",
  percent: null,
  has_battery: false,
  state: "mains",
  threshold: 60,
  wait: 5,
  return_at: 75,
  roles: "both",
  consent: null,
  consent_needed: false,
  moves_in: null,
  moving: null,
  hold: null,
  keep_local: false,
  any_cloud_key: false,
  chat: {
    route: "unchanged",
    blocked: "no_local_model",
    local_model: null,
    effective: "nothing",
    cloud_key: "absent",
    cloud_provider: "openrouter",
  },
  background: {
    route: "unchanged",
    blocked: "no_local_model",
    local_model: null,
    effective: "nothing",
    cloud_key: "absent",
    cloud_provider: "openrouter",
  },
  assistant: {
    route: "unchanged",
    blocked: "no_local_model",
    local_model: null,
    effective: "nothing",
    cloud_key: "absent",
    cloud_provider: "openrouter",
  },
  assistant_own: false,
};

/** The roles, in the order every sentence names them. */
const ROLES: readonly PowerRole[] = ["chat", "background", "assistant"];

/** A snapshot's power half. A backend older than the policy sends none, and that reads as inert
 *  rather than as a crash on `status.power.chat`. */
export function powerOf(status: LocalLlmStatus): PowerView {
  return status.power ?? INERT_POWER_VIEW;
}

function roleView(power: PowerView, role: PowerRole): PowerRoleView {
  return power[role];
}

/** The roles a scope choice covers. */
export function covered(scope: PowerScope | null): PowerRole[] {
  const parts = scope?.split("+") ?? [];
  return ROLES.filter((r) => parts.includes(r) || (r !== "assistant" && parts.includes("both")));
}

/** The scope a set of roles is, for writing it. */
export function scopeOf(roles: readonly PowerRole[]): PowerScope | null {
  const chat = roles.includes("chat");
  const background = roles.includes("background");
  const work = chat && background ? "both" : chat ? "chat" : background ? "background" : null;
  if (!roles.includes("assistant")) return work;
  return work ? `${work}+assistant` : "assistant";
}

/** The quiet mark a footer row or the composer wears for its role. */
export type PowerTag = "on_battery" | "kept_local";

/** null unless status && status.configured && route is "cloud" | "kept_local" — the same zero-pixel
 *  contract `localModelActivity` keeps. "needs_consent" deliberately shows nothing here: the strip
 *  owns it, and the local model really is still answering. */
export function powerTag(status: LocalLlmStatus | null, role: LocalRole): PowerTag | null {
  if (!status || !status.configured) return null;
  const route = roleView(powerOf(status), role).route;
  if (route === "cloud") return "on_battery";
  if (route === "kept_local") return "kept_local";
  return null;
}

/** Whether the On battery section can do anything here, and if not, which explanation it owes. */
export type PowerGate =
  | "cloud_only"
  | "loading"
  | "no_key"
  | "key_unreadable"
  | "not_with_roles"
  | "no_battery"
  | "ready";

/** Evaluated in order: the first answer that applies is the one the section shows. */
export function powerGate(
  configured: boolean,
  anyLocalRoleWithModel: boolean,
  status: LocalLlmStatus | null,
): PowerGate {
  if (!configured || !anyLocalRoleWithModel) return "cloud_only";
  if (!status) return "loading";
  const power = powerOf(status);
  // A machine that really has no battery first: on a desktop nothing here can ever apply, and
  // explaining which key or role would "make this available" would promise something that won't
  // happen. Only a positive AC reading counts — an unreadable sample is not evidence of a desktop.
  if (!power.has_battery && power.source === "ac") return "no_battery";
  const blocked = ROLES.map((r) => roleView(power, r).blocked);
  if (blocked.every((b) => b !== null)) {
    // Unreadable first: "no key" must never be said about keys PM simply couldn't read.
    if (blocked.includes("key_unreadable")) return "key_unreadable";
    // The keyless copy says no cloud provider is set up, which a background-only key makes false.
    if (blocked.includes("no_key") && !power.any_cloud_key) return "no_key";
    return "not_with_roles";
  }
  return "ready";
}

/** "chat", "background work", "chat and background work", and the same with the assistant. */
export function whoPhrase(chat: boolean, background: boolean, assistant = false): string {
  if (assistant) {
    if (chat && background) return say("chat, background work and the assistant");
    if (chat) return say("chat and the assistant");
    if (background) return say("background work and the assistant");
    return say("the assistant");
  }
  if (chat && background) return say("chat and background work");
  if (chat) return say("chat");
  if (background) return say("background work");
  return say("nothing");
}

export function who(roles: readonly PowerRole[]): string {
  return whoPhrase(
    roles.includes("chat"),
    roles.includes("background"),
    roles.includes("assistant"),
  );
}

/** What the consent question names as the thing that would leave the machine. */
export function askPhrase(roles: readonly PowerRole[]): string {
  const chat = roles.includes("chat");
  const background = roles.includes("background");
  // Named for what it reads: the assistant looks through all of PM.
  if (roles.includes("assistant")) {
    if (chat && background)
      return say("your chats, background work and what the assistant reads (all of PM)");
    if (chat) return say("your chats and what the assistant reads (all of PM)");
    if (background) return say("background work and what the assistant reads (all of PM)");
    return say("what the assistant reads (all of PM)");
  }
  if (chat && background) return say("your chats and background work");
  // Titles, summaries and learning are written from the user's chats, so a yes to "background work"
  // must not sound like it keeps every word of a conversation local.
  if (background)
    return say(
      "background work (filing, and the titles, summaries and learning PM writes from your chats)",
    );
  return say("your chats");
}

/** " at 58%", or nothing when PM has no percentage to quote. */
function atPercent(percent: number | null): string {
  return percent == null ? "" : say(" at {percent}%", { percent });
}

const ROLE_NAME: Record<PowerRole, string> = {
  chat: say("Chat"),
  background: say("Background work"),
  assistant: say("The assistant"),
};

/** Why one role can't be moved, as a clause with no full stop (callers punctuate). `row` is what
 *  the role's list calls the Local AI row (`localRowName`). */
export function blockedReason(
  role: PowerRole,
  blocked: PowerBlocked,
  power: PowerView,
  row = say("This computer"),
): string {
  const name = ROLE_NAME[role];
  switch (blocked) {
    case "cloud_routing":
      return say("{name} already uses the cloud", { name });
    case "local_only":
      return say("{name}'s list is only {row}, with no cloud model after it", { name, row });
    case "no_local_model":
      return say("{name} has no local model", { name });
    case "no_key": {
      // The one asymmetric key rule: background may use its own key, chat only the main one. A
      // background-key-only setup reads as "no key" for chat, and saying just that would be a lie
      // about a key the user can see in Settings.
      // That rule is OpenRouter's: a chat on a provider of the person's own is missing THAT key, and
      // a background key beside it changes nothing.
      const provider = roleView(power, role).cloud_provider ?? "openrouter";
      return role === "chat" && power.any_cloud_key && !isDirect(provider)
        ? say("Chat uses your main OpenRouter key, and only a background key is set up")
        : say("{name} has no {provider} key to use", { name, provider: providerName(provider) });
    }
    case "key_unreadable":
      return say("PM can't read your saved keys right now");
    case "paused": {
      // A free Gemini key where PM only uses paid ones: the policy never moves a role onto a provider
      // that would fail every call.
      const provider = roleView(power, role).cloud_provider ?? "openrouter";
      return say(
        "{name} is on {provider}, which is paused (PM only uses paid {provider} keys where you are)",
        { name, provider: providerName(provider) },
      );
    }
    case "limit_reached": {
      // The person's own daily limit: the policy never moves a role onto a provider the send seam
      // would refuse. No "for today": a limit PM can't read also lands here, and that one does not
      // lift at midnight (the settings card carries the exact words).
      const provider = roleView(power, role).cloud_provider ?? "openrouter";
      return say("{name} is on {provider}, which your daily limit has paused", {
        name,
        provider: providerName(provider),
      });
    }
  }
}

/** The models these roles run on in Local AI. A role already on the cloud has none to name. */
function modelsOf(power: PowerView, roles: readonly PowerRole[]): string[] {
  const models = roles
    .filter((r) => roleView(power, r).blocked !== "cloud_routing")
    .map((r) => roleView(power, r).local_model ?? "")
    .filter(Boolean);
  return [...new Set(models)];
}

/** What a sentence calls them: "your local model", unless one runs in Ollama's cloud. */
export function mine(power: PowerView | null, roles: readonly PowerRole[] = ROLES): string {
  return localModelWords(power ? modelsOf(power, roles) : []);
}

/** Whether any of them runs in Ollama's cloud, so no sentence may call them all local. */
export function anyInCloud(power: PowerView | null, roles: readonly PowerRole[] = ROLES): boolean {
  return !!power && modelsOf(power, roles).some((m) => inOllamaCloud(m));
}

/** Whether all of them run in Ollama's cloud, so moving these roles saves this computer no power. */
export function nothingToSave(power: PowerView, roles: readonly PowerRole[] = ROLES): boolean {
  const models = modelsOf(power, roles);
  return models.length > 0 && models.every((m) => inOllamaCloud(m));
}

/** Why ticking this role moves nothing here, as a sentence, or null when it would move. */
export function roleNote(role: PowerRole, power: PowerView, row?: string): string | null {
  const blocked = roleView(power, role).blocked;
  return blocked === null
    ? null
    : say("Nothing to move now: {reason}.", { reason: blockedReason(role, blocked, power, row) });
}

/** The roles the chosen scope covers that nothing else stops from moving. */
function movableNow(power: PowerView): PowerRole[] {
  return covered(power.roles).filter((r) => roleView(power, r).blocked === null);
}

/** ", after asking you once" when some of those roles haven't been agreed to yet. */
function askingFirst(power: PowerView, roles: readonly PowerRole[]): string {
  const agreed = covered(power.consent);
  return roles.every((r) => agreed.includes(r)) ? "" : say(", after asking you once");
}

/** Which of the ticked roles PM still has to ask about, or null when it has every answer. */
export function consentLine(power: PowerView): string | null {
  const waiting = movableNow(power);
  const open = askingFirst(power, waiting)
    ? waiting.filter((r) => !covered(power.consent).includes(r))
    : [];
  return open.length === 0
    ? null
    : say("PM asks you once before it moves {open} for the first time.", { open: who(open) });
}

/** The section's live readout, first match wins. The consent buttons are not part of it — the
 *  section renders those beside it when `consent_needed`. `loaded*` are the status's `*_loaded`. */
export function powerReadout(
  power: PowerView,
  loadedChat: boolean | null,
  loadedBackground: boolean | null,
): string {
  const t = power.threshold;
  const at = atPercent(power.percent);
  const plugged =
    power.percent == null
      ? say("Plugged in.")
      : say("Plugged in, battery at {percent}%.", { percent: power.percent });

  // Only while PM really is acting as though it's plugged in. An unreadable sample doesn't undo a
  // settled battery state at once — it has to last the same minute as any other change — and until
  // then the rows below describe what PM is actually doing.
  if (power.source === "unknown" && power.state === "mains") {
    return say(
      "PM can't tell right now whether you're plugged in, so it's acting as though you are.",
    );
  }
  if (power.state !== "mains" && power.source === "ac") {
    // "Moves back" only if something actually moved. Otherwise nothing ever left the machine, and
    // the minute the latch is waiting out changes nothing anyone would notice.
    return ROLES.some((r) => roleView(power, r).route === "cloud")
      ? say("Plugged in. PM moves back to {power} in about a minute.", { power: mine(power) })
      : say("Plugged in. PM is using {power}.", { power: mine(power) });
  }
  if (power.moves_in !== null) {
    return say("On battery{at}. PM is about to move {who} to the cloud.", {
      at,
      who: who(covered(power.moving)),
    });
  }
  if (power.state === "mains" && power.source === "battery") {
    if (t === ANY_CHARGE) return say("On battery{at}.", { at });
    return say(
      "On battery{at}. PM waits a minute before acting on a change, so unplugging to move the laptop changes nothing.",
      { at },
    );
  }
  if (power.state === "mains") {
    if (t === 0) {
      return say("{plugged} PM uses {power} as normal, and switching on battery is off.", {
        plugged,
        power: mine(power),
      });
    }
    const movable = movableNow(power);
    if (movable.length === 0) {
      return say("{plugged} With what you've chosen below, nothing would move on battery.", {
        plugged,
      });
    }
    if (power.keep_local) {
      return say(
        "{plugged} You've asked PM to keep using {power} until you quit, so nothing moves on battery.",
        { plugged, power: mine(power) },
      );
    }
    if (t === ANY_CHARGE) {
      return say("{plugged} Once you unplug, PM moves {movable} to the cloud{power}.", {
        plugged,
        movable: who(movable),
        power: askingFirst(power, movable),
      });
    }
    return say("{plugged} On battery at {t}% or below, PM moves {movable} to the cloud{power}.", {
      plugged,
      t,
      movable: who(movable),
      power: askingFirst(power, movable),
    });
  }
  if (power.state === "battery") {
    if (t === 0)
      return say("On battery{at}. Switching is off, so PM keeps using {power}.", {
        at,
        power: mine(power),
      });
    const movable = movableNow(power);
    if (movable.length === 0) {
      return say(
        "On battery{at}. With what you've chosen below, nothing moves, so PM keeps using {power}.",
        { at, power: mine(power) },
      );
    }
    if (power.keep_local) {
      return say(
        "On battery{at}. You asked PM to keep using {power} until you quit, so nothing moves.",
        { at, power: mine(power) },
      );
    }
    if (power.hold === "here") {
      return say("On battery{at}. You chose to stay on {power} until you plug in.", {
        at,
        power: mine(power),
      });
    }
    // A battery that won't say its charge is never "low" (Rust's rule), so there is no level to wait
    // for. And at or below the level, the move is a settle away, not a further drop away.
    if (power.percent == null) {
      return say(
        "On battery. Your battery isn't reporting its charge, so PM keeps using {power}.",
        { power: mine(power) },
      );
    }
    if (power.percent <= t) {
      return say(
        "On battery{at}. Once that has lasted a minute, PM moves {movable} to the cloud{power}.",
        { at, movable: who(movable), power: askingFirst(power, movable) },
      );
    }
    return say(
      "On battery{at}. PM keeps using {power} until the battery falls to {t}%, then moves {movable} to the cloud{power2}.",
      { at, power: mine(power), t, movable: who(movable), power2: askingFirst(power, movable) },
    );
  }

  // battery_low
  const routed = (route: PowerRoleView["route"]) =>
    ROLES.filter((r) => roleView(power, r).route === route);
  const cloud = routed("cloud");
  if (cloud.length > 0) {
    const saving = nothingToSave(power, cloud)
      ? say("That saves no power, as {power} doesn't run on this computer", {
          power: mine(power, cloud),
        })
      : say("That {reducespower}", { reducespower: REDUCES_POWER });
    let text =
      t === ANY_CHARGE || power.hold === "cloud"
        ? sayCount(
            cloud.length,
            "On battery{at}, so {cloud} is going to the cloud. {saving}. PM moves back to {power} soon after you plug in.",
            "On battery{at}, so {cloud} are going to the cloud. {saving}. PM moves back to {power} soon after you plug in.",
            { at, cloud: who(cloud), saving, power: mine(power, cloud) },
          )
        : sayCount(
            cloud.length,
            "On battery{at}, so {cloud} is going to the cloud. {saving}. PM moves back to {power} about a minute after you plug in, or if the battery climbs back to {returnAt}%.",
            "On battery{at}, so {cloud} are going to the cloud. {saving}. PM moves back to {power} about a minute after you plug in, or if the battery climbs back to {returnAt}%.",
            { at, cloud: who(cloud), saving, power: mine(power, cloud), returnAt: power.return_at },
          );
    // A parked model still on the card is the part of the saving the switch alone doesn't get, and
    // the one place this readout can point at the setting that does.
    const loaded: string[] = [];
    for (const role of cloud) {
      const model = roleView(power, role).local_model;
      const isLoaded =
        role === "chat"
          ? loadedChat
          : role === "background" || !power.assistant_own
            ? loadedBackground
            : null;
      if (isLoaded === true && model && !loaded.includes(model)) loaded.push(model);
    }
    if (loaded.length > 0) {
      // "Below": the readout is On battery's own, and the row it names sits further down the same
      // section — never a pointer into another one.
      text += ` ${sayCount(
        loaded.length,
        '{models} is still loaded on your graphics card, and a loaded model keeps the card drawing power. To hand it back on battery, choose a time for "On battery, hand the memory back" below.',
        '{models} are still loaded on your graphics card, and a loaded model keeps the card drawing power. To hand them back on battery, choose a time for "On battery, hand the memory back" below.',
        { models: sayList(loaded) },
      )}`;
    }
    return text;
  }
  if (routed("needs_consent").length > 0) {
    return say(
      "On battery{at}. PM is waiting for your go-ahead before it uses the cloud, and is staying on {power} until then.",
      { at, power: mine(power) },
    );
  }
  if (routed("kept_local").length > 0) {
    return say(
      "On battery{at}. You asked PM to keep using {power} until you quit, so nothing has moved.",
      { at, power: mine(power) },
    );
  }
  return say(
    "On battery{at}. Nothing you've chosen to move can use the cloud with your current setup, so PM is staying on {power}.",
    { at, power: mine(power) },
  );
}

/**
 * On battery in one sentence, for a readout outside the section — or null where there is nothing to
 * summarise (no local model to move, or the status not read yet). First match wins, and every branch
 * is a reading of the gate and the snapshot, never a re-derivation of either.
 */
export function powerSummary(
  gate: PowerGate,
  power: PowerView | null,
  row = say("This computer"),
): string | null {
  switch (gate) {
    case "cloud_only":
    case "loading":
      return null;
    case "no_battery":
      return say("No battery on this computer, so On battery never applies.");
    case "no_key":
      return say("On battery, PM stays on {power} — there's no cloud key to move to.", {
        power: mine(power),
      });
    case "key_unreadable":
      return say("On battery, PM stays on {power} while it can't read your saved keys.", {
        power: mine(power),
      });
    case "not_with_roles":
      return say(
        "On battery, PM stays on {power} — no role's list starts with {row} and has a cloud model after it.",
        { power: mine(power), row },
      );
    case "ready":
      break;
  }
  if (!power) return null;
  if (power.consent_needed) {
    return say("PM is waiting for your answer about using the cloud on battery.");
  }
  const cloud = ROLES.filter((r) => roleView(power, r).route === "cloud");
  if (cloud.length > 0) {
    return sayCount(
      cloud.length,
      "On battery, so {cloud} is on your cloud model until you plug in.",
      "On battery, so {cloud} are on your cloud model until you plug in.",
      { cloud: who(cloud) },
    );
  }
  if (power.keep_local)
    return say("You've asked PM to keep using {power} until you quit.", { power: mine(power) });
  if (power.threshold === 0)
    return say("On battery, PM stays on {power} — switching is off.", { power: mine(power) });
  const movable = movableNow(power);
  if (movable.length === 0)
    return say("On battery, nothing you've chosen would move to the cloud.");
  if (power.threshold === ANY_CHARGE) {
    return say("As soon as you unplug, PM moves {movable} to your cloud model{power}.", {
      movable: who(movable),
      power: askingFirst(power, movable),
    });
  }
  return say(
    "On battery at {threshold}% or below, PM moves {movable} to your cloud model{power}.",
    { threshold: power.threshold, movable: who(movable), power: askingFirst(power, movable) },
  );
}

/** The roles waiting for the person's yes. */
export function askedAbout(power: PowerView): PowerRole[] {
  return ROLES.filter((r) => roleView(power, r).route === "needs_consent");
}

/** The strip's one line while PM counts down after the plug was pulled. */
export function movingLine(power: PowerView, seconds: number): string {
  const moving = who(covered(power.moving));
  return seconds > 0
    ? sayCount(
        seconds,
        "Unplugged. Moving {moving} to the cloud in {n} second.",
        "Unplugged. Moving {moving} to the cloud in {n} seconds.",
        { moving },
      )
    : say("Unplugged. Moving {moving} to the cloud.", { moving });
}

/** The consent question's first paragraph, naming only the roles that are actually waiting on it. */
export function consentText(power: PowerView): string {
  const asked = askedAbout(power);
  const local = mine(power, asked);
  // A model in Ollama's cloud costs no power here, so the question can't offer to save any.
  const idle = nothingToSave(power, asked);
  const offer = (model: string) => {
    const words = {
      percent: atPercent(power.percent),
      work: askPhrase(asked),
      model,
      local,
    };
    if (idle)
      return say(
        "You're on battery{percent}. PM can send {work} to {model} instead of {local}, until you plug in. That saves no power, as it doesn't run on this computer.",
        words,
      );
    if (anyInCloud(power, asked))
      return say(
        "You're on battery{percent}. To reduce power use, PM can send {work} to {model} instead of {local}, until you plug in. Moving the one in Ollama's cloud saves no power.",
        words,
      );
    return asked.length === 1 && asked[0] !== "chat"
      ? say(
          "You're on battery{percent}. To reduce power use, PM can send {work} to {model} instead of running it on your graphics card, until you plug in.",
          words,
        )
      : say(
          "You're on battery{percent}. To reduce power use, PM can send {work} to {model} instead of running them on your graphics card, until you plug in.",
          words,
        );
  };
  const untilThen = say("Until you answer, PM keeps using {local}.", { local });
  const providers = asked.map((r) => roleView(power, r).cloud_provider ?? "openrouter");
  const distinct = [...new Set(providers)];
  // Everything on OpenRouter is the text this question has always had, word for word.
  if (distinct.every((p) => !isDirect(p)) || distinct.length === 0) {
    return [
      offer(say("your {name} cloud model", { name: "OpenRouter" })),
      idle
        ? say(
            "While it does, what you send goes to OpenRouter instead of Ollama's cloud and is billed to your OpenRouter key at your cloud model's usual rates.",
          )
        : say(
            "While it does, what you send leaves this machine and is billed to your OpenRouter key at your cloud model's usual rates.",
          ),
      untilThen,
    ].join(" ");
  }
  const direct = sayList(distinct.filter(isDirect).map(providerName));
  // A key on Google's free tier is not billed, and Google may train on what is sent: the question
  // must say that and never "billed" for it (a paused one never gets here, `paused` blocks it).
  const free = freeAsked(asked, power);
  if (distinct.length === 1) {
    const name = providerName(distinct[0]);
    if (free.length > 0) {
      return [
        offer(say("your {name} cloud model", { name })),
        idle
          ? say(
              "While it does, what you send goes straight to {name} instead of Ollama's cloud on a key PM treats as FREE (it is free, or PM couldn't tell).",
              { name },
            )
          : say(
              "While it does, what you send leaves this machine and goes straight to {name} on a key PM treats as FREE (it is free, or PM couldn't tell).",
              { name },
            ),
        say(
          "If it is free, Google may train on it and people at Google may read it, nothing is billed, and the daily limits are small. If it is really paid, it is charged at your cloud model's usual rates.",
        ),
        untilThen,
      ].join(" ");
    }
    return [
      offer(say("your {name} cloud model", { name })),
      // "which" would read as Ollama's cloud once that is named last.
      idle
        ? say(
            "While it does, what you send goes straight to {name} instead of Ollama's cloud, and {name} isn't zero data retention.",
            { name },
          )
        : say(
            "While it does, what you send leaves this machine and goes straight to {name}, which isn't zero data retention.",
            { name },
          ),
      say("It's billed to your {name} key at your cloud model's usual rates.", { name }),
      untilThen,
    ].join(" ");
  }
  // Two roles on two providers: say which is which, so a yes to one isn't read as a yes to both.
  const which = sayList(
    asked.map((r, i) =>
      say("{provider} for {role}", {
        provider: providerName(providers[i]),
        role:
          r === "chat"
            ? say("Chat")
            : r === "background"
              ? say("Background")
              : say("the assistant"),
      }),
    ),
  );
  const billing =
    free.length > 0
      ? say(
          "What goes to {providers} is on a key PM treats as FREE (it is free, or PM couldn't tell). If it is free, Google may train on it and people at Google may read it, and nothing is billed there; if it is really paid, it is charged at the usual rates. The rest is billed to each provider's key at your cloud models' usual rates.",
          { providers: sayList(free.map(providerName)) },
        )
      : say("It's billed to each provider's key at your cloud models' usual rates.");
  return [
    offer(say("your cloud models ({which})", { which })),
    idle
      ? say(
          "While it does, what you send goes to {names} instead of Ollama's cloud, and what goes to {direct} goes straight there, which isn't zero data retention.",
          { names: sayList(distinct.map(providerName)), direct },
        )
      : say(
          "While it does, what you send leaves this machine, and what goes to {direct} goes straight there, which isn't zero data retention.",
          { direct },
        ),
    billing,
    untilThen,
  ].join(" ");
}

/** Whether a role's cloud leg is on a provider with tiers whose key reads as free. A missing word
 *  reads as free (Unknown is free), and a paused one counts too: it can't be asked about, but it
 *  must never read as billed. */
function roleOnFree(power: PowerView, role: PowerRole): boolean {
  const v = roleView(power, role);
  const provider = v.cloud_provider ?? "openrouter";
  return hasTiers(directInfo(provider)) && v.route_terms !== "paid";
}

/** The providers among `roles` that are on a free key, in order, once each. */
function freeAsked(roles: readonly PowerRole[], power: PowerView): string[] {
  const out: string[] = [];
  for (const r of roles) {
    const provider = roleView(power, r).cloud_provider ?? "openrouter";
    if (roleOnFree(power, r) && !out.includes(provider)) out.push(provider);
  }
  return out;
}

/** What the On battery "Costs" line says about money. Everything on OpenRouter and OpenAI, and a
 *  paid Gemini key, is billed to a key (the line it has always had); a free Gemini key is not billed
 *  and says what Google does with it instead. */
export function costClause(power: PowerView | null): string {
  const names = cloudNames(power);
  if (!power) return say("is billed to your {names} key", { names });
  const roles = covered(power.roles);
  const free = freeAsked(roles, power);
  if (free.length === 0) return say("is billed to your {names} key", { names });
  const freeNames = sayList(free.map(providerName));
  const allFree = roles.every((r) => roleOnFree(power, r));
  return allFree
    ? say(
        "goes to your {names} key, which PM treats as free: if it is, nothing is billed but Google may train on it, and a key that is really paid is charged at the usual rates",
        { names },
      )
    : say(
        "goes to your {names} keys: what goes to {freeNames} is on a key PM treats as free (if it is, nothing is billed but Google may train on it; if it is really paid, it is charged), and the rest is billed to your key",
        { names, freeNames },
      );
}

/** Who the cloud is, for the On battery copy: "OpenRouter", "OpenAI", or "OpenRouter and OpenAI"
 *  when the ticked roles are on different providers. */
export function cloudNames(power: PowerView | null): string {
  if (!power) return "OpenRouter";
  const names = [
    ...new Set(covered(power.roles).map((r) => roleView(power, r).cloud_provider ?? "openrouter")),
  ].map(providerName);
  return sayList(names);
}

/** The retention caveat the On battery cost line adds when some cloud role is on a provider of the
 *  person's own, or null when none is. */
export function directRetentionNote(power: PowerView | null): string | null {
  if (!power) return null;
  const direct = [
    ...new Set(
      covered(power.roles)
        .map((r) => roleView(power, r).cloud_provider)
        .filter((p): p is NonNullable<typeof p> => p != null && isDirect(p)),
    ),
  ];
  if (direct.length === 0) return null;
  // Each provider says its own thing: OpenAI's 30 days is OpenAI's figure, and Google gave none. A
  // provider with tiers says it by the terms of the role on it, and a missing word reads as free.
  const lines: string[] = [];
  for (const provider of direct) {
    const info = directInfo(provider);
    const role = covered(power.roles).find((r) => roleView(power, r).cloud_provider === provider);
    const free = role !== undefined && roleOnFree(power, role);
    const line = info
      ? free
        ? info.retention.free
        : info.retention.paid
      : say("{provider} keeps requests for a limited time.", { provider: providerName(provider) });
    if (!lines.includes(line)) lines.push(line);
  }
  return lines.join(" ");
}

/** The sidebar's "on battery" chip, spelled out. `parked` is the role's own local model. */
export function powerDetail(parked: string | null): string {
  const saving = inOllamaCloud(parked)
    ? say("Its own model runs in Ollama's cloud, so this saves no power.")
    : say("That {reducespower}.", { reducespower: REDUCES_POWER });
  return say(
    "On battery, so PM is sending this to the cloud. {saving} It goes back to {localModelWords} after you plug in.",
    { saving, localModelWords: localModelWords([parked]) },
  );
}

/** A power-routed footer row's title: the cloud model answering, and the local one parked. */
export function onBatteryRowTitle(cloud: string | null, parked: string | null): string {
  return parked
    ? say("{x} — on the cloud while you're on battery; {parked} is waiting on this computer", {
        x: cloud ?? say("your cloud model"),
        parked,
      })
    : say("{x} — on the cloud while you're on battery", { x: cloud ?? say("your cloud model") });
}

/** The sidebar's "kept local" chip, spelled out. */
export function keptLocalTitle(local: string | null): string {
  return say("On battery, but you asked PM to keep using {x} until you quit.", {
    x: local ?? say("your local model"),
  });
}

/** The composer chip's title while chat is power-routed. `parked` is chat's own local model. */
export function composerPowerTitle(parked: string | null): string {
  const saving = inOllamaCloud(parked)
    ? say("Its own model runs in Ollama's cloud, so this saves no power.")
    : say("That {reducespower}.", { reducespower: REDUCES_POWER });
  return say(
    "On battery, so chat is going to your cloud model. {saving} Manage it in Settings → AI & Models → On battery.",
    { saving },
  );
}
