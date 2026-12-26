// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: the map over all of it, and on the map PM's own buttons, the first choice, one line about
// what is missing, and the credit. They stand in one column that is filled from the bottom, the credit
// first, and nothing in it lies over anything else: in a window too small for all of them the buttons
// and the choice give way and scroll, and the credit is the last to go.

import { useId, type ReactNode } from "react";
import { Button, Toggle } from "../../../../src/kit";
import type { FrameThemeStore } from "../frame/theme";
import { noticeFor, type Notice } from "../lib/notice";
import { downloaded, isUndecided, mustChoose, type MapStore } from "../lib/store";
import type { MapEngine, StartEngine } from "../map/engine";
import { CLOSEST_ZOOM } from "../map/view";
import { Choices } from "./Choices";
import { MinusIcon, NorthIcon, PlusIcon } from "./icons";
import { Passing } from "./keyboard";
import { useMapEngine, useMapState } from "./useMapEngine";

/** A button at the end of its range says so, and keeps the keyboard where it is, as `disabled` wouldn't. */
const AT_END = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

/** A solid ground for a button that stands on the map. */
function OnMap({ children }: { children: ReactNode }) {
  return <div className="pointer-events-auto rounded-[var(--radius-sm)] bg-panel">{children}</div>;
}

function NoticeLine({
  notice,
  engine,
  onAct,
}: {
  notice: Notice | null;
  engine: () => MapEngine | null;
  onAct: () => void;
}) {
  // The line's place is always there: a screen reader reads out what appears in it.
  return (
    <div role="status" className="min-w-0">
      {notice && (
        <div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-sm)] border border-border2 bg-panel px-3 py-1.5 text-sm text-ink2">
          <span className="min-w-0 break-words">{notice.text}</span>
          {notice.action && (
            <Passing engine={engine}>
              <Button size="xs" onClick={onAct}>
                {notice.action.label}
              </Button>
            </Passing>
          )}
        </div>
      )}
    </div>
  );
}

function Credit({ text }: { text: string | null }) {
  return (
    <p
      data-help="world-map-credit"
      className="pointer-events-auto ml-auto max-w-full break-words rounded-[var(--radius-sm)] bg-panel px-2 py-0.5 text-right text-xs text-ink2"
    >
      {/* Someone else's words: kept in their own direction, apart from ours. */}
      {text !== null && <bdi>{text}</bdi>}
      {text !== null && " · "}
      Outline: Natural Earth
    </p>
  );
}

function NoPicture({
  wasLost,
  failures,
  onRetry,
}: {
  wasLost: boolean;
  /** How often in a row trying again was no use. */
  failures: number;
  onRetry: () => void;
}) {
  return (
    <section
      role="alert"
      className="pm-scrollbars pointer-events-auto max-h-full w-full max-w-md overflow-y-auto rounded-[var(--radius)] border border-border2 bg-panel p-4"
    >
      <h2 className="font-head text-lg text-ink">
        {wasLost ? "The map lost its picture" : "The map can't be drawn"}
      </h2>
      <p className="mb-3 mt-1 text-sm leading-relaxed text-ink2">
        {/* New each time, so that a screen reader reads it out each time. */}
        {!wasLost && failures > 0 && <span key={failures}>That didn't work. </span>}
        {wasLost
          ? "Your computer took back the graphics the map is drawn with. That can happen after it sleeps."
          : "The map needs your computer's graphics (WebGL 2), and PM can't use them right now. Closing other heavy apps or starting PM again can help."}
      </p>
      <Button onClick={onRetry}>{wasLost ? "Draw it again" : "Try again"}</Button>
    </section>
  );
}

export function WorldMap({
  store,
  theme,
  startEngine,
}: {
  store: MapStore;
  theme: FrameThemeStore;
  startEngine: StartEngine;
}) {
  const state = useMapState(store);
  const { holder, engine, picture, isFurthest, failures, drawAgain } = useMapEngine(
    store,
    theme,
    startEngine,
  );
  const switchId = useId();
  const { status } = state;
  const notice = noticeFor(state);
  const isChoosing = mustChoose(state);
  // Whether there is a choice to make isn't known before PM has looked for what it kept.
  const isSettled = status !== null && !(isUndecided(status) && state.hasPieces === null);
  const hasEdges = status !== null && downloaded(status).length > 0;

  const openHere = () => void store.openWindow(engine()?.bounds());
  const openPlain = () => void store.openWindow();
  const act = () => {
    if (notice?.action?.does === "retry") store.retry();
    else if (notice?.action?.does === "area") openHere();
    else openPlain();
  };

  return (
    <main aria-label="World Map" className="relative h-full overflow-hidden bg-bg">
      <div ref={holder} data-help="world-map-move" className="absolute inset-0" />
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-end overflow-hidden">
        <div className="pm-scrollbars flex min-h-0 items-start justify-between gap-2 overflow-y-auto p-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {isSettled && !isChoosing && (
              <Passing engine={engine}>
                <OnMap>
                  <Button size="sm" data-help="world-map-data" onClick={openPlain}>
                    Map data
                  </Button>
                </OnMap>
                <OnMap>
                  <Button size="sm" data-help="world-map-data" onClick={openHere}>
                    Download this area
                  </Button>
                </OnMap>
              </Passing>
            )}
            {hasEdges && (
              <Passing engine={engine}>
                <OnMap>
                  <div className="flex items-center gap-2 px-2 py-0.5 text-xs text-ink2">
                    <label id={`${switchId}-label`} htmlFor={switchId}>
                      Show downloaded areas
                    </label>
                    <Toggle
                      id={switchId}
                      aria-labelledby={`${switchId}-label`}
                      checked={state.showAreas}
                      onChange={(on) => store.setShowAreas(on)}
                    />
                  </div>
                </OnMap>
              </Passing>
            )}
          </div>
          {picture === "drawn" && (
            <div role="group" aria-label="Move the map" className="flex shrink-0 flex-col gap-1">
              <OnMap>
                <Button
                  size="sm"
                  aria-label="Closer"
                  aria-disabled={state.view.zoom >= CLOSEST_ZOOM || undefined}
                  className={AT_END}
                  onClick={() => engine()?.zoom(1)}
                >
                  <PlusIcon />
                </Button>
              </OnMap>
              <OnMap>
                <Button
                  size="sm"
                  aria-label="Further away"
                  aria-disabled={isFurthest || undefined}
                  className={AT_END}
                  onClick={() => engine()?.zoom(-1)}
                >
                  <MinusIcon />
                </Button>
              </OnMap>
              {state.view.bearing !== 0 && (
                <Passing engine={engine}>
                  <OnMap>
                    <Button
                      size="sm"
                      aria-label="Turn north up"
                      onClick={() => engine()?.faceNorth()}
                    >
                      <NorthIcon />
                    </Button>
                  </OnMap>
                </Passing>
              )}
            </div>
          )}
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center px-2">
          {picture !== "drawn" ? (
            <Passing key="picture" engine={engine}>
              <NoPicture wasLost={picture === "lost"} failures={failures} onRetry={drawAgain} />
            </Passing>
          ) : (
            isChoosing && (
              <Passing key="choice" engine={engine}>
                <Choices
                  onStream={openPlain}
                  onDownload={() => store.wantArea(engine()?.bounds())}
                />
              </Passing>
            )
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-end gap-2 p-2">
          <NoticeLine notice={notice} engine={engine} onAct={act} />
          <Credit text={status?.attribution ?? null} />
        </div>
      </div>
    </main>
  );
}
