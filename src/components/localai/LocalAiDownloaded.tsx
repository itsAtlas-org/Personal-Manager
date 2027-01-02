// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";

import { formatGib } from "../../lib/format";
import { inOllamaCloud, useServedList } from "../../lib/ollamaCloud";
import type {
  LocalDiskSource,
  LocalFitResult,
  LocalOnDiskModel,
  LocalRecommendations,
} from "../../lib/types";
import { useDepth } from "../../theme";
import { CommandLine } from "./CommandLine";
import { downloadedState, type DownloadedState } from "./downloadedState";
import { ConfigRow, FitBadge } from "./fitDisplay";
import { onDiskHow, thinkingOffNote } from "./readiness";
import { SectionLink } from "./SectionLink";
import { sectionHelp, sectionLabel } from "./sections";
import { Button, Callout, Collapsible, SectionInfo, SectionLabel } from "../ui";
import { say, sayCountWith, sayList, sayWith } from "../../kit/lib/words";

/** How many models the list shows before the rest fold away. */
const FIRST = 4;

/** How many of the server's models run in Ollama's cloud: it lists them, but none is downloaded. */
const inCloudCount = (recs: LocalRecommendations) =>
  recs.installed.filter((m) => inOllamaCloud(m.id)).length;

/**
 * "Already on this device" (#449) — the models this device has, whoever put them there, and for each
 * one how to get it served.
 *
 * The whole section, because its copy and its empty states are one argument: an empty list means
 * four different things (nothing downloaded, a runner installed but empty, a folder PM is not
 * allowed to read, no folder at all) and saying the wrong one is how a cosmetic gap becomes a lie
 * about the machine. `downloadedState` is the pure ladder that decides which; this renders it.
 */
export function LocalAiDownloaded({
  recs,
  loading,
  configured,
  baseUrl = null,
  onPickFolder,
  onClearFolder,
  error,
}: {
  recs: LocalRecommendations | null;
  loading: boolean;
  configured: boolean;
  /** The stored endpoint, which decides how each file's advice is worded (`onDiskHow`). */
  baseUrl?: string | null;
  onPickFolder: () => void;
  onClearFolder: () => void;
  /** Something in this section went wrong, said here rather than at the top of the tab. */
  error?: string | null;
}) {
  const { showMeta } = useDepth();
  useServedList();
  const downloaded = recs ? recs.installed.length - inCloudCount(recs) + recs.on_disk.length : 0;
  return (
    <div
      id="sec-localai-downloaded"
      data-settings-section
      data-help={sectionHelp("sec-localai-downloaded")}
      className="mt-5 border-t border-border pt-4"
    >
      <SectionLabel
        align="baseline"
        action={
          showMeta &&
          !loading &&
          recs &&
          downloaded > 0 && (
            // Both halves. `on_disk` is only the models NOTHING is serving, so counting it alone
            // read "0 downloaded" to anyone whose server holds everything they have — which is
            // every Ollama user, since `/v1/models` lists what has been pulled, not what is
            // loaded. The two sets are disjoint by construction (`already_served` filters one out
            // of the other), so this is a sum and not a union. No "on this device": the endpoint
            // may not be one.
            <span className="shrink-0 text-[0.6875rem] text-ink4">
              {say("{downloaded} downloaded", { downloaded })}
            </span>
          )
        }
      >
        {sectionLabel("sec-localai-downloaded")}
      </SectionLabel>
      {error && <Callout className="mt-2">{error}</Callout>}
      {loading ? (
        <p className="mt-2 text-xs text-ink4">{say("Looking for downloaded models…")}</p>
      ) : recs ? (
        <DownloadedModels
          recs={recs}
          configured={configured}
          baseUrl={baseUrl}
          onPickFolder={onPickFolder}
          onClearFolder={onClearFolder}
        />
      ) : (
        <p className="mt-2 text-xs text-ink4">{say("Couldn't check for downloaded models.")}</p>
      )}
      <SectionInfo title={say("Where PM looks, and what it reads")}>
        <p>
          {say(
            "PM checks the folders {supportedruntimes} keep their models in, so a model you've downloaded but aren't currently running still gets sized against your machine — and it asks your connected server what it holds, which on Linux is the only way to see a store the server owns as its own user.",
            { supportedruntimes: SUPPORTED_RUNTIMES },
          )}
        </p>
        <p>
          {say(
            "A folder PM finds but isn't allowed to read is said so plainly, rather than reported as a folder that isn't there. The two look identical to the operating system and they are not the same thing.",
          )}
        </p>
        <p>
          {sayWith(
            "It reads <span>file names and sizes only</span> — never the contents of a model file — it writes nothing, and none of it leaves this device. Models it doesn't recognise are listed with an honest “can't estimate this” rather than a guess.",
            { span: (c) => <span className="text-ink2">{c}</span> },
          )}
        </p>
      </SectionInfo>
    </div>
  );
}

/** The runners PM can find models for, named in one place so the copy can't drift from the crawl. */
const SUPPORTED_RUNTIMES = say("Ollama, LM Studio and Hugging Face");

const DISK_SOURCE_LABEL: Record<LocalDiskSource, string> = {
  ollama: "Ollama",
  hugging_face: say("Hugging Face"),
  lm_studio: "LM Studio",
  folder: say("Your folder"),
};

/** The one sentence for each state that isn't a list. Split out so the copy sits beside the ladder's
 *  reasoning instead of inside a nested ternary, and so each branch can be read against the machine
 *  state it describes. Sections are named, never pointed at "above" or "below". */
function emptyCopy(state: Exclude<DownloadedState, { kind: "list" }>): ReactNode {
  switch (state.kind) {
    case "endpointHasAll":
      return sayCountWith(
        state.count,
        "Your server has {n} model downloaded, and PM can see it — you can give it a job under {section}.",
        "Your server has {n} models downloaded, and PM can see them all — you can give them a job under {section}.",
        { section: <SectionLink to="sec-localai-roles" /> },
      );
    case "allServed":
      return say(
        "Found {runners} on this device, with nothing downloaded that isn't already being served.",
        { runners: listJoin(state.runners) },
      );
    case "folderEmpty":
      return say("Found {runners} on this device, but nothing downloaded into it yet.", {
        runners: listJoin(state.runners),
      });
    case "endpointEmpty":
      return sayWith(
        "Your server is running, but nothing has been downloaded into it yet. {section} suggests a model for this computer.",
        { section: <SectionLink to="sec-localai-start" /> },
      );
    case "blocked":
      // Never suggests changing the permissions. The store belongs to a service account, and telling
      // someone to loosen one so a settings panel can count files would be a bad trade PM has no
      // business proposing. Connecting the server gets the same answer and costs nothing.
      return state.root.source === "folder"
        ? say(
            "PM isn't allowed to read the folder you pointed it at ({path}), so it can't say what's in there.",
            { path: state.root.path },
          )
        : sayWith(
            "{source} keeps its models at {path}, and PM isn't allowed to read that folder — the packaged Linux server owns its store as its own user, which is normal and nothing is wrong. Connect it under {section} and PM will ask the server what it has instead.",
            {
              source: DISK_SOURCE_LABEL[state.root.source],
              path: state.root.path,
              section: <SectionLink to="sec-localai-endpoint" />,
            },
          );
    case "noFolder":
      return say(
        "No model folder found for {supportedruntimes}. If your models live somewhere else, point PM at that folder below.",
        { supportedruntimes: SUPPORTED_RUNTIMES },
      );
  }
}

/** Models found on disk that no endpoint is serving. Distinguishes "we looked and this runner has
 *  nothing" from "this runner isn't on this machine" — an empty list means different things.
 *
 *  Exported for its test: the "you can't pick these yet" line is a GATING hint, not prose, so the
 *  settings doctrine keeps it unfolded — a test pins it rather than trusting it not to drift. */
export function DownloadedModels({
  recs,
  configured,
  baseUrl = null,
  onPickFolder,
  onClearFolder,
}: {
  recs: LocalRecommendations;
  /** An endpoint is saved. Decides which half of the gating hint applies. */
  configured: boolean;
  /** The stored endpoint. This list holds every runner's unserved files whatever is connected, so
   *  each card words its advice against the server PM is really connected to, not just "connected". */
  baseUrl?: string | null;
  onPickFolder: () => void;
  onClearFolder: () => void;
}) {
  const { showMeta } = useDepth();
  const found = recs.disk_sources_present
    .filter((s) => s !== "folder")
    .map((s) => DISK_SOURCE_LABEL[s]);
  useServedList();
  // Seven states, resolved in a pure module. The branch a stock Linux install lands in cannot be
  // reached from a render test without a service account, so the ladder is tested on its own.
  const state = downloadedState({
    unservedCount: recs.on_disk.length,
    endpointInventory:
      recs.endpoint_inventory === null ? null : recs.endpoint_inventory - inCloudCount(recs),
    foundRunners: found,
    diskFound: recs.disk_found,
    blocked: recs.disk_blocked,
  });

  return (
    <div className="mt-2">
      {state.kind !== "list" ? (
        <p className="text-xs text-ink4">{emptyCopy(state)}</p>
      ) : (
        <>
          <p className="mb-2 text-xs text-ink4">
            {configured
              ? sayWith(
                  "None of these can be assigned yet — PM can only use a model your server is actually serving. Each one says how to get it served; it then shows up under {section} within about half a minute.",
                  { section: <SectionLink to="sec-localai-roles" /> },
                )
              : sayWith(
                  "This is what's on your device, not what PM can use yet. Connect your server under {server} first; each model says how to get it served, and it then appears under {jobs}.",
                  {
                    server: <SectionLink to="sec-localai-endpoint" />,
                    jobs: <SectionLink to="sec-localai-roles" />,
                  },
                )}
          </p>
          {/* The first few, then the rest folded — no inner scroller, so the wheel moves the tab. */}
          <div className="space-y-2">
            {recs.on_disk.slice(0, FIRST).map((m) => (
              <OnDiskCard
                key={`${m.source}:${m.path}:${m.name}`}
                model={m}
                baseUrl={configured ? baseUrl : null}
                answered={recs.endpoint_inventory != null}
              />
            ))}
          </div>
          {recs.on_disk.length > FIRST && (
            <Collapsible
              title={say("Show the other {x}", { x: recs.on_disk.length - FIRST })}
              defaultOpen={false}
              className="mt-2"
            >
              <div className="mt-2 space-y-2">
                {recs.on_disk.slice(FIRST).map((m) => (
                  <OnDiskCard
                    key={`${m.source}:${m.path}:${m.name}`}
                    model={m}
                    baseUrl={configured ? baseUrl : null}
                    answered={recs.endpoint_inventory != null}
                  />
                ))}
              </div>
            </Collapsible>
          )}
          {showMeta && found.length > 0 && (
            <p className="mt-2 text-xs text-ink4">
              {say("Found via {found}.", { found: listJoin(found) })}
            </p>
          )}
        </>
      )}

      {recs.disk_truncated && (
        <p className="mt-2 text-xs text-ink4">
          {say(
            "PM stopped after the first few hundred models, so this list isn't everything on your device.",
          )}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="tertiary" size="sm" onClick={onPickFolder}>
          {recs.scan_dir ? say("Change folder…") : say("Also look in a folder…")}
        </Button>
        {recs.scan_dir && (
          <>
            <span className="min-w-0 break-all text-xs text-ink4">{recs.scan_dir}</span>
            <Button variant="tertiary" size="sm" onClick={onClearFolder}>
              {say("Stop looking there")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** Where a fit runs, from what its speed was worked out from — the card's config row says it rather
 *  than assuming system memory for a model that sits on the graphics card. */
function runsIn(fit: LocalFitResult): string {
  switch (fit.speed_basis) {
    case "gpu_published":
    case "gpu_typical":
      return say("On your graphics card");
    case "shared":
      return say("In shared memory");
    default:
      return say("In system memory");
  }
}

function OnDiskCard({
  model,
  baseUrl,
  answered,
}: {
  model: LocalOnDiskModel;
  baseUrl: string | null;
  answered: boolean;
}) {
  const { showMeta } = useDepth();
  // The same words the start card uses for PM's pick when it is a file on this computer. What is
  // connected changes the advice: an Ollama-folder file shows up by itself only once this computer's
  // Ollama is connected, and only that server's listing has already taken out what it serves — a
  // file another runner holds is listed whatever PM is connected to.
  const how = onDiskHow(model.source, model.shards, model.path, model.fit, baseUrl, answered);
  return (
    <div className="rounded-[var(--radius-sm)] border border-border px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="min-w-0 break-all text-sm text-ink2">{model.name}</span>
        <FitBadge verdict={model.fit.verdict} />
      </div>
      <p className="mt-0.5 text-xs text-ink4">
        {showMeta && model.shards > 1 ? (
          say("{source} · {sizeGb}{x} · {shards} files", {
            source: DISK_SOURCE_LABEL[model.source],
            sizeGb: formatGib(model.size_gb),
            x: showMeta && model.quant ? ` · ${model.quant}` : "",
            shards: model.shards,
          })
        ) : (
          <>
            {DISK_SOURCE_LABEL[model.source]}
            {" · "}
            {formatGib(model.size_gb)}
            {showMeta && model.quant ? ` · ${model.quant}` : ""}
            {""}
          </>
        )}
      </p>
      <ConfigRow label={runsIn(model.fit)} fit={model.fit} />
      {model.fit.notes.map((n, i) => (
        <p key={i} className="mt-1 text-xs text-ink4">
          {n}
        </p>
      ))}
      <p className="mt-1 text-xs text-ink3">{say("To use it here: {line}", { line: how.line })}</p>
      {how.command && (
        <>
          <CommandLine command={how.command} />
          <p className="mt-1 text-xs text-ink4">{thinkingOffNote()}</p>
        </>
      )}
    </div>
  );
}

/** "a, b and c" — the Oxford-free list join the rest of PM's copy uses. */
function listJoin(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return sayList(items);
}

// ── Small pieces ──────────────────────────────────────────────────────────────────────────────
