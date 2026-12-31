// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The chat context-usage meter + its ~80% alert (board card 7D, #143). A subtle, Depth-tiered indicator of
// how full the context window of the model that ANSWERED the last reply is — measured from the backend (`chat_context_status`), which
// reads the exact prompt size OpenRouter reported last turn over the model's catalogued window. When usage
// crosses the alert line the meter offers the card's three actions: Compress (reclaim room by folding older
// turns into the rolling summary, with a HITL "what was condensed" check + Undo), Continue (dismiss with a
// soft warning, re-armed only after usage drops back under the line), and Upgrade (switch to a
// larger-context model — shown only when one meaningfully larger exists; the backend suppresses it on 1M+).
//
// Thresholds live in Rust (`context_budget`) — this component only renders what the status reports.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { chatContextStatus, compressChat, revertCompress } from "../lib/ipc";
import { providerName } from "../lib/directProviders";
import type { CompressResult, ContextStatus } from "../lib/types";
import { useDepth } from "../theme/depth";
import { Markdown } from "../lib/markdown";
import { Button, Dialog } from "./ui";
import { Popover } from "./ui";
import { say } from "../kit/lib/words";

interface Props {
  conversationId: number | null;
  /** Changes when a new turn lands (message count) so the meter re-reads the freshly-measured usage. */
  refreshKey: number;
  /** Switch the chat to a larger-context model. Delegated to the host (which owns settings). May
   *  return a promise that resolves once the switch has landed, so the meter can re-read then. */
  onUpgrade: (modelId: string) => void | Promise<void>;
}

/** Compact token counts: 980 → "980", 12_300 → "12k", 1_000_000 → "1M". */
function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`.replace(".0M", "M");
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${n}`;
}

/** A small circular gauge that fills clockwise with context usage — the Claude-Code context
 *  indicator, rendered from design tokens (accent fill on a border2 track; --st-due when alerting).
 *  The exact percent stays in the trigger's title tooltip, so the ring carries the at-a-glance signal. */
function FillRing({ pct, alerting }: { pct: number; alerting: boolean }) {
  const r = 6;
  const circumference = 2 * Math.PI * r;
  const filled = Math.max(0, Math.min(1, pct / 100));
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
      <circle cx="8" cy="8" r={r} fill="none" stroke="var(--border2)" strokeWidth="2.5" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke={alerting ? "var(--st-due)" : "var(--accent)"}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - filled)}
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
}

export function ContextMeter({ conversationId, refreshKey, onUpgrade }: Props) {
  const { minimal, showPower } = useDepth();
  const [status, setStatus] = useState<ContextStatus | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [preview, setPreview] = useState<CompressResult | null>(null);

  // Latest conversation id, so a status read that resolves after the conversation switched is
  // dropped rather than overwriting the current conversation's meter.
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const refresh = useCallback(() => {
    if (conversationId == null) {
      setStatus(null);
      return;
    }
    const forConv = conversationId;
    chatContextStatus(forConv)
      .then((s) => {
        if (conversationIdRef.current === forConv) setStatus(s);
      })
      .catch(() => {
        if (conversationIdRef.current === forConv) setStatus(null);
      });
  }, [conversationId]);

  // Re-read on conversation switch and after each new turn (and close the panel on switch).
  useEffect(() => {
    setPanelOpen(false);
    refresh();
  }, [conversationId, refresh]);
  useEffect(() => {
    refresh();
  }, [refreshKey, refresh]);

  if (conversationId == null || status == null) return null;

  const known = status.percent != null;
  const pct = Math.round((status.percent ?? 0) * 100);
  const alerting = status.alerting;
  // A window PM inferred, not one the server confirmed. Only local models can be unproven: a
  // catalogued cloud model's window is published fact and carries no source at all. Rendering the
  // two identically is what let an 8x overstatement look like a measurement (#792).
  const assumed = status.window_source != null && !status.window_proven;
  // A model reached with the person's own key is named with its provider ("gpt-6.2-sol on OpenAI"):
  // the same id can mean a different window on another route. Older backends send none, which reads
  // as OpenRouter.
  const provider = status.provider ?? "openrouter";
  const modelLabel =
    provider === "openrouter"
      ? status.model
      : say("{model} on {provider}", { model: status.model, provider: providerName(provider) });

  // Glance stays out of the way entirely until usage is in alert territory.
  if (minimal && !alerting) return null;

  async function handleCompress() {
    if (conversationId == null) return;
    setCompressing(true);
    try {
      const result = await compressChat(conversationId);
      if (result) {
        setPreview(result);
        setPanelOpen(false);
      }
    } catch {
      /* best-effort: leave the alert up so the user can retry or upgrade */
    } finally {
      setCompressing(false);
      refresh();
    }
  }

  async function handleUndo() {
    if (conversationId == null || preview == null) return;
    setReverting(true);
    try {
      await revertCompress(conversationId, preview.snapshot);
    } catch {
      /* best-effort */
    } finally {
      setReverting(false);
      setPreview(null);
      refresh();
    }
  }

  function handleContinue() {
    setPanelOpen(false);
  }

  return (
    <>
      <Popover
        side="top"
        align="left"
        open={panelOpen}
        onOpenChange={setPanelOpen}
        ariaLabel={say("Context usage")}
        panelClassName="w-[min(90vw,26rem)] max-h-[60vh] overflow-y-auto"
        trigger={({ toggle }) => (
          <button
            type="button"
            onClick={toggle}
            title={
              known
                ? assumed
                  ? say("{pct}% of {modelLabel}'s context used — assumed window, see details", {
                      pct,
                      modelLabel,
                    })
                  : say("{pct}% of {modelLabel}'s context used", { pct, modelLabel })
                : say("Context usage is unknown for {modelLabel}", { modelLabel })
            }
            data-help="context-meter"
            // The edge is `--ink4`, not `--border2`: that measures 1.42–1.84:1 against `--panel` at
            // the default Contrast, under the 3:1 a control's boundary needs (contrast.test).
            className="flex shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-ink4 px-2 py-1 text-xs text-ink3 hover:text-ink"
            style={
              alerting
                ? {
                    color: "var(--st-due)",
                    borderColor: "color-mix(in oklab, var(--st-due) 45%, var(--border2))",
                  }
                : undefined
            }
          >
            {alerting && (
              <span
                aria-hidden
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: "var(--st-due)" }}
              />
            )}
            {minimal ? (
              <span>{say("Context full")}</span>
            ) : (
              <>
                <span>{say("Context")}</span>
                {known ? (
                  <FillRing pct={pct} alerting={alerting} />
                ) : (
                  <span className="font-num">—</span>
                )}
                {showPower &&
                  known &&
                  status.used_tokens != null &&
                  status.context_window != null && (
                    // Not where the gutter beside the message box has no room for them: the panel has
                    // the figures. More tools there, less room.
                    <span className="font-num tools-beside:@max-[68rem]:hidden group-has-[[data-composer-tools]>:nth-child(2)]/composer:tools-beside:@max-[95rem]:hidden">
                      {formatTokens(status.used_tokens)}/{formatTokens(status.context_window)}
                    </span>
                  )}
              </>
            )}
          </button>
        )}
      >
        <div className="p-2">
          <p className="text-sm text-ink2">
            {alerting
              ? say("This conversation is filling {modelLabel}'s context ({x}).", {
                  modelLabel,
                  x: known ? `${pct}%` : "—",
                })
              : say("{modelLabel}'s context is {x} full.", {
                  modelLabel,
                  x: known ? `${pct}%` : "—",
                })}
          </p>
          {assumed && (
            // Unfolded on purpose: the settings doctrine folds prose but never a caveat that
            // changes how a number should be read, and this one says the number may be wrong.
            <p className="mt-1 text-xs text-ink3">
              {say(
                "This is an assumed window — your server hasn't told PM how much context it actually loaded, so the percentage could be well off. Ollama, for one, often loads far less than a model can handle and says nothing about it.",
              )}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {status.compress.available ? (
              <Button variant="primary" onClick={handleCompress} disabled={compressing}>
                {compressing ? say("Compressing…") : say("Compress")}
              </Button>
            ) : (
              status.compress.reason && (
                <span className="text-xs text-ink3">{status.compress.reason}</span>
              )
            )}
            {status.upgrade.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {status.upgrade.map((m) => (
                  <Button
                    key={m.id}
                    variant="secondary"
                    onClick={async () => {
                      setPanelOpen(false);
                      // Wait for the switch to actually land (onUpgrade resolves after the host
                      // writes + reloads settings), THEN re-read — a setTimeout would race it.
                      await onUpgrade(m.id);
                      refresh();
                    }}
                    title={say("{x} · {contextLength} context", {
                      x: m.name || m.id,
                      contextLength: formatTokens(m.context_length),
                    })}
                  >
                    {say("Switch to {x} ({contextLength})", {
                      x: m.name || m.id,
                      contextLength: formatTokens(m.context_length),
                    })}
                  </Button>
                ))}
              </div>
            )}
            {alerting && (
              <Button variant="tertiary" onClick={handleContinue}>
                {say("Continue anyway")}
              </Button>
            )}
          </div>
        </div>
      </Popover>

      {/* HITL verify: compression is already applied; show what was condensed so the user can Undo.
          In the page's body: the composer is a container, and on some web engines a `fixed` dialog
          inside one is placed in it, not in the window. */}
      {createPortal(
        <Dialog
          open={preview != null}
          onClose={() => setPreview(null)}
          widthClassName="max-w-md"
          title={say("Compressed — here’s what was condensed")}
          subtitle={
            <>
              {preview && preview.reclaimed_est > 0
                ? say(
                    "The older turns were folded into the running summary, reclaiming about {reclaimedEst} tokens. Your full conversation is still kept word-for-word in your vault.",
                    { reclaimedEst: formatTokens(preview.reclaimed_est) },
                  )
                : say(
                    "The older turns were folded into the running summary. Your full conversation is still kept word-for-word in your vault.",
                  )}
            </>
          }
          footer={
            <>
              <Button variant="tertiary" onClick={handleUndo} disabled={reverting}>
                {reverting ? say("Undoing…") : say("Undo")}
              </Button>
              <Button variant="primary" onClick={() => setPreview(null)} disabled={reverting}>
                {say("Keep")}
              </Button>
            </>
          }
        >
          {preview?.condensed_bullets && (
            <div className="pm-inline-md mt-3 max-h-60 overflow-y-auto rounded-[var(--radius-sm)] border border-border bg-panel p-3 text-sm text-ink2">
              <Markdown>{preview.condensed_bullets}</Markdown>
            </div>
          )}
        </Dialog>,
        document.body,
      )}
    </>
  );
}
