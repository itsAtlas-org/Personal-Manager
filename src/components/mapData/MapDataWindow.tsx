// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own "Map data" window (#1269): whether PM streams the map, and what it keeps of it here. A map mod
// can ask for it (`ui.openMapData`, through ModPageHooksHost) and Settings → Storage opens it, and it is
// the only place that turns streaming on: a mod can't, and nothing else does it for the person.
//
// Streaming tells a website which part of the map is on screen, so who hears that is said beside the
// switch and never folded away. What the window says of the kept parts holds with the switch on or off.
//
// A mod chooses when this window appears, so it could have the person double-click where the switch is
// about to be. A press that would turn streaming on does nothing until the switch has been on screen for
// as long as PM's other questions wait (PROMPT_GUARD_MS). Turning it off never waits.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { formatBytes } from "../../lib/format";
import { clearMapData, getMapData, setMapStreaming } from "../../lib/ipc";
import type { MapDataInfo } from "../../lib/types";
import { PROMPT_GUARD_MS } from "../mods/ModPermissionPrompt";
import { Button, Callout, Dialog, SectionLabel, SettingRow, Toggle, VisuallyHidden } from "../ui";

export function MapDataWindow({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<MapDataInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    getMapData()
      .then((now) => alive.current && setInfo(now))
      .catch((e: unknown) => alive.current && setError(String(e)));
    return () => {
      alive.current = false;
    };
  }, []);

  // The wait starts when the switch is there to press, not when the window opened: reading what is here
  // can take longer than the wait. A layout effect, so it starts in the commit that paints it.
  const shown = info !== null;
  const [armed, setArmed] = useState(false);
  useLayoutEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setArmed(true), PROMPT_GUARD_MS);
    return () => clearTimeout(t);
  }, [shown]);

  const cantClear = busy || !info?.keptBytes;

  // Focus starts at the top of the text. The trap would give it to Close, the only control there is until
  // the rest has been read, and in a small window that is below the edge.
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => text.current?.focus({ preventScroll: true }), []);

  async function change(what: () => Promise<MapDataInfo>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    let now: MapDataInfo | null;
    try {
      now = await what();
    } catch (e) {
      if (alive.current) setError(String(e));
      // Turning it off takes effect also when it couldn't be saved, so what is true now is asked for.
      now = await getMapData().catch(() => null);
    }
    if (!alive.current) return;
    if (now) setInfo(now);
    setBusy(false);
  }

  return (
    <Dialog
      open
      title="Map data"
      helpId="map-data"
      onClose={onClose}
      widthClassName="max-w-lg"
      footer={
        <Button variant="tertiary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div ref={text} tabIndex={-1} className="mt-3 space-y-5 focus:outline-none">
        {error && <Callout size="md">{error}</Callout>}
        {info === null ? (
          !error && <p className="text-sm text-ink4">Looking at what is here…</p>
        ) : (
          <>
            <section>
              <SettingRow
                label="Stream the map"
                emphasis="strong"
                spacing="none"
                description="PM asks OpenFreeMap for each part of the map you look at. OpenFreeMap, and Cloudflare, which carries its traffic, can see your internet address and which parts you ask for. OpenFreeMap says its access logs keep neither, but its error log may."
              >
                {(a11y) => (
                  <Toggle
                    {...a11y}
                    checked={info.streaming}
                    busy={busy || (!info.streaming && !armed)}
                    onChange={(on) => void change(() => setMapStreaming(on))}
                  />
                )}
              </SettingRow>
              <p className="mt-2 text-xs text-ink3">
                {info.streaming
                  ? "On, on this computer only. Turn it off and PM stops asking at once."
                  : "While this is off, PM asks nobody for any of the map."}
              </p>
            </section>

            <section>
              <SectionLabel as="h3">Kept on this computer</SectionLabel>
              <div className="mt-2 flex items-start justify-between gap-4">
                <p className="text-xs text-ink3">
                  PM keeps what it fetched for {info.keptDays} days, encrypted, so it needn&apos;t
                  ask for the same part again. It takes up {formatBytes(info.keptCapBytes)} at most
                  and is never in a backup. Turning streaming off doesn&apos;t delete it. Clear
                  does.
                </p>
                <div className="flex shrink-0 items-center gap-3">
                  <span role="status" className="font-mono text-xs text-ink3">
                    <VisuallyHidden>Kept: </VisuallyHidden>
                    <span data-testid="map-kept">
                      {info.keptBytes > 0 ? formatBytes(info.keptBytes) : "Nothing"}
                    </span>
                  </span>
                  {/* `aria-disabled`, so the press that clears it all keeps its focus. */}
                  <Button
                    variant="secondary"
                    aria-disabled={cantClear || undefined}
                    className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                    onClick={() => {
                      if (!cantClear) void change(clearMapData);
                    }}
                  >
                    Clear
                  </Button>
                </div>
              </div>
            </section>

            <p className="text-xs text-ink4">Map data: {info.credit}</p>
          </>
        )}
      </div>
    </Dialog>
  );
}
