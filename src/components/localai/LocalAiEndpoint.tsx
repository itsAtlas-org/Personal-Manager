// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState } from "react";

import { localRowName } from "../../lib/directProviders";
import {
  checkLocalLlmEndpoint,
  clearLocalLlmEndpoint,
  clearLocalLlmToken,
  setLocalLlmEndpoint,
  setLocalLlmToken,
} from "../../lib/ipc";
import { inOllamaCloud, useServedList } from "../../lib/ollamaCloud";
import type {
  DetectedEndpoint,
  EndpointCheck,
  LocalLlmConfig,
  LocalLlmStatus,
} from "../../lib/types";
import { runnerGuides, tuningFor } from "../../lib/workbenchGuide";
import { withCode } from "../withCode";
import { TokenChip } from "./fitDisplay";
import { TUNING_ID, TUNING_TITLE } from "./locate";
import { runnerOf } from "./readiness";
import { RunnerGuideCard } from "./RunnerGuideCard";
import { SectionLink } from "./SectionLink";
import { sectionHelp, sectionLabel } from "./sections";
import {
  Button,
  Callout,
  Collapsible,
  Explain,
  ConfirmDialog,
  Input,
  SectionInfo,
  SectionLabel,
  useFieldA11y,
} from "../ui";
import { tintedBadge } from "../../kit/ui/tone";
import { say, sayCount, sayWith } from "../../kit/lib/words";

/**
 * "Model server" — the address, the token, and what PM will and won't send there.
 *
 * It owns its own form state (the typed URL, the typed token, the last check, the in-flight flags)
 * because none of it means anything outside this section: a half-typed address is not a fact about
 * the tab. What it reports upward is only what other sections read — that the stored config
 * changed, and that something went wrong — plus `onEndpointChanged`, which exists because a test
 * result in the roles section proves a MODEL on a SERVER and the server has just moved.
 *
 * What the port probe found is the tab's (`useServerDetect`), so this list and the start card's step
 * 1 are one answer. While step 1 is showing the install guide, this section points there rather than
 * keeping a second copy; whenever it isn't — a server was found, or one is connected — the
 * comparison here is the guide, so there is always one on the page.
 */
export function LocalAiEndpoint({
  config,
  status,
  configured,
  onReload,
  onError,
  onEndpointChanged,
  error,
  tuningOpen,
  onTuningOpenChange,
  detected,
  onDetect,
  guideInStart,
  pickContext,
}: {
  config: LocalLlmConfig | null;
  status: LocalLlmStatus | null;
  configured: boolean;
  /** Re-read the stored config (and the served-model list) into the tab. */
  onReload: () => Promise<void>;
  /** Show an error in the tab, or clear it with `null`. */
  onError: (message: string | null) => void;
  /** The stored endpoint or its token changed, so anything proved against the old one is stale. */
  onEndpointChanged: () => void;
  /** Something in this section went wrong, said here rather than at the top of the tab. */
  error?: string | null;
  /** The "Settings PM's numbers assume" fold, held by the tab so a pointer elsewhere can open it.
   *  Omitted, the fold keeps its own state. */
  tuningOpen?: boolean;
  onTuningOpenChange?: (open: boolean) => void;
  /** What the tab's port probe found while nothing is connected, or null before it has answered. */
  detected: DetectedEndpoint[] | null;
  /** Look again now, resolving to what was found. */
  onDetect: () => Promise<DetectedEndpoint[]>;
  /** The start card's step 1 is showing the install guide right now. */
  guideInStart: boolean;
  /** The context PM sized its pick for, so the steps here set that number — or null with no pick. */
  pickContext: number | null;
}) {
  const [urlInput, setUrlInput] = useState("");
  // Whether this section's own Auto-detect has been pressed: the probe also runs by itself, and
  // "nothing answered" is the answer to a question — said once someone has asked it here, rather
  // than as a second copy of what the start card's first step already says.
  const [asked, setAsked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<EndpointCheck | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmForgetToken, setConfirmForgetToken] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  // The endpoint form's two label/control pairs. Both labels sat above their Input naming nothing,
  // so the fields announced as the placeholder ("http://localhost:11434", "bearer token").
  const urlField = useFieldA11y();
  const tokenField = useFieldA11y();

  // Seed the field from the stored address, and only while the user has not typed one. A blind
  // assignment would overwrite what someone is halfway through typing every time the config
  // reloads, which it does after every save and every completed download.
  const storedUrl = config?.base_url ?? null;
  // Whether a chosen or listed model runs in Ollama's cloud, for the privacy fold.
  const served = useServedList();
  const anyCloud = [config?.chat_model, config?.background_model, ...served.map((m) => m.id)].some(
    (m) => inOllamaCloud(m),
  );
  useEffect(() => {
    setUrlInput((u) => u || storedUrl || "");
  }, [storedUrl]);

  // The two settings PM sized its numbers for, worded for the server this is — or nothing, for a
  // server PM can't name by its port.
  const runner = runnerOf(storedUrl);
  const tuning = tuningFor(runner, undefined, pickContext);
  // The comparison is the guide whenever step 1 isn't: once a server is found, step 1 is a Connect
  // button, and someone with only LM Studio running who wants Ollama had no install steps anywhere.
  const compare = configured || (detected?.length ?? 0) > 0;

  async function autodetect() {
    onError(null);
    setAsked(true);
    const found = await onDetect();
    if (found.length === 1) setUrlInput(found[0].url);
  }

  async function runCheck() {
    if (!urlInput.trim()) return;
    setChecking(true);
    setCheck(null);
    onError(null);
    try {
      setCheck(await checkLocalLlmEndpoint(urlInput.trim(), tokenInput.trim() || undefined));
    } catch (e) {
      onError(String(e));
    } finally {
      setChecking(false);
    }
  }

  async function saveEndpoint() {
    if (!urlInput.trim()) return;
    setSaving(true);
    onError(null);
    try {
      // URL FIRST, token second. `setLocalLlmEndpoint` refuses a public cleartext address, and
      // writing the token before that refusal left a bearer token in the OS keychain with no
      // endpoint to belong to — invisible, since `has_token` only renders once one is configured.
      const normalized = await setLocalLlmEndpoint(urlInput.trim());
      if (tokenInput.trim()) await setLocalLlmToken(tokenInput.trim());
      setUrlInput(normalized);
      setTokenInput("");
      setCheck(null);
      onEndpointChanged();
      await onReload();
    } catch (e) {
      onError(String(e));
    } finally {
      setSaving(false);
    }
  }

  /** Forget just the bearer token, keeping the endpoint and both role assignments. Disconnect is
   *  the only other way to clear it, and that also wipes the base URL and both models. */
  async function forgetToken() {
    onError(null);
    try {
      await clearLocalLlmToken();
      // The token is part of what a pass proved: without it the same server may now refuse.
      onEndpointChanged();
      // Nothing else refreshes `config`, so without this the "(with a saved token)" line stays on
      // screen after the token is gone.
      await onReload();
    } catch (e) {
      onError(String(e));
    }
  }

  async function disconnect() {
    onError(null);
    try {
      await clearLocalLlmEndpoint();
      setCheck(null);
      setAsked(false);
      onEndpointChanged();
      await onReload();
    } catch (e) {
      onError(String(e));
    }
  }

  return (
    <div
      id="sec-localai-endpoint"
      data-settings-section
      data-help={sectionHelp("sec-localai-endpoint")}
      className="mt-5 border-t border-border pt-4"
    >
      <SectionLabel
        action={configured && <StatusChip status={status} />}
        explain={
          <Explain title={say("What is a model server?")}>
            <p>
              {say(
                "A program on your computer, or one you point PM at, that runs the models. PM works with Ollama (port 11434), LM Studio (1234), llama-server (8080) and any other server that speaks the OpenAI API, at whatever address you give it.",
              )}
            </p>
            <p>
              {say("PM connects to a server you run. It never bundles, installs, or starts one.")}
            </p>
          </Explain>
        }
      >
        {sectionLabel("sec-localai-endpoint")}
      </SectionLabel>
      {/* Before there is a server, what you need to have installed is a gating fact. */}
      {!configured && (
        <p className="mt-1.5 text-xs text-ink3">
          {sayWith(
            "Works with <b>Ollama</b>, <b>LM Studio</b>, <b>llama-server</b> or another OpenAI-compatible server that you run. PM never installs or starts one.",
            { b: (c) => <span className="text-ink2">{c}</span> },
          )}
        </p>
      )}
      {error && <Callout className="mt-2">{error}</Callout>}

      {configured ? (
        <div className="mt-2">
          <p className="text-xs text-ink4">
            {config?.has_token
              ? sayWith("Connected to <span>{baseUrl}</span> (with a saved token).", {
                  span: (c) => <span className="break-all text-ink2">{c}</span>,
                  baseUrl: config?.base_url,
                })
              : sayWith("Connected to <span>{baseUrl}</span>.", {
                  span: (c) => <span className="break-all text-ink2">{c}</span>,
                  baseUrl: config?.base_url,
                })}
          </p>
          {/* Unfolded: the chip beside the section label says "Unreachable" or "Cooling down" and
              then stops, which is a dead end — the two states have different causes and different
              things to do about them, and neither was said anywhere. */}
          {status != null && !status.reachable && !status.in_cooldown && (
            <p className="mt-1 text-xs text-ink4">
              {say(
                "PM can't reach it at the moment. The usual cause is that the server isn't running — the comparison below says, for each runner, whether it starts with your machine or you start it each session. PM keeps checking, so this clears on its own once it's back.",
              )}
            </p>
          )}
          {status?.in_cooldown && (
            <p className="mt-1 text-xs text-ink4">
              {say(
                "PM is resting the connection after several failures in a row, so it isn't hammering a server that's struggling. It retries by itself — nothing to do unless it keeps coming back, in which case the server is the place to look.",
              )}
            </p>
          )}
          {status?.reachable &&
            !status.in_cooldown &&
            status.background_cooldown_remaining_s > 0 && (
              <p className="mt-1 text-xs text-ink4">
                {say(
                  "PM is resting this model for background work only, after several jobs in a row took too long to answer. Chat isn't affected. Until the rest ends, a background job goes to the next model in your Background list if there is one, and otherwise waits. If this keeps happening, a smaller model may answer in time.",
                )}
              </p>
            )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {/* Asks first: it forgets more than the address — the token and both jobs' models go
                with it, and what each job does afterwards depends on its routing. */}
            <Button variant="tertiary" onClick={() => setConfirmDisconnect(true)}>
              {say("Disconnect…")}
            </Button>
            {config?.has_token && (
              <Button variant="tertiary" onClick={() => setConfirmForgetToken(true)}>
                {say("Forget token")}
              </Button>
            )}
          </div>
          <ConfirmDialog
            open={confirmForgetToken}
            title={say("Forget the saved token?")}
            danger
            confirmLabel={say("Forget it")}
            onConfirm={() => {
              setConfirmForgetToken(false);
              void forgetToken();
            }}
            onClose={() => setConfirmForgetToken(false)}
          >
            {say(
              "PM deletes the bearer token for this endpoint from your keychain. The address and your role assignments stay as they are. If the server requires a token, PM won't be able to reach it until you connect again with a new one.",
            )}
          </ConfirmDialog>
          <ConfirmDialog
            open={confirmDisconnect}
            title={say("Disconnect from your model server?")}
            danger
            confirmLabel={say("Disconnect")}
            onConfirm={() => {
              setConfirmDisconnect(false);
              void disconnect();
            }}
            onClose={() => setConfirmDisconnect(false)}
          >
            {say(
              "PM forgets this server's address, its saved token, and the models you gave chat and background work. Your server and the models in it aren't touched. Afterwards, a list that is only {localRowName} has nothing to answer with until you connect again, and one with a cloud model behind {localRowName} uses that model. To change the address or token, disconnect and connect again.",
              {
                localRowName: localRowName(!!config?.server_elsewhere, [
                  config?.chat_model,
                  config?.background_model,
                ]),
              },
            )}
          </ConfirmDialog>
        </div>
      ) : (
        <div className="mt-2 space-y-3">
          {detected && detected.length > 0 && (
            <div className="text-xs">
              <p className="text-ink4">{say("Found on this computer:")}</p>
              <ul className="mt-1 space-y-1">
                {detected.map((d) => (
                  <li key={d.url}>
                    <button
                      type="button"
                      onClick={() => setUrlInput(d.url)}
                      className="text-accent-text underline hover:brightness-110"
                    >
                      {d.label} — {d.url}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {/* Only while it's true: once a server is found, step 1 is a Connect button and the guide
              is the comparison below this form. */}
          {guideInStart && (
            <p className="text-xs text-ink4">
              {sayWith(
                "Don't have one yet? Step 1 under <sectionlink/> has the install steps for this computer.",
                { sectionlink: <SectionLink to="sec-localai-start" /> },
              )}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => void autodetect()}>
              {say("Auto-detect a local server")}
            </Button>
            <span className="text-xs text-ink4">
              {say("Looks for Ollama, LM Studio, and llama-server on this machine.")}
            </span>
          </div>
          {asked && detected && detected.length === 0 && (
            <p className="text-xs text-ink4">
              {sayWith(
                "Nothing answered on port 11434, 1234 or 8080. If you've already installed one, it's most likely not running — step 1 under <sectionlink/> says, for each server, whether it starts on its own. You can also type an address yourself, if your server is on a different port or another machine.",
                { sectionlink: <SectionLink to="sec-localai-start" /> },
              )}
            </p>
          )}
          <div>
            <label {...urlField.labelProps} className="block text-sm font-medium text-ink2">
              {say("Endpoint URL")}
            </label>
            <Input
              data-dictation="off"
              {...urlField.controlProps}
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                setCheck(null); // a prior check is stale once the URL changes
              }}
              placeholder={say("http://localhost:11434")}
              className="mt-1"
            />
          </div>
          <div>
            <label {...tokenField.labelProps} className="block text-sm font-medium text-ink2">
              {sayWith("Token <span>(optional — only for a remote endpoint)</span>", {
                span: (c) => <span className="text-ink4">{c}</span>,
              })}
            </label>
            <Input
              {...tokenField.controlProps}
              type="password"
              autoComplete="off"
              value={tokenInput}
              onChange={(e) => {
                setTokenInput(e.target.value);
                setCheck(null);
              }}
              placeholder={say("bearer token")}
              className="mt-1"
            />
          </div>
          {check && <EndpointCheckResult check={check} />}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => void runCheck()}
              disabled={checking || !urlInput.trim()}
            >
              {checking ? say("Checking…") : say("Check")}
            </Button>
            {/* Secondary: the tab's one primary is the step it is on, and connecting from this form
                is the by-hand route to the same write. */}
            <Button
              variant="secondary"
              onClick={() => void saveEndpoint()}
              disabled={saving || !urlInput.trim()}
            >
              {saving ? say("Connecting…") : say("Connect")}
            </Button>
          </div>
        </div>
      )}

      {/* The settings PM's numbers assume, for the server this is. PM sizes for a longer context than
          most servers start with, and on most graphics-card setups for a compressed cache — a model
          PM says fits only fits that way once the server is set the same way, and nothing said so
          before this. Folded (it is instructions), and held by the tab so a pointer can open it. */}
      {configured && runner && tuning && (
        <div id={TUNING_ID} className="mt-3">
          <Collapsible
            title={TUNING_TITLE}
            defaultOpen={false}
            open={tuningOpen}
            onOpenChange={onTuningOpenChange}
          >
            <div className="mt-1 text-xs text-ink4">
              <p>
                {say(
                  "PM sizes models for a longer context than most servers start with, and on most graphics-card setups for a compressed (q8_0) cache. These are the {runner} settings for both:",
                  { runner },
                )}
              </p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4">
                <li>{withCode(tuning.context)}</li>
                <li>{withCode(tuning.cache)}</li>
                {tuning.thinking && <li>{withCode(tuning.thinking)}</li>}
              </ul>
            </div>
          </Collapsible>
        </div>
      )}

      {/* Whenever the start card's first step isn't the guide: once connected ("was one of the
          others a better choice for me?" is a question you mostly ask AFTER trying one), and once a
          server is found but not yet connected. Before that, step 1 is the guide — one guide on the
          page, not two that could disagree. */}
      {compare && (
        <Collapsible title={say("Compare the three local servers")} defaultOpen={false}>
          <RunnerInstall connected={configured} pickContext={pickContext} />
        </Collapsible>
      )}

      <SectionInfo title={say("What leaves your device")}>
        <p>
          {anyCloud
            ? sayWith(
                "A server on <span>this machine</span> (localhost / 127.0.0.1) keeps everything on your device. Nothing leaves it, which is even stronger than the zero-retention promise PM makes to cloud providers. There are two exceptions. A model that runs in Ollama's cloud sends what it reads to Ollama. And what you type in a message you switch Web on for also goes to Brave, or, if you let PM decide when to search, words from what you typed in the chat.",
                { span: (c) => <span className="text-ink2">{c}</span> },
              )
            : sayWith(
                "A server on <span>this machine</span> (localhost / 127.0.0.1) keeps everything on your device. Nothing leaves it, which is even stronger than the zero-retention promise PM makes to cloud providers. The one exception is a message you switch Web on for: what you type in it also goes to Brave, or, if you let PM decide when to search, words from what you typed in the chat.",
                { span: (c) => <span className="text-ink2">{c}</span> },
              )}
        </p>
        <p>
          {sayWith(
            "A <span>remote</span> endpoint (another computer, your LAN, or a Tailscale address) means your chats are sent to that server, and PM can't vouch for what it does with them. PM refuses to send a token and your chats in the clear to a public address, and warns when a server is exposed on your network.",
            { span: (c) => <span className="text-ink2">{c}</span> },
          )}
        </p>
        <p>
          {say(
            "PM never downloads model weights itself. Your runner (Ollama / LM Studio) fetches them from wherever it's set up to: the Ollama registry or Hugging Face.",
          )}
        </p>
      </SectionInfo>
    </div>
  );
}

function StatusChip({ status }: { status: LocalLlmStatus | null }) {
  // The cooldown seconds arrive up to 30s stale (the poll cadence) and then sat FROZEN until the
  // next poll — a countdown that doesn't count. Anchor it to when this status landed and tick it
  // down locally; each poll re-anchors. At zero the chip says what is actually happening (the next
  // call retries) instead of holding a dead number.
  const receivedAt = useRef(Date.now());
  const lastStatus = useRef<LocalLlmStatus | null>(status);
  if (lastStatus.current !== status) {
    lastStatus.current = status;
    receivedAt.current = Date.now();
  }
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!status?.in_cooldown && !(status && status.background_cooldown_remaining_s > 0)) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [status]);
  const countdown = (seconds: number, words: string) => {
    const elapsed = Math.floor((Date.now() - receivedAt.current) / 1000);
    const remaining = Math.max(0, seconds - elapsed);
    return remaining > 0 ? `${words} (${remaining}s)` : say("Ready to retry");
  };
  let label = say("Checking…");
  let token = "--ink4";
  if (status) {
    if (status.in_cooldown) {
      label = countdown(status.cooldown_remaining_s ?? 0, say("Cooling down"));
      token = "--st-look";
    } else if (status.reachable && status.background_cooldown_remaining_s > 0) {
      label = countdown(status.background_cooldown_remaining_s, say("Resting for background work"));
      token = "--st-look";
    } else if (status.reachable) {
      label = say("Connected");
      token = "--st-quick";
    } else {
      label = say("Unreachable");
      token = "--st-due";
    }
  }
  return <TokenChip token={token}>{label}</TokenChip>;
}

export function EndpointCheckResult({ check }: { check: EndpointCheck }) {
  const bad = check.scheme_verdict === "refused_public_cleartext" || !check.reachable;
  // A server that answers but serves nothing is not a pass, and the fall-through token is the
  // green one — which reads as "you're set" at the exact moment there is still a download to do.
  // Unreachable before #790, so nothing here had to account for it.
  const empty = check.reachable && check.models.length === 0;
  const warn =
    empty ||
    check.posture !== "loopback" ||
    check.exposed_on_network ||
    check.scheme_verdict === "warn_unencrypted";
  const token = bad ? "--st-due" : warn ? "--st-look" : "--st-quick";
  return (
    <div
      className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
      style={{
        borderColor: `color-mix(in oklab, var(${token}) 45%, transparent)`,
        background: `color-mix(in oklab, var(${token}) 12%, transparent)`,
        color: "var(--ink2)",
      }}
    >
      <p className="font-medium" style={{ color: tintedBadge(token).color }}>
        {check.reachable
          ? sayCount(check.models.length, "Reachable · {n} model{x}", "Reachable · {n} models{x}", {
              x: check.posture !== "loopback" ? ` · ${check.posture}` : "",
            })
          : say("Not reachable{x}", {
              x: check.posture !== "loopback" ? ` · ${check.posture}` : "",
            })}
      </p>
      {empty && (
        <p className="mt-1">
          {say(
            "It's running, but there are no models in it yet — so there is nothing for PM to send work to. Connect it anyway: with Ollama, PM can then download one into it for you.",
          )}
        </p>
      )}
      {check.posture !== "loopback" && check.scheme_verdict !== "refused_public_cleartext" && (
        <p className="mt-1">
          {say(
            "This is a remote server — your chats will be sent to it. PM can't vouch for what it does with them.",
          )}
        </p>
      )}
      {check.message && <p className="mt-1">{check.message}</p>}
    </div>
  );
}

/** All three runners, with the choice explained before the instructions.
 *
 *  This used to be the Ollama guide plus one sentence conceding the other two exist, which left a
 *  user who had never installed any of them with no way to tell them apart — and PM auto-detects
 *  all three, so "which one?" is a question PM creates and ought to answer.
 *
 *  `connected`: each guide ends with the step for someone who has to disconnect first, since PM
 *  doesn't look for another server while one is connected. */
function RunnerInstall({
  connected,
  pickContext,
}: {
  connected: boolean;
  pickContext: number | null;
}) {
  const guides = runnerGuides(undefined, pickContext);
  return (
    <div className="mt-1 text-xs text-ink4">
      <p>
        {say(
          "PM works with any of these three. It doesn't bundle or install one — you pick and install it yourself, and it fetches the model weights, not PM. They differ in how much of an app comes with them and how you get models; all three end up serving the same models to PM.",
        )}
      </p>
      <div className="mt-3 space-y-3">
        {guides.map((g) => (
          <RunnerGuideCard key={g.name} guide={g} connected={connected} />
        ))}
      </div>
    </div>
  );
}
