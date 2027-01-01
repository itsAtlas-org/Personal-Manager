// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Settings → Storage tab: an inventory of the large, regenerable on-device components (the Python
// document engine, the photo-OCR stack, and the active search model)
// with their sizes and a reference-counted teardown. A heavy shared library can only be removed once
// nothing still needs it — its Remove button is greyed with a pill that jumps to the dependent to
// remove first; the cascade is also enforced in the backend. numpy is never offered (shared with the
// search model). Removing the big libraries asks for an extra confirm that recommends keeping them.
// The photo-OCR stack is also installed from here (its row offers Install when absent, and Install
// beside Remove when an update left it on disk but not working), so the whole feature is
// enabled/disabled in one place.
//
// Two folds (Mods spec §1.14), each remembered on this device (lib/foldPrefs): "Built in" is all of
// the above, and "Mods" is what each installed mod keeps (StorageMods), uninstalled through the mod
// runtime rather than the component teardown. The Local AI switch is NOT mirrored here ("one control,
// one home"): Built in points at the Local AI tab, where the switch and the local models live.
//
// The map PM can stream for a mod has one row under Built in, only for whoever has to do with it: its
// size, and a way to PM's "Map data" window, which owns the switch and the clearing.
//
// A third fold, "Old vaults and copies" (OldVaults), is there only when PM keeps any; a plain line
// stands in for it otherwise, so the rail and the search always have somewhere to land. They can be
// larger than all the rest, so their room is counted on their own fold, as the mods' is.

import { useAlone } from "./settings/chosenSection";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
import {
  installOptionalOcr,
  listOldVaults,
  listStorageComponents,
  onOcrInstall,
  removeStorageComponent,
} from "../lib/ipc";
import type { SizedVault, StorageComponent, StorageReport } from "../lib/types";
import { useRememberedFold } from "../lib/foldPrefs";
import { formatBytes } from "../lib/format";
import { localAiShown, useLocalAiSwitch } from "../lib/localAiSwitch";
import { modsTotal } from "../lib/modStorage";
import { prefersReducedMotion, scrollBehavior } from "../theme";
import { Button, Callout, Collapsible, ConfirmDialog, SectionInfo, SectionLabel } from "./ui";
import { IngestProgress } from "./IngestProgress";
import { MapDataWindow } from "./mapData/MapDataWindow";
import { OldVaults } from "./OldVaults";
import { StorageMods } from "./StorageMods";
import { say, sayCount } from "../kit/lib/words";

/** One thing that takes up room: what it is, how much, and the one thing to do about it. The three
 *  columns line up down the list, so the sizes can be compared at a glance. */
const ROW = "grid grid-cols-[minmax(0,1fr)_auto_minmax(6.5rem,auto)] items-start gap-x-4 py-3";
const SIZE = "whitespace-nowrap pt-0.5 text-right font-num text-sm text-ink2";

/** Human-friendly size; estimates are prefixed with "~". An *estimated* zero is unknown, not empty.
 *  The formatting itself is {@link formatBytes} — this is only the copy decision around it. The old
 *  local version floored at MB, so every sub-MB component (pyclipper) rendered a useless "0 MB". */
function formatSize(bytes: number, approximate: boolean): string {
  if (bytes <= 0) return approximate ? "—" : "0 MB";
  const s = formatBytes(bytes);
  return approximate ? `~${s}` : s;
}

/** The OCR image libraries — removed in the cascade after photo text recognition; their own confirm. */
const OCR_LIBS = new Set(["opencv-python", "shapely", "pyclipper"]);

function confirmCopy(c: StorageComponent): { title: string; body: string; danger: boolean } {
  if (OCR_LIBS.has(c.id)) {
    return {
      title: say("Remove {label}?", { label: c.label }),
      danger: true,
      body: say(
        "This library is only used by photo text recognition. We recommend keeping it unless you're short on space — removing it means another download if you reinstall photo text recognition.",
      ),
    };
  }
  if (c.id === "ocr") {
    return {
      title: say("Remove photo text recognition?"),
      danger: true,
      body: say(
        "New photos and screenshots will be indexed by their date and location only, with no text. You can reinstall it any time — from here, or the next time you drop a photo.",
      ),
    };
  }
  if (c.id === "describer") {
    return {
      title: say("Remove the model that describes photos?"),
      danger: true,
      body: say(
        "PM won't describe new photos until you download it again, in Settings → Search. The descriptions it has already written stay.",
      ),
    };
  }
  if (c.id === "voice") {
    return {
      title: say("Remove the speech engine and models?"),
      danger: true,
      body: say(
        "PM can't turn speech into words on this computer until you download them again, in Settings → Voice. The voices PM speaks with go too, so you read its answers until you download one again there. So do the model that tells voices apart, which you download in Meetings, and the one that knows your voice: if PM is set to leave out what others say, it listens to nobody until that one is back.",
      ),
    };
  }
  return {
    title: say("Remove {label}?", { label: c.label }),
    danger: true,
    body: say("This component will be removed."),
  };
}

export function StorageSettings({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const [report, setReport] = useState<StorageReport | null>(useLastRead("storage", null));
  useKeepRead("storage", report);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<StorageComponent | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  // The optional photo-OCR stack installs in place from its inventory row: `installingId` marks the
  // row mid-download and `installFrac` (0..1, from the `ocr://install` progress event) drives its bar.
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installFrac, setInstallFrac] = useState(0);
  // The folds are remembered on this device; a section nobody folded starts open.
  const [builtInOpen, setBuiltInOpen] = useRememberedFold("settings.storage.builtIn", true);
  const [modsOpen, setModsOpen] = useRememberedFold("settings.storage.mods", true);
  const [oldOpen, setOldOpen] = useRememberedFold("settings.storage.oldVaults", true);
  // Measured on its own: a large one takes longer to go through than the rest of this tab.
  // null until read, so "none" is never said before PM knows; `false` when it couldn't be read.
  const [oldVaults, setOldVaults] = useState<SizedVault[] | null | false>(
    useLastRead("storage.old-vaults", null),
  );
  useKeepRead("storage.old-vaults", oldVaults);
  const [mapDataOpen, setMapDataOpen] = useState(false);
  // Once its window has been opened here the row stays while this page does, whatever was turned off in
  // it: the button that opened the window has to be there for focus to come back to.
  const [mapOpened, setMapOpened] = useState(false);
  const localAi = useLocalAiSwitch();

  const load = useCallback(() => {
    listStorageComponents()
      .then(setReport)
      .catch((e) => setError(String(e)));
  }, []);

  const loadOldVaults = useCallback(() => {
    listOldVaults()
      .then(setOldVaults)
      .catch((e) => {
        setOldVaults(false);
        setError(String(e));
      });
  }, []);

  useEffect(() => {
    load();
    loadOldVaults();
  }, [load, loadOldVaults]);

  useEffect(() => {
    let cancelled = false;
    const un = onOcrInstall((e) => {
      if (!cancelled) setInstallFrac(e.fraction);
    });
    return () => {
      cancelled = true;
      void un.then((fn) => fn());
    };
  }, []);

  function scrollTo(anchor: string) {
    const el = document.getElementById(`storage-${anchor}`);
    el?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    // A Web Animations flash, so `index.css`'s `animation-duration: 0.001ms !important` cannot reach
    // it — that property governs CSS animations only. Gate it in JS or Reduced motion misses it.
    if (!prefersReducedMotion())
      el?.animate?.([{ opacity: 0.4 }, { opacity: 1 }], { duration: 600 });
  }

  function confirmRemove() {
    const c = pending;
    if (!c) return;
    setRemovingId(c.id);
    setError(null);
    removeStorageComponent(c.id)
      .then(() => load())
      .catch((e) => setError(String(e)))
      .finally(() => {
        setRemovingId(null);
        setPending(null);
      });
  }

  // Install an optional component in place (photo OCR is the only installable one). Re-scans on
  // success so the row flips to its installed/removable form (with the image-library children).
  function installComponent(c: StorageComponent) {
    if (c.id !== "ocr") return;
    setInstallingId(c.id);
    setInstallFrac(0);
    setError(null);
    installOptionalOcr()
      .then(() => load())
      .catch((e) => setError(String(e)))
      .finally(() => setInstallingId(null));
  }

  const copy = pending ? confirmCopy(pending) : null;
  // A small control's edge is --ink4 (3:1), not --border2 (~1.6:1): the outline is how it reads as one.
  const pill =
    "rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink3 transition hover:text-ink hover:border-ink2";

  const map =
    report?.map ??
    (report && mapOpened
      ? { size_bytes: 0, areas: 0, list_bytes: 0, streaming: false, drawn: false }
      : null);

  return (
    <div data-help="settings-storage">
      {error && <Callout className="mb-3">{error}</Callout>}

      <AnchoredFold
        id="sec-storage-builtin"
        open={builtInOpen}
        onOpenChange={setBuiltInOpen}
        title={<SectionLabel as="span">{say("Built in")}</SectionLabel>}
        meta={report ? formatSize(report.total_bytes, false) : undefined}
      >
        <div data-help="settings-storage-builtin">
          <div className="mt-3 divide-y divide-border border-y border-border">
            {report?.components.map((c) => (
              <ComponentRow
                key={c.id}
                c={c}
                busy={removingId === c.id}
                installing={installingId === c.id}
                frac={installFrac}
                onRemove={() => setPending(c)}
                onInstall={() => installComponent(c)}
                onPill={scrollTo}
                onManage={onNavigate}
              />
            ))}
            {map && (
              <div id="storage-map" data-help="settings-storage-map" className={ROW}>
                <div className="min-w-0">
                  <span className="text-sm font-medium text-ink">{say("Map")}</span>
                  <p className="mt-0.5 text-xs text-ink3">
                    {map.areas > 0
                      ? map.list_bytes > 0
                        ? map.streaming
                          ? say(
                              "The parts of the map PM fetched and still keeps, {areas} you downloaded, and the lists that place people on it. Streaming is on.",
                              { areas: sayCount(map.areas, "{n} area", "{n} areas") },
                            )
                          : say(
                              "The parts of the map PM fetched and still keeps, {areas} you downloaded, and the lists that place people on it. Streaming is off.",
                              { areas: sayCount(map.areas, "{n} area", "{n} areas") },
                            )
                        : map.streaming
                          ? say(
                              "The parts of the map PM fetched and still keeps, and {areas} you downloaded. Streaming is on.",
                              { areas: sayCount(map.areas, "{n} area", "{n} areas") },
                            )
                          : say(
                              "The parts of the map PM fetched and still keeps, and {areas} you downloaded. Streaming is off.",
                              { areas: sayCount(map.areas, "{n} area", "{n} areas") },
                            )
                      : map.list_bytes > 0
                        ? map.streaming
                          ? say(
                              "The parts of the map PM fetched and still keeps, and the lists that place people on it. Streaming is on.",
                            )
                          : say(
                              "The parts of the map PM fetched and still keeps, and the lists that place people on it. Streaming is off.",
                            )
                        : map.streaming
                          ? say("The parts of the map PM fetched and still keeps. Streaming is on.")
                          : say(
                              "The parts of the map PM fetched and still keeps. Streaming is off.",
                            )}
                  </p>
                </div>
                <span className={SIZE}>{formatSize(map.size_bytes, false)}</span>
                <Button
                  variant="secondary"
                  className="justify-self-end"
                  onClick={() => {
                    setMapOpened(true);
                    setMapDataOpen(true);
                  }}
                >
                  {say("Map data…")}
                </Button>
              </div>
            )}
            {report != null && report.copies_bytes > 0 && (
              <div id="storage-copies" className={ROW}>
                <div className="min-w-0">
                  <span className="text-sm font-medium text-ink">
                    {say("Copies of your files")}
                  </span>
                  <p className="mt-0.5 text-xs text-ink3">
                    {say(
                      "Files from Google Drive and OneDrive, so that they open without the internet, and health exports you had PM keep. Connectors has the settings for each.",
                    )}
                  </p>
                </div>
                <span className={SIZE}>{formatSize(report.copies_bytes, false)}</span>
                <Button
                  variant="secondary"
                  className="justify-self-end"
                  onClick={() => onNavigate("connectors")}
                >
                  {say("Connectors")}
                </Button>
              </div>
            )}
            {!report && (
              <div className="py-6 text-center text-sm text-ink3">{say("Scanning…")}</div>
            )}
          </div>

          {/* A pointer, not a mirror of the switch: Local AI's switch and its models live in the
              AI & Models, and unknown (the switch hasn't answered) says nothing. */}
          {localAi !== null && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink3">
              <span>
                {localAiShown(localAi)
                  ? say(
                      "Models you run on this computer with Local AI take their own space and aren't counted here.",
                    )
                  : say("Local AI is off, so PM isn't using a model on this computer.")}
              </span>
              <button type="button" onClick={() => onNavigate("ai")} className={pill}>
                {say("AI & Models →")}
              </button>
            </div>
          )}

          <SectionInfo title={say("What is safe to remove?")}>
            <p>
              {say(
                "What PM has downloaded to this device, and what you can safely remove. The built-in components download again when you need them. Mods are different: see Mods below.",
              )}
            </p>
          </SectionInfo>
        </div>
      </AnchoredFold>

      <AnchoredFold
        id="sec-storage-mods"
        className="mt-6"
        open={modsOpen}
        onOpenChange={setModsOpen}
        title={<SectionLabel as="span">{say("Mods")}</SectionLabel>}
        meta={report ? modsTotal(report.mods) : undefined}
      >
        <div className="mt-3">
          {report ? (
            <StorageMods
              mods={report.mods}
              map={report.map?.drawn ? report.map : null}
              reload={load}
            />
          ) : (
            <div className="border-y border-border py-6 text-center text-sm text-ink3">
              {say("Scanning…")}
            </div>
          )}
        </div>
      </AnchoredFold>

      {/* One wrapper whether or not there are any, so a jump made while PM is still looking holds. */}
      <AnchoredFold
        id="sec-storage-old"
        className="mt-6"
        open={oldOpen}
        onOpenChange={setOldOpen}
        title={<SectionLabel as="span">{say("Old vaults and copies")}</SectionLabel>}
        meta={
          oldVaults
            ? formatBytes(oldVaults.reduce((sum, vault) => sum + vault.size_bytes, 0))
            : undefined
        }
        instead={
          oldVaults && oldVaults.length > 0 ? undefined : (
            <p className="text-xs text-ink3">
              {oldVaults === null
                ? say("Looking for old vaults and copies…")
                : oldVaults === false
                  ? say("PM couldn't look for old vaults and copies.")
                  : say("PM keeps no old vaults or copies.")}
            </p>
          )
        }
      >
        <div className="mt-3">
          {oldVaults && <OldVaults vaults={oldVaults} reload={loadOldVaults} />}
        </div>
      </AnchoredFold>

      {mapDataOpen && (
        <MapDataWindow
          onClose={() => {
            setMapDataOpen(false);
            // Its row says the size and the switch.
            load();
          }}
        />
      )}

      <ConfirmDialog
        open={pending != null}
        title={copy?.title ?? ""}
        confirmLabel={say("Remove")}
        danger={copy?.danger}
        busy={removingId != null}
        onConfirm={confirmRemove}
        onClose={() => setPending(null)}
      >
        {copy?.body}
      </ConfirmDialog>
    </div>
  );
}

/** A fold inside the anchor the rail and the search land on. Landing on it opens it for this visit
 *  and leaves the remembered choice alone, as a connector row does. */
function AnchoredFold({
  id,
  className,
  open,
  onOpenChange,
  title,
  meta,
  instead,
  children,
}: {
  id: string;
  className?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  meta?: ReactNode;
  /** Shown in place of the fold, when there is nothing to fold. */
  instead?: ReactNode;
  children: ReactNode;
}) {
  const alone = useAlone(id);
  const [landed, setLanded] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);

  // Settings marks what a jump lands on with `pm-locate`.
  useEffect(() => {
    const el = wrapper.current;
    if (!el) return;
    const seen = new MutationObserver(() => {
      if (el.classList.contains("pm-locate")) setLanded(true);
    });
    seen.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => seen.disconnect();
  }, []);

  // The jump scrolled while the fold was shut, with less below to scroll to: do it again.
  useLayoutEffect(() => {
    if (landed) wrapper.current?.scrollIntoView?.({ block: "start" });
  }, [landed]);

  return (
    <div ref={wrapper} id={id} data-settings-section className={className}>
      {instead ?? (
        <Collapsible
          open={alone || open || landed}
          onOpenChange={(next) => {
            setLanded(false);
            onOpenChange(next);
          }}
          title={title}
          meta={meta}
        >
          {children}
        </Collapsible>
      )}
    </div>
  );
}

function StatusChip({ status }: { status: StorageComponent["status"] }) {
  // Removable, installable and stale rows carry their own action buttons — no chip needed.
  if (status === "removable" || status === "installable" || status === "stale") return null;
  // `blocked` means installed and held by a dependent, not missing — say "Installed" first, or a
  // shared library reads as something still to be downloaded. The blocker pill names the holder.
  const label =
    status === "required"
      ? say("Required")
      : status === "in_use"
        ? say("In use")
        : say("Installed — in use");
  return <span className="text-xs text-ink3">{label}</span>;
}

function ComponentRow({
  c,
  busy,
  installing,
  frac,
  onRemove,
  onInstall,
  onPill,
  onManage,
}: {
  c: StorageComponent;
  busy: boolean;
  installing: boolean;
  frac: number;
  onRemove: () => void;
  onInstall: () => void;
  onPill: (anchor: string) => void;
  onManage: (tab: string) => void;
}) {
  return (
    <div id={`storage-${c.id}`}>
      <div className={ROW}>
        <div className={c.child ? "min-w-0 pl-6" : "min-w-0"}>
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-medium text-ink">{c.label}</span>
            <StatusChip status={c.status} />
          </div>
          <p className="mt-0.5 text-xs text-ink3">{c.detail}</p>
          {c.note && <p className="mt-0.5 text-xs text-ink3">{c.note}</p>}
          {(c.blockers.length > 0 || c.manage) && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {c.blockers.map((b) => (
                <button
                  key={b.anchor}
                  type="button"
                  onClick={() => onPill(b.anchor)}
                  className="rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink3 transition hover:text-ink hover:border-ink2"
                >
                  {b.label} →
                </button>
              ))}
              {c.manage && (
                <button
                  type="button"
                  onClick={() => onManage(c.manage!.tab)}
                  className="rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink3 transition hover:text-ink hover:border-ink2"
                >
                  {c.manage.label} →
                </button>
              )}
            </div>
          )}
        </div>
        <span className={SIZE}>{formatSize(c.size_bytes, c.approximate)}</span>
        <div className="flex flex-wrap justify-end gap-2">
          {c.status === "stale" && (
            <Button variant="secondary" onClick={onInstall} disabled={installing || busy}>
              {installing ? say("Installing…") : say("Install again")}
            </Button>
          )}
          {(c.status === "removable" || c.status === "stale") && (
            <Button variant="secondary" onClick={onRemove} disabled={busy || installing}>
              {busy ? say("Removing…") : say("Remove")}
            </Button>
          )}
          {c.status === "blocked" && (
            <Button variant="secondary" disabled>
              {say("Remove")}
            </Button>
          )}
          {c.status === "installable" && (
            <Button variant="secondary" onClick={onInstall} disabled={installing}>
              {installing ? say("Installing…") : say("Install")}
            </Button>
          )}
        </div>
      </div>
      {installing && (
        <IngestProgress
          mode="percent"
          processed={Math.round(frac * 100)}
          total={100}
          label={say("Downloading photo text recognition")}
          className="pb-3"
        />
      )}
    </div>
  );
}
