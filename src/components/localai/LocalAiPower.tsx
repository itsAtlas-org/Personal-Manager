// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState, type ReactNode } from "react";

import { localRowName } from "../../lib/directProviders";
import { keepLocalOnBattery, setLocalPowerPolicy } from "../../lib/ipc";
import {
  anyInCloud,
  blockedReason,
  consentLine,
  costClause,
  directRetentionNote,
  mine,
  nothingToSave,
  powerGate,
  powerOf,
  powerReadout,
  REDUCES_POWER,
  scopeNote,
  THRESHOLD_OPTIONS,
  type PowerGate,
} from "../../lib/powerRoute";
import type { LocalLlmStatus, PowerScope, PowerView } from "../../lib/types";
import {
  Button,
  Callout,
  Collapsible,
  RadioChoice,
  SectionInfo,
  SectionLabel,
  Select,
  SettingRow,
  Toggle,
} from "../ui";
import { PowerConsentAsk } from "../PowerConsentStrip";
import { BatteryReleaseRow } from "./BatteryReleaseRow";
import { SectionLink } from "./SectionLink";
import { sectionHelp, sectionLabel } from "./sections";
import { useReleaseSettings, type ReleaseSettings } from "./useReleaseSettings";
import { say, sayWith } from "../../kit/lib/words";

/** The three What moves options, in the order shown — each with who it suits, so the choice is
 *  made against a reason rather than a label. */
const SCOPES: ReadonlyArray<{ value: PowerScope; label: string; detail: string }> = [
  {
    value: "both",
    label: say("Chat and background work"),
    detail: say(
      "Everything that runs on your local model moves to the cloud while the battery is low. Suits you if battery life matters more to you than keeping requests on this machine.",
    ),
  },
  {
    value: "chat",
    label: say("Chat only"),
    detail: say(
      "Your conversations move; background work stays where it is. Suits you if background work already runs on the cloud, or if you'd rather the filing, titles, summaries and learning PM does — from your files and your chats — never leave this machine.",
    ),
  },
  {
    value: "background",
    label: say("Background work only"),
    detail: say(
      "Filing, titles, summaries and learning move; the replies in your conversations stay on your local model. Titles, summaries and learning are written from your chats, so the text they read moves with them. Suits you if most of your battery goes on the work PM does in the background, and you'd rather your replies keep coming from your own model. Background work runs on its own schedule, often while you're not looking.",
    ),
  },
];

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The same three where a chosen model runs in Ollama's cloud: nothing there is kept on this
 *  machine, and moving it saves no power. */
function cloudDetail(scope: PowerScope, local: string): string {
  switch (scope) {
    case "both":
      return say(
        "Everything that runs on {local} moves to your cloud model while the battery is low.",
        { local },
      );
    case "chat":
      return say("Your conversations move; background work stays where it is.");
    case "background":
      return say(
        "Filing, titles, summaries and learning move; the replies in your conversations stay where they are. Titles, summaries and learning are written from your chats, so the text they read moves with them.",
      );
  }
}

/** The offered levels, plus a stored one that isn't among them (in order), so the Select can show
 *  what is really stored rather than silently snapping to a neighbour. */
function thresholdOptions(current: number | null): number[] {
  const options: number[] = [...THRESHOLD_OPTIONS];
  if (current != null && !options.includes(current)) {
    options.push(current);
    options.sort((a, b) => a - b);
  }
  return options;
}

/**
 * "On battery" (#432) — every decision PM makes because a laptop is on battery, in two groups that
 * each say what they save and what they cost: moving work to the cloud, and handing the graphics
 * card's memory back. The second needs no cloud at all, which is why it is here rather than only
 * beside the release policy it shares its storage with.
 *
 * Everything it says comes from the status's `power` object, which Rust computes with the same
 * functions routing uses; this section words it and never re-derives a level, a band or a time.
 * While the status hasn't arrived, every control is disabled and none shows a value — a 60% presented
 * as the user's choice before PM has read it would be a default dressed up as a fact.
 *
 * Writes are optimistic and the next snapshot is the truth: every command pings the status, so a
 * fresh snapshot lands within a moment and replaces whatever was assumed. A rejected write drops
 * the assumption at once and says why, rather than leaving a control showing a value PM never stored.
 */
export function LocalAiPower({
  status,
  configured,
  anyLocalRoleWithModel,
  onError,
  release: shared,
  error,
  elsewhere = false,
  open,
  onOpenChange,
}: {
  status: LocalLlmStatus | null;
  configured: boolean;
  anyLocalRoleWithModel: boolean;
  /** The saved server is another machine (`server_elsewhere`): the list row these sentences point at
   *  is then "Your Local AI server". The battery is still this computer's. */
  elsewhere?: boolean;
  onError: (message: string | null) => void;
  /** The tab's release settings (`useReleaseSettings`), shared with Model memory. Without one — a
   *  standalone render — the section reads its own. */
  release?: ReleaseSettings;
  /** Something in this section went wrong, said here rather than at the top of the tab. */
  error?: string | null;
  /** The controls' fold, held by the tab so a pointer can open it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  // Always called, because a hook can't be conditional; inert whenever the tab handed one down.
  const own = useReleaseSettings({ status, enabled: !shared });
  const release = shared ?? own;

  const [optimistic, setOptimistic] = useState<{
    threshold?: number;
    roles?: PowerScope;
    keepLocal?: boolean;
  }>({});
  // Every fresh snapshot is the truth.
  useEffect(() => setOptimistic({}), [status]);

  const gate = powerGate(configured, anyLocalRoleWithModel, status);
  const power = status ? powerOf(status) : null;
  // What the role lists call the Local AI row.
  const row = localRowName(elsewhere, [power?.chat.local_model, power?.background.local_model]);
  // A model in Ollama's cloud is never called local, and moving it saves no power.
  const local = mine(power);
  const anyCloud = anyInCloud(power);

  const idle = power != null && nothingToSave(power);
  // Set only when a role's cloud is a provider of the person's own, which keeps requests.
  const retention = directRetentionNote(power);
  // The free-key aside in the fold is for someone who has a role on Gemini; nobody else reads it.
  const geminiRole =
    power?.chat.cloud_provider === "gemini" || power?.background.cloud_provider === "gemini";
  const ready = gate === "ready";
  // A machine PM found no battery on. Only a positive reading counts: no power readout yet is not
  // evidence of a desktop.
  const desktop = power != null && !power.has_battery && power.source === "ac";
  // Nothing here can apply yet — no local model to move, or no battery to be on — so the controls
  // fold away under the gate that says why. Folded, not removed: they stay mounted and disabled, so
  // what this section would do is still there to read.
  const folded = gate === "cloud_only" || gate === "no_battery";

  const threshold = optimistic.threshold ?? power?.threshold ?? null;
  const roles = optimistic.roles ?? power?.roles ?? null;
  const keepLocal = optimistic.keepLocal ?? power?.keep_local ?? false;

  function write(patch: typeof optimistic, send: () => Promise<void>) {
    // This section's last error was about a write this one supersedes.
    onError(null);
    setOptimistic((o) => ({ ...o, ...patch }));
    void send().catch((e: unknown) => {
      setOptimistic({});
      onError(String(e));
    });
  }

  const groups = (
    <div className="mt-3 space-y-5">
      <div className="space-y-3">
        <h3 className="text-xs font-medium text-ink3">{say("Moving work to the cloud")}</h3>
        {/* Unfolded: what a choice saves and costs is the reason to make it, not prose. */}
        <p className="text-xs text-ink4">
          {idle
            ? say(
                "Saves: nothing, as {local} doesn't run on this computer. Costs: what you send goes to your cloud model instead and {power}, and PM asks you before the first time.{x} Needs: a cloud key, and a job whose list starts with {row} and has a cloud model after it.",
                { local, power: costClause(power), x: retention ? ` ${retention}` : "", row },
              )
            : anyCloud
              ? say(
                  "Saves: sending requests to your cloud model {reducespower}. A model in Ollama's cloud uses none, so moving it saves none. Costs: what you send leaves this computer and {power}, and PM asks you before the first time.{x} Needs: a cloud key, and a job whose list starts with {row} and has a cloud model after it.",
                  {
                    reducespower: REDUCES_POWER,
                    power: costClause(power),
                    x: retention ? ` ${retention}` : "",
                    row,
                  },
                )
              : say(
                  "Saves: sending requests to your cloud model {reducespower}. Costs: what you send leaves this computer and {power}, and PM asks you before the first time.{x} Needs: a cloud key, and a job whose list starts with {row} and has a cloud model after it.",
                  {
                    reducespower: REDUCES_POWER,
                    power: costClause(power),
                    x: retention ? ` ${retention}` : "",
                    row,
                  },
                )}
        </p>
        <SettingRow label={say("Switch to the cloud at")} helpId="settings-localai-power">
          {(a11y) => (
            <Select
              {...a11y}
              value={threshold == null ? "" : String(threshold)}
              disabled={!ready}
              onChange={(e) => {
                const t = Number(e.target.value);
                write({ threshold: t }, () => setLocalPowerPolicy({ threshold: t }));
              }}
            >
              {/* Not a value: a placeholder so nothing is presented as stored before PM knows. */}
              {threshold == null && <option value="">—</option>}
              {thresholdOptions(threshold).map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? (
                    say("Never")
                  ) : (
                    <>
                      {n}
                      {"%"}
                    </>
                  )}
                </option>
              ))}
            </Select>
          )}
        </SettingRow>
        {/* Unfolded: what the chosen level will actually do is a gating fact, not prose. Worded from
            the stored values, so it never describes a level the backend hasn't accepted. */}
        {power && (
          <p className="text-xs text-ink4">
            {power.threshold > 0
              ? say(
                  "When the battery falls to {threshold}%, PM sends new requests to your cloud model. It comes back to {local} about a minute after you plug in, or if the battery climbs back to {returnAt}%. A change has to last a minute before PM acts on it, so unplugging to move the laptop changes nothing.",
                  { threshold: power.threshold, local, returnAt: power.return_at },
                )
              : say(
                  "PM never switches because of the battery. It uses {local} on battery and on mains alike.",
                  { local },
                )}
          </p>
        )}

        <fieldset className="mt-3">
          <legend className="text-xs font-medium text-ink3">{say("What moves")}</legend>
          {SCOPES.map((s) => (
            <RadioChoice
              key={s.value}
              name="power-scope"
              value={s.value}
              current={roles}
              onSelect={(r) => write({ roles: r }, () => setLocalPowerPolicy({ roles: r }))}
              label={s.label}
              detail={anyCloud ? cloudDetail(s.value, local) : s.detail}
              note={power ? scopeNote(s.value, power, row) : undefined}
              disabled={!ready}
            />
          ))}
        </fieldset>

        <SettingRow
          label={
            anyCloud
              ? say("Don't move anything until I quit PM")
              : say("Keep using local until I quit PM")
          }
          helpId="settings-localai-power"
        >
          {(a11y) => (
            // Enabled on mains too, so it can be armed before unplugging and cleared after.
            // Before the status arrives a switch can only look "off"; the title says that isn't an
            // answer, so a default isn't read as the user's state.
            <Toggle
              {...a11y}
              checked={keepLocal}
              disabled={!ready}
              title={gate === "loading" ? say("PM hasn't read this yet.") : undefined}
              onChange={(next) => write({ keepLocal: next }, () => keepLocalOnBattery(next))}
            />
          )}
        </SettingRow>
        <p className="text-xs text-ink4">
          {anyCloud
            ? say("For when you'd rather stay on {local}.", { local })
            : say("For when you're on battery and offline, or simply need your local model.")}{" "}
          {sayWith(
            "It isn't saved: it lasts until you quit PM. With the tray icon on (under {section}), closing the window doesn't quit PM, so it stays on.",
            { section: <SectionLink to="sec-localai-lifecycle" /> },
          )}
        </p>
      </div>

      <div className="space-y-3">
        <h3 className="text-xs font-medium text-ink3">{say("Handing back the graphics card")}</h3>
        <p className="text-xs text-ink4">
          {say(
            "Saves: a graphics card holding a model keeps drawing power even while nothing is asking it anything, so PM unloads it once it has been idle this long. Costs: the next message waits a few seconds while the model loads again. Works with Ollama; nothing leaves this computer.",
          )}
        </p>
        <BatteryReleaseRow release={release} desktop={desktop} configured={configured} />
      </div>
    </div>
  );

  return (
    <div
      id="sec-localai-power"
      data-settings-section
      data-help={sectionHelp("sec-localai-power")}
      className="mt-5 border-t border-border pt-4"
    >
      <SectionLabel>{sectionLabel("sec-localai-power")}</SectionLabel>
      {error && <Callout className="mt-2">{error}</Callout>}

      {/* Unfolded: why the controls are dead is a gating hint, and the doctrine never folds those.
          The controls themselves stay on screen, disabled, so what this section would do is
          visible before it can do it. */}
      {gate !== "ready" && gate !== "loading" && <GateBlock gate={gate} power={power} row={row} />}
      {/* Said, so the disabled controls — the switch can only look "off" — aren't read as what is
          set. */}
      {gate === "loading" && (
        <p className="mt-2 text-xs text-ink4">{say("Reading your power settings…")}</p>
      )}

      {/* Unfolded: a status readout. */}
      {ready && status && power && (
        <>
          <p className="mt-2 text-xs text-ink4">
            {powerReadout(power, status.chat_loaded, status.background_loaded)}
          </p>
          {power.consent_needed && (
            // The same question as the app-wide strip, which the Settings overlay covers.
            <div className="mt-2 flex flex-wrap items-start justify-between gap-3 text-sm text-ink2">
              <PowerConsentAsk power={power} inSettings />
            </div>
          )}
        </>
      )}

      {/* The readout above says what PM will do; the controls wait behind one press. */}
      <Collapsible
        key={folded ? "gated" : "ready"}
        title={folded ? say("What you could set here") : say("Change what PM does on battery")}
        defaultOpen={false}
        open={open}
        onOpenChange={onOpenChange}
        className="mt-3"
      >
        {groups}
      </Collapsible>

      {/* Outside the fold, always: what PM has been allowed to send away, and the way to take it
          back, are never something to go looking for. */}
      {power && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="text-xs text-ink4">{consentLine(power)}</p>
          {power.consent != null && (
            // Deliberately NOT gated on `ready`: taking back permission for data to leave the
            // machine must stay possible whatever else about the setup has changed since.
            <Button
              variant="tertiary"
              size="sm"
              onClick={() =>
                void setLocalPowerPolicy({ consent: "none" }).catch((e: unknown) =>
                  onError(String(e)),
                )
              }
            >
              {say("Withdraw")}
            </Button>
          )}
        </div>
      )}

      <SectionInfo title={say("What this changes, and what it doesn't")}>
        <p>
          {say(
            "Running a model on a dedicated graphics card takes a lot of power. Sending a request to the cloud instead reduces power use by not running inference on your GPU. It doesn't stop the card drawing power altogether: while your server holds the model, the card stays awake. \"On battery, hand the memory back\", in this section, lets PM release it after a quiet spell. Stopping your model server saves the most — that's yours to do; PM never stops it.",
          )}
        </p>
        <p>
          {say(
            "PM decides where a request goes at the moment it sends it. A reply that has started always finishes where it started, and a long job such as filing a big import changes course only between batches.",
          )}
        </p>
        <p>
          {say(
            "Only a role whose list starts with {row}, with a cloud model after it, ever moves. A list that is only {row} never moves to a cloud model, on battery or not.",
            { row },
          )}
        </p>
        <p>
          {geminiRole
            ? say(
                "Requests sent to the cloud are billed to the key of the cloud provider that role uses (a Google Gemini key on the free tier isn't billed), and count towards Usage & cost under your cloud model.",
              )
            : say(
                "Requests sent to the cloud are billed to the key of the cloud provider that role uses, and count towards Usage & cost under your cloud model.",
              )}
        </p>
        <p>
          {say("Desktops, and machines where PM can't read a battery, count as always plugged in.")}
        </p>
      </SectionInfo>
    </div>
  );
}

/** Why the section can't act here, worded for the one reason that applies. */
function GateBlock({
  gate,
  power,
  row,
}: {
  gate: Exclude<PowerGate, "ready" | "loading">;
  power: PowerView | null;
  row: string;
}) {
  const title = (text: string) => <p className="mt-2 text-sm text-ink2">{text}</p>;
  const body = (text: ReactNode) => <p className="mt-1 text-xs text-ink4">{text}</p>;
  switch (gate) {
    case "cloud_only":
      // Not "you're using OpenRouter for everything": a keyless user without a local model uses
      // nothing at all, and a role can be on the cloud for reasons this gate can't see.
      return (
        <>
          {title(say("Switch to the cloud on battery — not available yet"))}
          {body(
            sayWith(
              "This moves work from a local model to your cloud model while a laptop's battery is low. Nothing runs on a local model yet, so there's nothing to move. {section} walks you through setting one up.",
              { section: <SectionLink to="sec-localai-start" /> },
            ),
          )}
        </>
      );
    case "no_key":
      return (
        <>
          {title(say("Switch to cloud on battery — unavailable"))}
          {body(
            power && nothingToSave(power)
              ? say(
                  "{capital} doesn't run on this computer, so there is no power to save by moving it. There are currently no cloud providers set up, but don't worry, PM works without it!",
                  { capital: capital(mine(power)) },
                )
              : say(
                  "Running a local model on a dedicated GPU uses significant power. This setting can send requests to a cloud provider while you're on battery instead to save power. There are currently no cloud providers set up, but don't worry, PM works without it!",
                ),
          )}
          {body(say("Adding a cloud key would make this available."))}
        </>
      );
    case "key_unreadable":
      return (
        <>
          {title(say("Switch to cloud on battery — unavailable right now"))}
          {body(
            say(
              "PM can't read your saved keys at the moment, so it can't tell whether a cloud provider is set up. It stays on {power} until it can.",
              { power: mine(power) },
            ),
          )}
        </>
      );
    case "not_with_roles": {
      const reasons = power
        ? (["chat", "background"] as const).flatMap((role) => {
            const blocked = role === "chat" ? power.chat.blocked : power.background.blocked;
            return blocked ? [`${blockedReason(role, blocked, power, row)}.`] : [];
          })
        : [];
      return (
        <>
          {title(say("Switch to cloud on battery — not used with your roles"))}
          {body(
            <>
              {say(
                "{join} To let PM switch while you're on battery, put {row} above a cloud model in a role's list in AI & Models.",
                { join: reasons.join(" "), row },
              )}
            </>,
          )}
        </>
      );
    }
    case "no_battery":
      return (
        <p className="mt-2 text-xs text-ink4">
          {say(
            "No battery found, so PM treats this machine as always plugged in. Nothing here changes how it works.",
          )}
        </p>
      );
  }
}
