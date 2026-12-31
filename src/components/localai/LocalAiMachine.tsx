// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { LocalRecommendations, LocalSpeedMeasurement } from "../../lib/types";
import { formatGib } from "../../lib/format";
import { useDepth } from "../../theme";
import { IngestProgress } from "../IngestProgress";
import {
  caveats,
  endingLine,
  estimateLine,
  exactEstimate,
  headline,
  inCloudName,
  INTRO,
  MAY_RELOAD,
  phaseLine,
  progressOf,
  runningLine,
  standingLine,
  verdictLine,
} from "./measureWords";
import { sectionHelp, sectionLabel } from "./sections";
import type { Measure } from "./useMeasure";
import { Button, Callout, Collapsible, SectionInfo, SectionLabel, Select } from "../ui";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

/** The measurement, and what the tab knows that the section needs to offer it. */
export interface MeasureControls extends Measure {
  /** Why the button is greyed out, or null. */
  blocked: string | null;
  /** The models that can be measured. */
  models: string[];
  /** Chat models the server hands on to Ollama's cloud: shown, never picked. */
  cloudModels: string[];
  /** The one the menu starts on. */
  preferred: string | null;
}

/**
 * "Your machine" — what PM read about this device, the button that re-reads it, and Measure speed.
 *
 * A pure view. Everything it shows was read or timed on a machine of the user's, and a measurement
 * travels only with their PM data, as the section's own copy says. It makes no calls of its own: the
 * scan and the measurement belong to the tab, and this only renders them.
 */
export function LocalAiMachine({
  recs,
  loading,
  rescanning,
  onRescan,
  error,
  measure,
}: {
  recs: LocalRecommendations | null;
  loading: boolean;
  rescanning: boolean;
  onRescan: () => void;
  /** Reading the hardware or sizing the list against it failed, said here rather than at the top
   *  of the tab. */
  error?: string | null;
  measure: MeasureControls;
}) {
  const { job, starting, blocked, models, cloudModels, preferred, error: refused } = measure;
  const { clearError } = measure;
  // A refusal the button is now greyed out with is said there, and must not come back once that ends.
  useEffect(() => {
    if (refused !== null && refused === blocked) clearError();
  }, [refused, blocked, clearError]);
  const running = !!job?.running;
  const canOffer = !blocked && !running && models.length > 0;

  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const model = choice !== null && models.includes(choice) ? choice : preferred;
  const pickerShown = picking && canOffer;
  // The menu goes once the measurement is under way. Not before: a refused one keeps it, with why.
  const jobStarted = job?.started_at_ms;
  useEffect(() => {
    if (!starting && jobStarted !== undefined) setPicking(false);
  }, [jobStarted, starting]);

  // Focus follows what was pressed. Start and Cancel both take themselves off the screen, which
  // would otherwise drop a keyboard user at the top of the page.
  const toggle = useRef<HTMLButtonElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const wanted = useRef<"menu" | "started" | null>(null);
  const dropped = useRef(false);
  const onDropped = () => {
    dropped.current = true;
  };
  useEffect(() => {
    if (wanted.current === "menu" && select.current) {
      select.current.focus();
      wanted.current = null;
    }
    if (wanted.current === "started" && !starting) {
      if (running) area.current?.focus();
      else if (measure.error) startButton.current?.focus();
      wanted.current = null;
    }
    if (dropped.current) {
      dropped.current = false;
      if (document.activeElement === document.body) {
        const next = toggle.current && !toggle.current.disabled ? toggle.current : area.current;
        next?.focus({ preventScroll: true });
      }
    }
  });

  const menuId = useId();
  const introId = useId();
  const whyId = useId();
  const runningId = useId();
  const ending = job && !job.running ? endingLine(job) : null;

  return (
    <div
      id="sec-localai-machine"
      data-settings-section
      data-help={sectionHelp("sec-localai-machine")}
      className="mt-5 border-t border-border pt-4"
    >
      {/* Not SectionLabel's `action` row, which never wraps: at the larger text sizes two buttons
          and the heading don't fit on one line, and the pair moves below it whole. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionLabel>{sectionLabel("sec-localai-machine")}</SectionLabel>
        <span className="ml-auto flex flex-wrap justify-end gap-1">
          <Button
            ref={toggle}
            variant="tertiary"
            size="sm"
            className="whitespace-nowrap"
            disabled={!canOffer}
            aria-expanded={pickerShown}
            aria-describedby={blocked && !running ? whyId : undefined}
            onClick={() => {
              clearError();
              wanted.current = pickerShown ? null : "menu";
              setPicking(!pickerShown);
            }}
          >
            {say("Measure speed")}
          </Button>
          <Button
            variant="tertiary"
            size="sm"
            className="whitespace-nowrap"
            onClick={() => onRescan()}
            disabled={rescanning}
          >
            {rescanning ? say("Scanning…") : say("Re-scan")}
          </Button>
        </span>
      </div>
      {error && <Callout className="mt-2">{error}</Callout>}
      {blocked && !running && (
        <p id={whyId} className="mt-1.5 text-xs text-ink4">
          {blocked}
        </p>
      )}
      {pickerShown && (
        <FocusWatch onDropped={onDropped}>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label htmlFor={menuId} className="text-xs text-ink3">
              {say("Model to measure")}
            </label>
            <Select
              ref={select}
              id={menuId}
              compact
              // contain: paint — WebKitGTK counts a long selected name as overflow, and the whole
              // settings pane scrolls sideways. The focus ring is the select's own, so it stays.
              className="min-w-[10rem] flex-1 [contain:paint]"
              value={model ?? ""}
              onChange={(e) => {
                clearError();
                setChoice(e.target.value);
              }}
            >
              {models.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
              {cloudModels.map((id) => (
                <option key={id} value={id} disabled>
                  {inCloudName(id)}
                </option>
              ))}
            </Select>
            <Button
              ref={startButton}
              variant="secondary"
              size="sm"
              disabled={starting || model === null}
              aria-describedby={introId}
              onClick={() => {
                if (model === null) return;
                wanted.current = "started";
                void measure.start(model);
              }}
            >
              {say("Start")}
            </Button>
          </div>
          <p id={introId} className="mt-1.5 text-xs text-ink4">
            {INTRO}
          </p>
        </FocusWatch>
      )}
      {picking && measure.error && measure.error !== blocked && (
        <Callout className="mt-2">{measure.error}</Callout>
      )}
      {/* Always here, so that what appears in the status line inside it is announced. */}
      <div
        ref={area}
        tabIndex={-1}
        role={running ? "group" : undefined}
        aria-labelledby={running ? runningId : undefined}
      >
        {job?.running && (
          <div className="mt-2 space-y-1 text-xs">
            <p id={runningId} className="text-ink2">
              {runningLine(job.name)}
            </p>
            {job.chat_may_reload && <p className="text-ink3">{MAY_RELOAD}</p>}
          </div>
        )}
        {/* The phase changes a few times a minute, so it can be read out. The bar, with its clock,
            stays outside. */}
        <div role="status" className="text-xs text-ink3">
          {job?.running ? <p className="mt-1.5">{phaseLine(job)}</p> : null}
          {ending && <p className="mt-2">{ending}</p>}
        </div>
        {job?.running && (
          <>
            <IngestProgress
              className="mt-1.5"
              {...progressOf(job)}
              label={say("Measuring {name}", { name: job.name })}
              startedAt={job.started_at_ms}
            />
            <FocusWatch onDropped={onDropped}>
              <Button variant="secondary" size="sm" className="mt-2" onClick={measure.cancel}>
                {say("Cancel")}
              </Button>
            </FocusWatch>
          </>
        )}
      </div>
      {loading ? (
        <p className="mt-2 text-xs text-ink4">{say("Scanning your hardware…")}</p>
      ) : recs ? (
        <Collapsible
          title={say("What PM found on this computer")}
          defaultOpen={false}
          className="mt-3"
        >
          <HardwareReadout recs={recs} />
        </Collapsible>
      ) : (
        <p className="mt-2 text-xs text-ink4">{say("Couldn't read your hardware.")}</p>
      )}
      {recs && <SpeedResults rows={recs.speed_measurements} floorTps={recs.chat_speed.floor_tps} />}
      <SectionInfo title={say("How PM reads your machine")}>
        <p>
          {say(
            "PM checks your memory, processor and graphics card on this computer and uses them to work out which local models would run well, and how fast. A speed measurement keeps these details with your PM data, so your backups and a shared vault include them.",
          )}
        </p>
      </SectionInfo>
    </div>
  );
}

/** Says when what it wraps leaves the screen holding the focus. */
function FocusWatch({ onDropped, children }: { onDropped: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const tell = useRef(onDropped);
  tell.current = onDropped;
  // A layout effect's cleanup runs while the node is still in the page, so the focus is still in it.
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (node?.contains(document.activeElement)) tell.current();
    };
  }, []);
  return <div ref={ref}>{children}</div>;
}

/** The stored measurements: the newest in full, the rest a line each under a fold. */
function SpeedResults({ rows, floorTps }: { rows: LocalSpeedMeasurement[]; floorTps: number }) {
  const { showPower } = useDepth();
  const [newest, ...earlier] = rows;
  return (
    <div className="text-xs">
      {/* Here even when empty, so that a first result is announced as it lands. */}
      <div aria-live="polite">
        {newest && <Result key={newest.measured_at} row={newest} floorTps={floorTps} />}
      </div>
      {newest && showPower && <ResultDetail key={newest.measured_at} row={newest} />}
      {earlier.length > 0 && (
        <Collapsible
          title={say("Earlier measurements ({n})", { n: earlier.length })}
          defaultOpen={false}
          className="mt-2"
        >
          <ul className="mt-1 space-y-1 text-ink3">
            {earlier.map((row, i) => (
              <li key={`${row.measured_at} ${i}`}>
                <Headline row={row} /> {standingLine(row)}
              </li>
            ))}
          </ul>
        </Collapsible>
      )}
    </div>
  );
}

function Headline({ row }: { row: LocalSpeedMeasurement }) {
  return headline(row, (speed) => <strong className="font-semibold text-ink">{speed}</strong>);
}

function Result({ row, floorTps }: { row: LocalSpeedMeasurement; floorTps: number }) {
  const compared = [estimateLine(row), verdictLine(row, floorTps)].filter(Boolean).join(" ");
  return (
    <div className="mt-3 space-y-1">
      <p className="text-ink2">
        <Headline row={row} />
      </p>
      {compared && <p className="text-ink3">{compared}</p>}
      {caveats(row).map((line) => (
        <p key={line} className="text-ink3">
          {line}
        </p>
      ))}
      <p className="text-ink3">{standingLine(row)}</p>
    </div>
  );
}

/** The figures behind the newest result, and a copy of them to paste somewhere. */
function ResultDetail({ row }: { row: LocalSpeedMeasurement }) {
  const estimate = exactEstimate(row);
  const figures: Array<[string, string]> = [
    [say("Runs"), say("{join} tok/s", { join: sayCommas(row.runs.map((r) => r.toFixed(1))) })],
    [say("Spread"), `${row.spread_pct}%`],
    ...(estimate === null
      ? []
      : [[say("PM's estimate"), say("{estimate} tok/s", { estimate })] as [string, string]]),
    // Against PM's estimate as it is today, which the one above may no longer be.
    ...(row.factor === null
      ? []
      : [
          [
            say("Correction"),
            say("{factor} × PM's estimate", { factor: row.factor.toFixed(2) }),
          ] as [string, string],
        ]),
    [say("Thinking"), row.thinking ? say("on") : say("off")],
  ];
  return (
    <div className="mt-2">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {figures.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink4">{k}</dt>
            <dd className="font-mono text-ink3">{v}</dd>
          </div>
        ))}
      </dl>
      <CopyResultsButton text={row.copy_text} />
    </div>
  );
}

/** How long "Copied ✓" shows, in ms: as long as beside a link (CopyLinkButton). */
const COPIED_MS = 1500;

function CopyResultsButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <Button
      variant="secondary"
      size="sm"
      className="mt-2"
      // A webview without a clipboard leaves the button inert, and a refused write leaves its words.
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(
          () => setCopied(true),
          () => {},
        )
      }
    >
      {copied ? say("Copied ✓") : say("Copy results")}
    </Button>
  );
}

/** "22-07-2026" from the catalogue's `YYYY-MM-DD`, or the value as it came. */
function ddmmyyyy(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : date;
}

function HardwareReadout({ recs }: { recs: LocalRecommendations }) {
  const { showPower } = useDepth();
  const h = recs.hardware;
  // The free memory every verdict in the list was scored against, read when it was sized — not the
  // cached scan's figure, which can be minutes older than the fits beside it.
  const free = recs.live_available_ram_gb ?? h.available_ram_gb;
  const rows: Array<[string, string]> = [
    [
      say("Memory"),
      say("{free} free of {totalRamGb}", {
        free: formatGib(free),
        totalRamGb: formatGib(h.total_ram_gb),
      }),
    ],
    [
      say("Processor"),
      `${h.cpu_brand ?? "—"}${h.cpu_cores ? ` · ${sayCount(h.cpu_cores, "{n} core", "{n} cores")}` : ""}${h.cpu_threads ? ` / ${sayCount(h.cpu_threads, "{n} thread", "{n} threads")}` : ""}`,
    ],
    [
      say("Graphics"),
      h.gpu_name
        ? `${h.gpu_name}${h.vram_gb ? ` · ${h.unified_memory ? say("{size} unified", { size: formatGib(h.vram_gb) }) : `${formatGib(h.vram_gb)} VRAM`}` : ""}${h.gpu_bandwidth_gbps ? ` · ${say("{speed} GB/s published", { speed: h.gpu_bandwidth_gbps.toFixed(0) })}` : ""}`
        : say("No dedicated GPU detected"),
    ],
    [say("Free disk"), formatGib(h.disk_free_gb)],
  ];
  return (
    <div className="mt-3">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink4">{k}</dt>
            <dd className="text-ink2">{v}</dd>
          </div>
        ))}
      </dl>
      {h.is_wsl && (
        <p className="mt-1.5 text-xs text-ink4">
          {say("Running under WSL — GPU access depends on your WSL setup.")}
        </p>
      )}
      {h.notes.length > 0 && <p className="mt-1.5 text-xs text-ink4">{h.notes.join(" ")}</p>}
      {/* The RAM reserve is subtracted on EVERY machine, so it is stated on every machine. This whole
          line used to be gated on having a discrete GPU, which meant a CPU-only box, an Apple
          Silicon Mac and any laptop on integrated graphics were never told their fit was scored
          against free RAM minus a reserve — the one number most likely to explain a verdict they
          disagreed with. Only the GPU half is conditional now. */}
      <p className="mt-1.5 text-xs text-ink4">
        {h.vram_gb != null && !h.unified_memory
          ? say(
              "Sized with ~{reserveGb} GB of RAM and ~{gpuReserveGb} GB of GPU memory kept free, measured as PM scored these models.",
              {
                reserveGb: recs.reserve_gb.toFixed(0),
                gpuReserveGb: recs.gpu_reserve_gb.toFixed(0),
              },
            )
          : say(
              "Sized with ~{reserveGb} GB of RAM kept free, measured as PM scored these models.",
              { reserveGb: recs.reserve_gb.toFixed(0) },
            )}
      </p>
      {h.vram_gb != null && !h.unified_memory && h.gpu_bandwidth_gbps == null && (
        <p className="mt-1.5 text-xs text-ink4">
          {say(
            "Speed estimates use a default graphics-memory bandwidth — this card's exact model wasn't recognised.",
          )}
        </p>
      )}
      {h.unified_memory && (
        <p className="mt-1.5 text-xs text-ink4">
          {recs.speed_measurements.some((m) => m.standing === "corrects")
            ? say(
                "PM corrects speeds here with your measurements where it can. Without one it gives no speed for a model in shared memory, because how fast that memory is varies too much from chip to chip.",
              )
            : say(
                "PM doesn't estimate speed on chips that share memory with the processor yet — how fast that memory is varies too much from chip to chip.",
              )}
        </p>
      )}
      {showPower && (
        <p className="mt-1.5 text-xs text-ink4">
          {say("PM's model list: version {catalogVersion}, built {catalogGeneratedAt}.", {
            catalogVersion: recs.catalog_version,
            catalogGeneratedAt: ddmmyyyy(recs.catalog_generated_at),
          })}
        </p>
      )}
    </div>
  );
}
