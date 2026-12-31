// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";

import { shortModel } from "../../lib/format";
import { andList } from "../../lib/directProviders";
import { clearLocalLlmEndpoint, routeAssistantOwn } from "../../lib/ipc";
import { cloudCompanies } from "../../lib/roleRoute";
import { placeThisComputer } from "../../lib/routeSteps";
import { refreshLocalAiSwitch, setLocalAiEnabled } from "../../lib/localAiSwitch";
import type { LocalAiSwitch, RouteView } from "../../lib/types";
import { Button, Callout, ConfirmDialog, Explain, SettingRow } from "../ui";
import { say, sayWith } from "../../kit/lib/words";

// What AI & Models shows while Local AI is switched off (D7). The Local AI tab, and with it the
// switch and every routing control, is gone then, so the two things someone needs from it live
// here for as long as it is off, and only then ("one control, one home": on, they are the tab's):
//
// - `LocalAiPickPrompt`: Bobby's "tell them to pick a model". A role that was routed to a local
//   model has nothing to answer it, and is offered the cloud model, which is the only kind there is
//   to pick while off. It is the one control besides Assign roles that writes routing.
// - `LocalAiOffRow`: the way back on, and "Forget server and token", which switching off keeps
//   (so switching back on is one click) and which must still be reachable.

/** The words every surface uses for a role with nothing to answer it, Bobby's verbatim. Mirrors
 *  `local_ai_switch::LOCAL_AI_OFF_MESSAGE`, which the backend's own refusals carry; a test reads
 *  the Rust source to keep the two the same. */
export const LOCAL_AI_OFF_MESSAGE = say(
  "Local AI is off. Pick a model in AI & Models to keep using AI.",
);

const ROLES = [
  { role: "chat", label: say("Chat"), what: say("Nothing answers your chats.") },
  { role: "background", label: say("Background"), what: say("Nothing does PM's background work.") },
] as const;

export function LocalAiPickPrompt({
  sw,
  chatModel,
  backgroundModel,
  background,
  onError,
}: {
  sw: LocalAiSwitch;
  /** The first cloud model of each role, as the editors above list them, so the button names what
   *  will answer. `null` while the lists load or when a role's list is empty. */
  chatModel: string | null;
  backgroundModel: string | null;
  /** Background's list, which the assistant can go back to. Left out where the assistant isn't shown. */
  background?: RouteView | null;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const companies = background ? cloudCompanies(background) : [];
  const needs = ROLES.filter(({ role }) =>
    role === "chat" ? sw.chat_needs_model : sw.background_needs_model,
  );
  const assistantNeeds = !!sw.assistant_needs_model;
  if (sw.on || (needs.length === 0 && !assistantNeeds)) return null;

  async function pick(role: string, write: () => Promise<unknown>) {
    onError(null);
    setBusy(role);
    try {
      await write();
      await refreshLocalAiSwitch();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Callout tone="warning" body="ink" live data-help="settings-localai-pick">
      <p className="font-medium">{LOCAL_AI_OFF_MESSAGE}</p>
      <ul className="mt-2 space-y-2">
        {needs.map(({ role, label, what }) => {
          const model = role === "chat" ? chatModel : backgroundModel;
          return (
            <li key={role} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0">
                <span className="font-medium">{label}.</span> {what}
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy !== null}
                onClick={() => void pick(role, () => placeThisComputer(role, "cloud"))}
              >
                {busy === role
                  ? say("Saving…")
                  : model
                    ? say("Use {model}", { model: shortModel(model) })
                    : say("Use the cloud {label} model", { label: label.toLowerCase() })}
              </Button>
            </li>
          );
        })}
        {assistantNeeds && (
          <li className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0">
              {companies.length > 0
                ? sayWith(
                    "<span>Assistant.</span> Nothing answers for the assistant. Background's models are at {companies}.",
                    {
                      span: (c) => <span className="font-medium">{c}</span>,
                      companies: andList(companies),
                    },
                  )
                : sayWith("<span>Assistant.</span> Nothing answers for the assistant.", {
                    span: (c) => <span className="font-medium">{c}</span>,
                  })}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => void pick("assistant", () => routeAssistantOwn(false))}
            >
              {busy === "assistant" ? say("Saving…") : say("Use the same as Background")}
            </Button>
          </li>
        )}
      </ul>
      <p className="mt-2 text-xs text-ink3">
        {say(
          "The cloud models are the ones listed below. To use your own model instead, turn Local AI back on.",
        )}
      </p>
    </Callout>
  );
}

export function LocalAiOffRow({
  sw,
  onTurnedOn,
  onError,
}: {
  sw: LocalAiSwitch;
  /** Switched on: the Local AI tab is back, and this takes the reader to it. */
  onTurnedOn?: () => void;
  onError: (message: string | null) => void;
}) {
  const [turningOn, setTurningOn] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);

  async function turnOn() {
    onError(null);
    setTurningOn(true);
    try {
      await setLocalAiEnabled(true);
      onTurnedOn?.();
    } catch (e) {
      onError(String(e));
    } finally {
      setTurningOn(false);
    }
  }

  async function forget() {
    onError(null);
    setForgetting(true);
    try {
      await clearLocalLlmEndpoint();
      await refreshLocalAiSwitch();
      setConfirmForget(false);
    } catch (e) {
      onError(String(e));
      setConfirmForget(false);
    } finally {
      setForgetting(false);
    }
  }

  return (
    <>
      <SettingRow
        label={say("Local AI: Off")}
        description={
          sw.server_saved
            ? say("Run AI on your own computer. PM kept your server's address and token.")
            : say("Run AI on your own computer.")
        }
        explain={
          <Explain title={say("What is Local AI?")}>
            <p>
              {say(
                "It lets PM use models on your own computer, through Ollama, LM Studio or llama-server.",
              )}
            </p>
            <p>
              {sw.server_saved
                ? say(
                    "Turning it on reconnects at once, because PM kept your server's address and token. You'll choose your models again.",
                  )
                : say(
                    "Turning it on brings back the Local AI page, where you connect your server.",
                  )}
            </p>
          </Explain>
        }
        helpId="settings-localai-switch-row"
      >
        {/* Named by its own words, not the row's label: "Local AI: Off, button" would announce the
            state and not the action. The row's description still describes it. */}
        {(a11y) => (
          <Button
            aria-describedby={a11y["aria-describedby"]}
            size="sm"
            variant="secondary"
            className="shrink-0 whitespace-nowrap"
            disabled={turningOn}
            onClick={() => void turnOn()}
          >
            {turningOn ? say("Turning on…") : say("Turn on")}
          </Button>
        )}
      </SettingRow>
      {sw.server_saved && (
        <div className="mt-2">
          <Button size="sm" variant="tertiary" onClick={() => setConfirmForget(true)}>
            {say("Forget server and token")}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirmForget}
        title={say("Forget your model server?")}
        confirmLabel={say("Forget")}
        danger
        busy={forgetting}
        onConfirm={() => void forget()}
        onClose={() => setConfirmForget(false)}
      >
        <p>
          {say(
            "PM forgets your server's address and its access token. Your models stay on your server. To use Local AI again, you'll connect your server afresh.",
          )}
        </p>
      </ConfirmDialog>
    </>
  );
}
