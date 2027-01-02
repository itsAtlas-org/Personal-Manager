// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Connected apps" in Settings > Data & Security (Mods spec 1.16): let an AI app on this computer READ
// part of PM's data through a local connection, off by default and per computer. Rust decides whether
// the section exists at all (`mcpOffered`: a release build shows it only on a tested OS) and owns every
// fact on it (the switch, the apps, the token); this draws what it says.
//
// - The switch is this computer's own (a file Rust keeps, never the vault), so it says so beside it.
// - The warnings under it are visible text and never folded into the explanation (Settings'
//   info-vs-controls doctrine: a loss or exposure warning folded away is met as a consequence).
// - Connecting an app asks for a name and what it may read. Three ticks start on (tasks, projects and
//   milestones, calendar events without attendees); documents search starts OFF with its own plain line,
//   because it sends text from the person's documents. What an app may DO is a group of its own under
//   it, all off: ask the assistant, which answers from what is ticked above; leave suggestions, which
//   wait for a yes; and add and change tasks or milestones, which it then does right away, in the
//   assistant's log and with its undo. Nothing here offers to let an app delete anything.
// - The token is shown ONCE, inside the config text an app's client pastes. It is held in this
//   component's state only until the person says they have copied it, and is in no list, no state read
//   and no message. A failed copy never prints it anywhere else.
// - An app another computer made in the vault, or whose pairing here was lost, is listed as needing
//   re-pairing on this device; revoking it asks first, because it may also disconnect the app on the
//   other computer.

import { useCallback, useEffect, useState, type ReactNode } from "react";

import { mcpConnectApp, mcpRevoke, mcpSetOn, mcpState } from "../../lib/ipc";
import { useMcpOffered } from "../../lib/mcpOffered";
import {
  failureText,
  type McpClient,
  type McpConnected,
  type McpScope,
  type McpState,
} from "../../lib/modsTypes";
import { useKeepRead, useLastRead } from "../../lib/kept";
import { formatDate } from "../../lib/format";
import { modText } from "../mods/modText";
import {
  Button,
  Callout,
  ConfirmDialog,
  Explain,
  Field,
  Input,
  SectionLabel,
  SettingRow,
  Toggle,
} from "../ui";
import {
  COPY_FAILED,
  DEFAULT_SCOPES,
  DOCUMENTS_DETAIL,
  DO_CHOICES,
  NAME_MAX,
  NEEDS_PROJECTS,
  NEEDS_REPORT,
  NOTE_UNTRUSTED,
  REPORT_CHOICES,
  SCOPE_CHOICES,
  SCOPE_LABEL,
  WARN_CONFIG,
  WARN_PROVIDER,
} from "./connectedAppsWords";
import { MCP_SECTION_ID } from "./registry";
import { say, sayCommas } from "../../kit/lib/words";

export function ConnectedApps({
  offered = false,
}: {
  /** Whoever shows this has asked already, so nothing is awaited here. */
  offered?: boolean;
}) {
  const asked = useMcpOffered();
  if (!offered && !asked) return null;
  return <Section />;
}

function Section() {
  const last = useLastRead<McpState | null>("apps", null);
  const [on, setOn] = useState(last?.on ?? false);
  const [clients, setClients] = useState<McpClient[]>(last?.clients ?? []);
  const [listening, setListening] = useState(last?.listening ?? false);
  const [problem, setProblem] = useState<string | null>(last?.error ?? null);
  const [loaded, setLoaded] = useState(last !== null);
  useKeepRead("apps", loaded ? { on, clients, listening, error: problem } : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ReadonlySet<McpScope>>(new Set(DEFAULT_SCOPES));
  // The one place a token is ever held: until the person has copied it and says so.
  const [created, setCreated] = useState<McpConnected | null>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [confirming, setConfirming] = useState<McpClient | null>(null);

  const take = useCallback((s: Awaited<ReturnType<typeof mcpState>>) => {
    setOn(s.on);
    // Off hides the config block, so a token held for it would be lost unseen and come back when the
    // switch goes on again: shown once means gone the moment it is not on screen.
    if (!s.on) {
      setCreated(null);
      setCopy("idle");
    }
    setClients(s.clients);
    setListening(s.listening);
    setProblem(s.error);
    setLoaded(true);
  }, []);

  useEffect(() => {
    let alive = true;
    mcpState()
      .then((s) => {
        if (alive) take(s);
      })
      .catch((e) => {
        if (alive) setError(failureText(e, say("PM couldn't read the connected apps.")));
      });
    return () => {
      alive = false;
    };
  }, [take]);

  async function change(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      take(await mcpSetOn(next));
    } catch (e) {
      setError(failureText(e, say("PM couldn't change this.")));
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const made = await mcpConnectApp(name.trim(), [...scopes]);
      setCreated(made);
      setCopy("idle");
    } catch (e) {
      setError(failureText(e, say("PM couldn't connect the app.")));
      setBusy(false);
      return;
    }
    // The app exists and its token is on screen: a list that fails to refresh is not a failure to connect.
    try {
      take(await mcpState());
    } catch {
      /* the list is read again the next time Settings opens */
    } finally {
      setBusy(false);
    }
  }

  async function copySnippet() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.snippet);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  /** The token is gone from the page here, and the form starts again. */
  function dismiss() {
    setCreated(null);
    setCopy("idle");
    setName("");
    setScopes(new Set(DEFAULT_SCOPES));
  }

  async function revoke(c: McpClient) {
    setBusy(true);
    setError(null);
    try {
      take(await mcpRevoke(c.id));
    } catch (e) {
      setError(failureText(e, say("PM couldn't revoke the app.")));
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  function toggleScope(id: McpScope, ticked: boolean) {
    setScopes((prev) => {
      const next = new Set(prev);
      if (ticked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const trimmed = name.trim();
  // An app that is only there for PM's report needs none of the person's data. What an app does is on top of
  // some of that data, never instead of it.
  const any = (of: typeof SCOPE_CHOICES) => of.some((s) => scopes.has(s.id));
  const readsNothing = !any(SCOPE_CHOICES) && (any(DO_CHOICES) || !any(REPORT_CHOICES));
  const needsProjects = scopes.has("milestones.write") && !scopes.has("projects.read");
  const needsReport = scopes.has("record.words") && !scopes.has("record.read");
  const canCreate =
    trimmed.length > 0 &&
    trimmed.length <= NAME_MAX &&
    !readsNothing &&
    !needsProjects &&
    !needsReport &&
    !busy;
  const ticks = (legend: string, choices: typeof SCOPE_CHOICES, below?: ReactNode) => (
    <fieldset className="space-y-1.5" disabled={busy}>
      <legend className="text-sm text-ink2">{legend}</legend>
      {choices.map((s) => (
        <label key={s.id} className="flex cursor-pointer items-start gap-2 text-sm text-ink2">
          <input
            type="checkbox"
            checked={scopes.has(s.id)}
            onChange={(e) => toggleScope(s.id, e.target.checked)}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            {s.label}
            <span className="block text-xs text-ink3">{s.detail}</span>
          </span>
        </label>
      ))}
      {below}
    </fieldset>
  );

  return (
    <div id={MCP_SECTION_ID} data-settings-section data-help="settings-connected-apps">
      <SettingRow
        label={say("Let apps on this computer use PM")}
        spacing="none"
        explain={
          <Explain title={say("How does connecting an app work?")}>
            <p>
              {say(
                "PM listens on a private connection point that only your account on this computer can reach. An app's MCP client starts PM with a key from the configuration you paste, and PM answers only what you ticked for that app.",
              )}
            </p>
            <p>
              {say(
                "The key is shown once. PM keeps only a fingerprint of it, so if you lose it, revoke the app and connect it again. That is also how you give an app more or less.",
              )}
            </p>
            <p>
              {say(
                "An app only reads, unless you tick more. It can ask PM's assistant, which then sees only what that app may read, and leave a suggestion that waits for your yes. The assistant has to be on for both.",
              )}
            </p>
            <p>
              {say(
                "It can also add and change tasks or milestones itself. PM makes such a change right away, lists it in Settings, under Assistant, with the app's name, and can undo it there. An app can't delete anything or change your calendar, and it can make 200 changes a day at most.",
              )}
            </p>
            <p>
              {say(
                "The switch and the pairing belong to this computer. A restored backup or a shared vault never turns it on somewhere else.",
              )}
            </p>
          </Explain>
        }
        description={say(
          "Off until you turn it on, and on this computer only. An app changes something only if you tick that for it.",
        )}
      >
        {(a11y) => <Toggle {...a11y} checked={on} disabled={busy || !loaded} onChange={change} />}
      </SettingRow>

      <Callout live={false} size="md" className="mt-3 space-y-1">
        <p>{WARN_PROVIDER}</p>
        <p>{WARN_CONFIG}</p>
      </Callout>
      <p className="mt-2 text-xs text-ink3">{NOTE_UNTRUSTED}</p>

      {error && (
        <Callout size="md" className="mt-3">
          {error}
        </Callout>
      )}
      {on && !listening && (
        <Callout size="md" className="mt-3">
          {problem ?? say("PM isn't accepting connections right now. Try switching it off and on.")}
        </Callout>
      )}

      {/* What is connected stands before connecting one more. */}
      {clients.length > 0 && (
        <ul aria-label={say("Connected apps")} className="mt-4 divide-y divide-rule">
          {clients.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0 flex-1 basis-60">
                <p className="break-words text-sm text-ink2">{modText(c.name)}</p>
                <p className="break-words text-xs text-ink3">
                  {c.scopes.length > 0
                    ? sayCommas(c.scopes.map((s) => SCOPE_LABEL[s] ?? s))
                    : say("Nothing it may read")}
                </p>
                {c.scopes.includes("documents.text") && (
                  <p className="break-words text-xs text-ink3">{DOCUMENTS_DETAIL}</p>
                )}
                <p className="text-xs text-ink3">
                  {c.lastUsedAt
                    ? say("Added {createdAt} · Last used {lastUsedAt}", {
                        createdAt: formatDate(c.createdAt),
                        lastUsedAt: formatDate(c.lastUsedAt),
                      })
                    : say("Added {createdAt} · Not used yet", {
                        createdAt: formatDate(c.createdAt),
                      })}
                </p>
                {!c.paired && (
                  <p className="text-xs text-st-due">
                    {say(
                      "Needs re-pairing on this device. It was connected on another computer, or its pairing here was lost. Revoke it and connect it again to use it here.",
                    )}
                  </p>
                )}
              </div>
              <Button
                variant="secondary"
                disabled={busy}
                aria-label={say("Revoke {name}", { name: modText(c.name) })}
                onClick={() => (c.paired ? void revoke(c) : setConfirming(c))}
              >
                {say("Revoke")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {loaded && clients.length === 0 && (
        <p className="mt-4 text-xs text-ink3">{say("No apps are connected.")}</p>
      )}

      {on && created && (
        <div className="mt-4 space-y-2 rounded-[var(--radius)] border border-border px-4 py-3">
          <p className="text-sm text-ink2">
            {say(
              "Paste this into the app's MCP settings. It holds the app's key, and PM can't show it again.",
            )}
          </p>
          <pre
            aria-label="Configuration to paste into the app"
            className="max-h-56 select-all overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 font-mono text-xs text-ink2"
          >
            {created.snippet}
          </pre>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => void copySnippet()}>
              {say("Copy")}
            </Button>
            <Button variant="primary" onClick={dismiss}>
              {say("Done, I've saved it")}
            </Button>
            {copy === "copied" && (
              <span role="status" className="text-xs text-ink3">
                {say("Copied.")}
              </span>
            )}
            {copy === "failed" && (
              <span role="alert" className="text-xs text-st-due">
                {COPY_FAILED}
              </span>
            )}
          </div>
        </div>
      )}

      {on && !created && (
        <form
          className="mt-4 space-y-3"
          aria-label={say("Connect an app")}
          onSubmit={(e) => {
            e.preventDefault();
            if (canCreate) void create();
          }}
        >
          <SectionLabel as="h3">{say("Connect an app")}</SectionLabel>
          <Field label={say("App name")} description={say("So you can tell it apart later.")}>
            {(a11y) => (
              <Input
                {...a11y}
                value={name}
                maxLength={NAME_MAX}
                placeholder={say("For example: My assistant")}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            )}
          </Field>
          {ticks(
            say("What it may read"),
            SCOPE_CHOICES,
            readsNothing && (
              <p className="text-xs text-ink3">
                {say("Choose at least one thing the app may read.")}
              </p>
            ),
          )}
          {ticks(
            say("What it may do"),
            DO_CHOICES,
            needsProjects && <p className="text-xs text-ink3">{NEEDS_PROJECTS}</p>,
          )}
          {ticks(
            say("To help fix PM"),
            REPORT_CHOICES,
            needsReport && <p className="text-xs text-ink3">{NEEDS_REPORT}</p>,
          )}
          <Button type="submit" variant="primary" disabled={!canCreate}>
            {busy ? say("Connecting…") : say("Connect")}
          </Button>
        </form>
      )}

      <ConfirmDialog
        open={confirming !== null}
        title={say("Revoke this app?")}
        confirmLabel={say("Revoke")}
        danger
        busy={busy}
        initialFocus="cancel"
        onConfirm={() => confirming && void revoke(confirming)}
        onClose={() => setConfirming(null)}
      >
        <p className="text-sm text-ink2">
          {say(
            "This app isn't connected on this computer. Revoking it removes it from the vault, which may also disconnect it on another computer that shares this vault.",
          )}
        </p>
      </ConfirmDialog>
    </div>
  );
}
