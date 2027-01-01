// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState, type ReactNode } from "react";

import { localRowName } from "../../lib/directProviders";
import { answerBatteryMove, keepLocalOnBattery, setLocalPowerPolicy } from "../../lib/ipc";
import {
  ANY_CHARGE,
  blockedReason,
  consentLine,
  costClause,
  covered,
  directRetentionNote,
  LEVELS,
  mine,
  nothingToSave,
  powerGate,
  powerOf,
  powerReadout,
  roleNote,
  scopeOf,
  who,
  type PowerGate,
  type PowerRole,
} from "../../lib/powerRoute";
import type { LocalLlmStatus, PowerView } from "../../lib/types";
import { Button, Callout, SectionInfo, SectionLabel, Select, SettingRow, Toggle } from "../ui";
import { PowerConsentAsk } from "../PowerConsentStrip";
import { BatteryReleaseRow } from "./BatteryReleaseRow";
import { SectionLink } from "./SectionLink";
import { sectionHelp, sectionLabel } from "./sections";
import { useReleaseSettings, type ReleaseSettings } from "./useReleaseSettings";
import { say, sayCount, sayWith } from "../../kit/lib/words";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What each tick moves, in one line. The assistant's says what makes it a question of its own. */
const MOVES: ReadonlyArray<{ role: PowerRole; label: string; detail: string }> = [
  { role: "chat", label: say("Chat"), detail: say("Your messages and the answers.") },
  {
    role: "background",
    label: say("Background work"),
    detail: say("Filing, titles, summaries and learning, written from your files and chats."),
  },
  {
    role: "assistant",
    label: say("Assistant"),
    detail: say("It reads all of PM, so that goes to the cloud too."),
  },
];

/** The one list of when. Unplugged at any charge comes first; a stored charge that isn't offered is
 *  shown as itself rather than snapping to a neighbour. */
function whenOptions(power: PowerView): { value: string; label: string }[] {
  const waits = [5, 0];
  if (power.threshold === ANY_CHARGE && !waits.includes(power.wait)) waits.push(power.wait);
  const levels: number[] = [...LEVELS];
  if (power.threshold > 0 && power.threshold !== ANY_CHARGE && !levels.includes(power.threshold)) {
    levels.push(power.threshold);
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
 * "On battery" (#432): moving work to the cloud while a laptop is unplugged, and handing the graphics
 * card's memory back.
 *
 * Everything it says comes from the status's `power` object, which Rust computes with the same
 * functions routing uses; this section words it and never re-derives a level, a band or a time.
 * While the status hasn't arrived the switch is disabled and nothing is shown as chosen.
 *
 * Writes are optimistic and the next snapshot is the truth: every command pings the status, so a
 * fresh snapshot lands within a moment and replaces whatever was assumed. A rejected write drops
 * the assumption at once and says why, rather than leaving a control showing a value PM never stored.
 *
 * A tick, and the switch, are the yes for what they name: the line about where it goes and what it
 * costs stands right above them. A role that is ticked without one (the default, from before) is
 * still asked about once, the first time it would move.
 */
export function LocalAiPower({
  status,
  configured,
  anyLocalRoleWithModel,
  onError,
  release: shared,
  error,
  elsewhere = false,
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
}) {
  // Always called, because a hook can't be conditional; inert whenever the tab handed one down.
  const own = useReleaseSettings({ status, enabled: !shared });
  const release = shared ?? own;

  const [optimistic, setOptimistic] = useState<Partial<PowerView>>({});
  // Every fresh snapshot is the truth.
  useEffect(() => setOptimistic({}), [status]);

  const gate = powerGate(configured, anyLocalRoleWithModel, status);
  const stored = status ? powerOf(status) : null;
  const power = stored && { ...stored, ...optimistic };
  // What the role lists call the Local AI row.
  const row = localRowName(elsewhere, [power?.chat.local_model, power?.background.local_model]);
  // Set only when a role's cloud is a provider of the person's own, which keeps requests.
  const retention = directRetentionNote(power);
  const ready = gate === "ready";
  // A machine PM found no battery on. Only a positive reading counts: no power readout yet is not
  // evidence of a desktop.
  const desktop = power != null && !power.has_battery && power.source === "ac";
  const on = power != null && power.threshold > 0;
  const ticked = covered(power?.roles ?? null);
  const asking = power && consentLine(power);

  function write(patch: Partial<PowerView>, send: () => Promise<void>) {
    // This section's last error was about a write this one supersedes.
    onError(null);
    setOptimistic((o) => ({ ...o, ...patch }));
    void send().catch((e: unknown) => {
      setOptimistic({});
      onError(String(e));
    });
  }

  function turn(next: boolean) {
    if (!next) return write({ threshold: 0 }, () => setLocalPowerPolicy({ threshold: 0 }));
    write({ threshold: ANY_CHARGE, wait: 5 }, () =>
      setLocalPowerPolicy({
        threshold: ANY_CHARGE,
        wait: 5,
        consent: scopeOf(ticked) ?? undefined,
      }),
    );
  }

  function tick(role: PowerRole, next: boolean) {
    const roles = scopeOf(next ? [...ticked, role] : ticked.filter((r) => r !== role));
    // Nothing left to move is the switch, off.
    if (!roles) return turn(false);
    write({ roles }, () =>
      setLocalPowerPolicy({ roles, consent: next ? (scopeOf([role]) ?? undefined) : undefined }),
    );
  }

  function when(value: string) {
    const [level, wait] = value.startsWith("any:")
      ? [ANY_CHARGE, Number(value.slice(4))]
      : [Number(value), undefined];
    write({ threshold: level, ...(wait === undefined ? {} : { wait }) }, () =>
      setLocalPowerPolicy({ threshold: level, wait }),
    );
  }

  return (
    <div
      id="sec-localai-power"
      data-settings-section
      data-help={sectionHelp("sec-localai-power")}
      className="mt-5 border-t border-border pt-4"
    >
      <SectionLabel>{sectionLabel("sec-localai-power")}</SectionLabel>
      {error && <Callout className="mt-2">{error}</Callout>}

      {gate !== "ready" && gate !== "loading" && <GateBlock gate={gate} power={power} row={row} />}

      <div className="mt-2 space-y-3">
        <SettingRow
          label={say("Move to the cloud when unplugged")}
          description={
            power
              ? retention
                ? say("Saves battery. What moves leaves this computer and {cost}. {retention}", {
                    cost: costClause(power),
                    retention,
                  })
                : say("Saves battery. What moves leaves this computer and {cost}.", {
                    cost: costClause(power),
                  })
              : undefined
          }
          helpId="settings-localai-power"
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={on}
              disabled={!ready}
              title={gate === "loading" ? say("PM hasn't read this yet.") : undefined}
              onChange={turn}
            />
          )}
        </SettingRow>

        {ready && power && on && (
          <>
            <SettingRow label={say("How soon")} helpId="settings-localai-power">
              {(a11y) => (
                <Select
                  {...a11y}
                  value={
                    power.threshold === ANY_CHARGE ? `any:${power.wait}` : String(power.threshold)
                  }
                  onChange={(e) => when(e.target.value)}
                >
                  {whenOptions(power).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              )}
            </SettingRow>
            <fieldset>
              <legend className="text-sm text-ink2">{say("What moves")}</legend>
              <div className="mt-1 space-y-1">
                {MOVES.map(({ role, label, detail }) => (
                  <label
                    key={role}
                    className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-surface"
                  >
                    <input
                      type="checkbox"
                      checked={ticked.includes(role)}
                      onChange={(e) => tick(role, e.target.checked)}
                      className="mt-0.5 accent-[var(--accent)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm text-ink2">{label}</span>
                      <span className="block text-xs text-ink4">
                        {roleNote(role, power, row) ?? detail}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        )}

        {/* A status readout, with the way to change what is happening now beside it. */}
        {ready && status && power && (on || power.source === "battery") && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-ink4">
              {powerReadout(power, status.chat_loaded, status.background_loaded)}
              {asking && !power.consent_needed && ` ${asking}`}
            </p>
            <NowButtons power={power} onError={onError} />
          </div>
        )}
        {ready && power?.consent_needed && (
          // The same question as the app-wide strip, which the Settings overlay covers.
          <div className="flex flex-wrap items-start justify-between gap-3 text-sm text-ink2">
            <PowerConsentAsk power={power} inSettings />
          </div>
        )}
        {/* Taking back permission for data to leave this computer must stay possible whatever else
            about the setup has changed since, so it is here whenever the switch can't be used. */}
        {power?.consent != null && !ready && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-ink4">
              {say("You've allowed PM to use the cloud on battery for {agreed}.", {
                agreed: who(covered(power.consent)),
              })}
            </p>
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
          </div>
        )}

        <BatteryReleaseRow release={release} desktop={desktop} configured={configured} />
      </div>

      <SectionInfo title={say("What this changes, and what it doesn't")}>
        <p>
          {say(
            "When you unplug, PM shows a short count with Switch now and Stay here, and then sends new requests to your cloud model. It moves back soon after you plug in. With a charge level it waits a minute first, and also moves back once the battery has climbed 15% above it.",
          )}
        </p>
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
          {say("Desktops, and machines where PM can't read a battery, count as always plugged in.")}
        </p>
      </SectionInfo>
    </div>
  );
}

/** What can be done about it right now, while on battery: go, stay, go back, or let it move again. */
function NowButtons({
  power,
  onError,
}: {
  power: PowerView;
  onError: (message: string | null) => void;
}) {
  const send = (act: () => Promise<void>) => () => {
    onError(null);
    void act().catch((e: unknown) => onError(String(e)));
  };
  const button = (label: string, act: () => Promise<void>) => (
    <Button variant="secondary" size="sm" onClick={send(act)}>
      {label}
    </Button>
  );
  if (power.keep_local) return button(say("Let it move again"), () => keepLocalOnBattery(false));
  if (power.source !== "battery" || power.threshold === 0 || power.consent_needed) return null;
  const roles = covered(power.roles);
  if (roles.some((r) => power[r].route === "cloud"))
    return button(say("Move back now"), () => answerBatteryMove(false));
  const could = roles.some((r) => power[r].blocked === null && covered(power.consent).includes(r));
  if (!could) return null;
  return (
    <>
      {button(say("Switch now"), () => answerBatteryMove(true))}
      {power.moves_in !== null && button(say("Stay here"), () => answerBatteryMove(false))}
    </>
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
        ? (
            [
              "chat",
              "background",
              ...(power.assistant_own ? (["assistant"] as const) : []),
            ] as const
          ).flatMap((role) => {
            const blocked = power[role].blocked;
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
