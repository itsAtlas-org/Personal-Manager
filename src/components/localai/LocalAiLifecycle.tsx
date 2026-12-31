// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";

import { formatGib } from "../../lib/format";
import type { PowerView } from "../../lib/types";
import { Button, Callout, Collapsible, SectionInfo, SectionLabel, Select, SettingRow } from "../ui";
import { TrayIconRow } from "../settings/TrayIconRow";
import { minutes, QUIET_MINUTES } from "./quietPeriods";
import { SectionLink } from "./SectionLink";
import { sectionHelp, sectionLabel } from "./sections";
import { useReleaseSettings, type ReleaseSettings } from "./useReleaseSettings";
import { say, sayCommas, sayCount, sayWith } from "../../kit/lib/words";

/** How the three policies are worded, and — the part users actually need — when each one suits. */
const POLICIES: ReadonlyArray<{ value: string; label: string; when: string }> = [
  {
    value: "server",
    label: say("Leave it to my server"),
    when: say(
      "PM changes nothing. Your server decides how long to keep a model in memory, exactly as it does now. The right choice if you have already configured that yourself, or if the machine is a desktop that is not short of memory.",
    ),
  },
  {
    value: "on-exit",
    label: say("When I quit PM"),
    when: say(
      "The model stays loaded the whole time PM is open — no reloading between messages — and the memory comes back when you quit. With the tray icon on, closing the window does not quit PM, so the model stays: the session ends when the app does, not when the window does. This needs a normal quit; if the machine shuts PM down for you, as it does when you log out, there is no chance to hand anything back.",
    ),
  },
  {
    value: "idle",
    label: say("After a quiet period"),
    when: say(
      "The model is released once nothing has used it for a while, and again when you quit. Best on a laptop, or any machine where something else wants the graphics card. The cost is a few seconds the next time you use it, while the model loads again.",
    ),
  },
];

/**
 * "Model memory" — giving the graphics card back (#786 item 8).
 *
 * The one mechanism PM uses is an explicit unload. It never sets a keep-alive on its own requests,
 * because measurement showed a single request carrying one reprograms that server for the rest of its
 * life — every later request inherits it, including requests from other programs — which would
 * silently overwrite a setting the user chose. PM runs its own timer instead and leaves the server's
 * configuration alone.
 *
 * The on-battery release lives in On battery now, with every other battery decision; this section
 * only says it exists, so "Leave it to my server — PM changes nothing" is never contradicted by a
 * rule set somewhere else.
 */
export function LocalAiLifecycle({
  configured,
  power,
  release: shared,
  hasDiscreteGpu = true,
  error,
  open,
  onOpenChange,
}: {
  configured: boolean;
  /** The On battery readout from the status, or null while it isn't known — which counts as "not
   *  known to be a desktop". */
  power: PowerView | null;
  /** The tab's release settings (`useReleaseSettings`), so this section and any other that shows
   *  them agree. Without one — a standalone render — the section reads its own. */
  release?: ReleaseSettings;
  /** The machine has a separate graphics card. Without one, what the server holds is in memory the
   *  processor shares, and "the graphics card is free" would name hardware that isn't there. */
  hasDiscreteGpu?: boolean;
  /** Something in this section went wrong, said here rather than at the top of the tab. */
  error?: string | null;
  /** The controls' fold, held by the tab so a pointer can open it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  // Always called, because a hook can't be conditional; inert whenever the tab handed one down.
  const own = useReleaseSettings({ status: null, enabled: !shared });
  const {
    policy,
    idleMinutes,
    batteryIdle,
    saveError,
    residency,
    releasing,
    freed,
    change,
    release,
  } = shared ?? own;

  // A machine PM found no battery on. Only a positive reading counts: no power readout yet is not
  // evidence of a desktop.
  const desktop = power != null && !power.has_battery && power.source === "ac";
  // A server with no unload route can't act on any of these, so they are switched off rather than
  // left offering a choice that silently does nothing.
  const noUnloadRoute = !!residency?.no_unload_route;

  const chosen = policy == null ? null : (POLICIES.find((p) => p.value === policy) ?? POLICIES[0]);
  const resident = residency?.resident ?? null;
  const releasable = (resident ?? []).filter((m) => m.pm_loaded);
  const held = {
    b: (c: ReactNode) => <span className="text-ink2">{c}</span>,
    models: sayCommas((resident ?? []).map((m) => m.model)),
  };

  return (
    <div
      id="sec-localai-lifecycle"
      data-settings-section
      data-help={sectionHelp("sec-localai-lifecycle")}
      className="mt-5 border-t border-border pt-4"
    >
      <SectionLabel>{sectionLabel("sec-localai-lifecycle")}</SectionLabel>
      {error && <Callout className="mt-2">{error}</Callout>}
      {!configured ? (
        <p className="mt-2 text-xs text-ink4">
          {sayWith(
            "Once your model server is connected (under <sectionlink/>), PM can tell you what it's holding and hand the memory back when you're not using it.",
            { sectionlink: <SectionLink to="sec-localai-endpoint" /> },
          )}
        </p>
      ) : (
        <>
          {/* Unfolded: this is a status readout, and the doctrine folds prose but never those. */}
          <p className="mt-2 text-xs text-ink4">
            {resident === null ? (
              say(
                "PM couldn't ask your server what it has loaded — either it isn't answering, or it doesn't report that.",
              )
            ) : resident.length === 0 ? (
              hasDiscreteGpu ? (
                say("Nothing is loaded right now, so the graphics card is free.")
              ) : (
                say("Nothing is loaded right now, so its memory is free.")
              )
            ) : (
              <>
                {!hasDiscreteGpu
                  ? sayWith("Your server is holding <b>{models}</b> in memory.", held)
                  : residency?.vram_gb == null
                    ? sayWith("Your server is holding <b>{models}</b>.", held)
                    : sayWith(
                        "Your server is holding <b>{models}</b> — at least <b>{size}</b> of your {card} card, and in practice somewhat more, since a server doesn’t count its own working memory.",
                        {
                          ...held,
                          size: formatGib(resident.reduce((n, m) => n + m.size_vram_gb, 0)),
                          card: formatGib(residency.vram_gb),
                        },
                      )}{" "}
                {releasable.length === 0
                  ? say("PM didn't load it, so PM won't unload it — that one is yours to manage.")
                  : say("PM loaded it, so PM can hand it back.")}
              </>
            )}
          </p>

          {residency?.no_unload_route && (
            // Unfolded: a gating fact. Offering a picker that silently does nothing would be worse
            // than the absence of the feature. The limit is PM's, not the server's: PM unloads only
            // through Ollama's own API (`/api/ps` and a zero `keep_alive`), and this server answered
            // that it hasn't got it. LM Studio can eject a model (in the app, `lms unload`, or its
            // own REST API since 0.4.0), and a llama-server started with a model holds it until it
            // stops — so the copy says how to get the memory back on each, rather than that it can't
            // be done.
            <p className="mt-1 text-xs text-st-due">
              {sayWith(
                "PM can only unload a model through Ollama, so the options below can't do anything with this server and are switched off. To get the memory back yourself: in LM Studio, eject the model (or run <span>lms unload</span>); llama-server holds the model it was started with until you stop it.",
                { span: (c) => <span className="font-mono">{c}</span> },
              )}
            </p>
          )}

          {residency != null && residency.dgpu_displays.length > 0 && (
            // Surfaced, never acted on. Someone plugging in a monitor is quite likely sitting down
            // to work — releasing their model at that exact moment would be a scheduler acting on a
            // signal nobody agreed to.
            <p className="mt-1 text-xs text-ink4">
              {say(
                "An external display ({join}) is also using this card. PM won’t change anything because of that — it’s usually a few hundred megabytes, and plugging in a screen normally means you are about to do more, not less.",
                { join: sayCommas(residency.dgpu_displays) },
              )}
            </p>
          )}

          {saveError?.field === "policy" && (
            <p className="mt-2 text-xs text-st-due">
              {saveError.kind === "restored"
                ? say("Couldn't save that. This shows what PM has stored.")
                : say("Couldn't save that, and PM couldn't read back what is stored.")}
            </p>
          )}

          <Collapsible
            title={say("Change when memory is freed")}
            defaultOpen={false}
            open={open}
            onOpenChange={onOpenChange}
            className="mt-3"
          >
            <div className="mt-3 space-y-3">
              <SettingRow label={say("Give the memory back")} helpId="settings-localai-lifecycle">
                {(a11y) => (
                  <Select
                    {...a11y}
                    value={policy ?? ""}
                    disabled={policy == null || noUnloadRoute}
                    onChange={(e) => change(e.target.value, idleMinutes)}
                  >
                    {/* Not a value: a placeholder until PM has read what is stored. */}
                    {policy == null && <option value="">—</option>}
                    {POLICIES.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                )}
              </SettingRow>
              {/* Unfolded: what the chosen option will actually do is a gating fact, not prose. */}
              {chosen && <p className="text-xs text-ink4">{chosen.when}</p>}
              {/* So "Leave it to my server — PM changes nothing" is never contradicted by the On
                battery row doing something on battery. */}
              {batteryIdle != null && batteryIdle > 0 && !desktop && (
                <p className="text-xs text-ink4">
                  {say(
                    "Except on battery: there, PM also hands the memory back after {batteryIdle} without use, as set under {sectionLabel}.",
                    {
                      batteryIdle: minutes(batteryIdle),
                      sectionLabel: sectionLabel("sec-localai-power"),
                    },
                  )}
                </p>
              )}

              {policy === "idle" && (
                <SettingRow label={say("Quiet period")} helpId="settings-localai-lifecycle">
                  {(a11y) => (
                    <Select
                      {...a11y}
                      value={String(idleMinutes)}
                      disabled={noUnloadRoute}
                      onChange={(e) => change(policy, Number(e.target.value))}
                    >
                      {QUIET_MINUTES.map((m) => (
                        <option key={m} value={m}>
                          {minutes(m)}
                        </option>
                      ))}
                    </Select>
                  )}
                </SettingRow>
              )}

              <TrayIconRow helpId="settings-tray-icon" />
              {/* The tray decides what "quit" means, so it belongs beside the policy that turns on it
                rather than one tab away. */}
              <p className="text-xs text-ink4">
                {say(
                  "With this on, closing the window leaves PM running in the background — so a model stays loaded until you actually quit.",
                )}
              </p>
            </div>
          </Collapsible>

          <div className="mt-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void release()}
                disabled={releasing || releasable.length === 0}
              >
                {releasing ? say("Releasing…") : say("Release now")}
              </Button>
              {freed != null && (
                <span className="text-xs text-ink4">
                  {freed === 0
                    ? say("Nothing to release.")
                    : sayCount(freed, "Released one model.", "Released {n} models.")}
                </span>
              )}
            </div>
          </div>
        </>
      )}

      <SectionInfo title={say("What PM does, and what it leaves alone")}>
        <p>
          {sayWith(
            "PM only ever unloads a model <span>it</span> loaded. One you started yourself in a terminal stays exactly where you put it.",
            { span: (c) => <span className="text-ink2">{c}</span> },
          )}
        </p>
        <p>
          {say(
            "It also never changes how long your server keeps models by itself. Asking for that once would reprogram the server for the rest of its life — every later request from every program would inherit it — so PM runs its own timer and sends a plain unload instead.",
          )}
        </p>
        <p>
          {say(
            "Releasing is never treated as a sign your server is healthy or broken. It is housekeeping, and it stays out of the reliability picture in both directions.",
          )}
        </p>
      </SectionInfo>
    </div>
  );
}
