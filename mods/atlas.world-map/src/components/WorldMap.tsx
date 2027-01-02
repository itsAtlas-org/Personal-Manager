// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: the map, the list of people beside it when they are shown, and on the map PM's own buttons, the
// first choice, the card of a pin, one line about what is missing, and the credit. What stands on the map
// stands in one column that is filled from the bottom, the credit first, and nothing in it lies over anything
// else: in a window too small for all of them the buttons, the choice, the card and the list give way and
// scroll, and the credit is the last to go.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button, cn } from "../../../../src/kit";
import type { FrameThemeStore } from "../frame/theme";
import { noticeFor, whyNobody, type Notice } from "../lib/notice";
import { findSpot, type Spot } from "../lib/people";
import { TOWN_ZOOM, type OwnPlace } from "../lib/pm";
import type { SavedPlace } from "../lib/saved";
import { downloaded, isUndecided, mustChoose, type MapStore } from "../lib/store";
import type { MapEngine, StartEngine } from "../map/engine";
import { onMap, townBounds, zoomToSaved, zoomToward } from "../map/view";
import { Choices } from "./Choices";
import { Passing, useWish } from "./keyboard";
import { MapButtons } from "./MapButtons";
import { PeoplePanel, type Unplaced } from "./PeoplePanel";
import { GroupCard, PlaceCard } from "./PlaceCard";
import { OwnCard, SavedCard } from "./SavedCard";
import { SavedDialog } from "./SavedDialog";
import { useCard, type Card } from "./useCard";
import { useIsWide } from "./useIsWide";
import { useMapEngine, useMapState } from "./useMapEngine";
import { say } from "../../../../src/kit/lib/words";

function NoticeLine({
  notice,
  isListOpen,
  engine,
  onAct,
}: {
  notice: Notice | null;
  isListOpen: boolean;
  engine: () => MapEngine | null;
  onAct: () => void;
}) {
  // The line's place is always there: a screen reader reads out what appears in it. What the list says too is
  // there for that alone, and stays the same line when the list comes or goes, so that it isn't read out again.
  return (
    <div role="status" className="relative min-w-0">
      {notice && (
        <div
          className={
            isListOpen && notice.isInList
              ? "sr-only"
              : "wm-panel pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-sm)] border border-border2 bg-panel px-3 py-1.5 text-sm text-ink2"
          }
        >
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

function Credit({
  map,
  places,
  hasTowns,
}: {
  map: string | null;
  places: string | null;
  /** The person's hotspots are on the map, by the names Travel gives the towns. */
  hasTowns: boolean;
}) {
  return (
    <p
      data-help="world-map-credit"
      className="wm-credit pointer-events-auto ml-auto max-w-full break-words rounded-[var(--radius-sm)] bg-panel px-2 py-0.5 text-right text-xs text-ink2"
    >
      {/* Someone else's words: kept in their own direction, apart from ours. */}
      {map !== null && <bdi>{map}</bdi>}
      {map !== null && " · "}
      {places !== null && <bdi>{places}</bdi>}
      {hasTowns
        ? say("{x}Hotspots' towns: GeoNames, CC BY 4.0 · Outline: Natural Earth", {
            x: places !== null && " · ",
          })
        : say("{x}Outline: Natural Earth", { x: places !== null && " · " })}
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
      className="wm-panel pm-scrollbars pointer-events-auto max-h-full w-full max-w-md overflow-y-auto rounded-[var(--radius)] border border-border2 bg-panel p-4"
    >
      <h2 className="pm-h2 font-head text-lg text-ink">
        {wasLost ? say("The map lost its picture") : say("The map can't be drawn")}
      </h2>
      <p className="mb-3 mt-1 text-sm leading-relaxed text-ink2">
        {/* New each time, so that a screen reader reads it out each time. */}
        {!wasLost && failures > 0 && <span key={failures}>{say("That didn't work.")} </span>}
        {wasLost
          ? say(
              "Your computer took back the graphics the map is drawn with. That can happen after it sleeps.",
            )
          : say(
              "The map needs your computer's graphics (WebGL 2), and PM can't use them right now. Closing other heavy apps or starting PM again can help.",
            )}
      </p>
      <Button onClick={onRetry}>{wasLost ? say("Draw it again") : say("Try again")}</Button>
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
  const { status, statusProblem, hasPieces, spots, hidden, showPeople, asked } = state;
  const { saved, showSaved, savedList } = state;
  const look = useSyncExternalStore(theme.subscribe, theme.snapshot);
  const isWide = useIsWide(look?.textScale ?? 1);

  const listed = useMemo(
    () => spots?.filter(({ group }) => !hidden.includes(group)) ?? null,
    [spots, hidden],
  );
  const placed = useMemo(() => listed?.filter(({ position }) => position !== null) ?? [], [listed]);
  const { card: open, wish: cardWish, press, openSpot, turnTo, close } = useCard(placed);
  /** The person hid the list or asked for it; until then it is there where there is room for it. */
  const [listChoice, setListChoice] = useState<boolean | null>(null);
  // Where there is room for it, it is there by itself. What was asked for in a narrow window ends there, or the
  // list would lie over the map again as soon as the window is made narrow.
  if (isWide && listChoice === true) setListChoice(null);
  const listWish = useWish();
  const rowWish = useWish();
  const isListOpen = showPeople && (listChoice ?? isWide);
  // Without room beside the map, the list has the page to itself but for the credit.
  const isListOver = isListOpen && !isWide;
  const card = isListOver ? null : open;

  /** The number of the saved place that was pressed or picked. */
  const [pickedSaved, setPickedSaved] = useState<number | null>(null);
  const savedWish = useWish();
  const [isSavedOpen, setIsSavedOpen] = useState(false);
  const one = pickedSaved === null || !showSaved || card || isListOver ? null : saved[pickedSaved];
  const savedCard = one && (savedList === null || one.list === savedList) ? one : null;

  /** The one of their own places that was pressed, by its id: the list may change while its card is open. */
  const [pickedOwn, setPickedOwn] = useState<string | null>(null);
  const ownCard =
    card || savedCard || isListOver
      ? null
      : (state.own?.find(({ id }) => id === pickedOwn) ?? null);

  const { holder, engine, picture, isFurthest, failures, drawAgain, pins, step } = useMapEngine(
    store,
    theme,
    startEngine,
    {
      spots: placed,
      chosen: card?.spot?.n ?? card?.members[0].n ?? null,
      chosenSaved: savedCard && pickedSaved,
      onPickedSaved: setPickedSaved,
      chosenOwn: ownCard && (state.own?.indexOf(ownCard) ?? null),
      onPickedOwn: (n) => setPickedOwn(n === null ? null : (state.own?.[n]?.id ?? null)),
      onPicked: (members) => {
        store.doneAsking();
        press(members);
      },
    },
  );
  const notice = noticeFor(state, isListOpen);
  const isChoosing = mustChoose(state);
  // Whether there is a choice to make isn't known before PM has looked for what it kept.
  const isSettled = status !== null && !(isUndecided(status) && hasPieces === null);
  const isDrawn = picture === "drawn";

  /** The part of the world in view. While PM holds streets back for the people on it, a whole town of it: the
   *  map service sees which area is downloaded, and one drawn closely round a home says whose. */
  const areaHere = () => {
    const bounds = engine()?.bounds();
    return bounds && store.isTownOnly ? townBounds(bounds) : bounds;
  };
  const openHere = () => void store.openWindow(areaHere());
  const openPlain = () => void store.openWindow();
  const act = () => {
    if (notice?.action?.does === "retry") store.retry();
    else if (notice?.action?.does === "leave") store.leaveArea();
    else if (notice?.action?.does === "area") openHere();
    else openPlain();
  };
  const openPerson = ({ person }: Spot) => void store.openPerson(person);

  /** Nothing private is on the map a moment from now, and PM streams streets again: so the map leaves them. */
  const leaveStreets = () => {
    const map = engine();
    // It may be on its way to somebody.
    map?.stop();
    if (!store.isHeldBack(map?.bounds())) return;
    if (map) map.backTo(TOWN_ZOOM);
    store.leaveStreets();
  };
  const onShowPeople = (showPeople: boolean) => {
    if (store.endsPrivate({ showPeople })) leaveStreets();
    else if (!showPeople) engine()?.stop();
    store.setShowPeople(showPeople);
  };
  const onShowTravels = (change: { showRoutes?: boolean; showSpots?: boolean }) => {
    if (store.endsPrivate(change)) leaveStreets();
    store.setShowTravels(change);
  };

  const onShowOwn = (showOwn: boolean) => {
    if (store.endsPrivate({ showOwn })) leaveStreets();
    setPickedOwn(null);
    store.setShowOwn(showOwn);
  };

  const showList = () => {
    listWish.make();
    setListChoice(true);
  };

  const goTo = useCallback(
    ({ position }: Spot) => {
      if (!position) return;
      const { lon: lng, lat } = position;
      engine()?.goTo({ lng, lat: onMap(lat), zoom: zoomToward(position, status, hasPieces) });
    },
    [engine, status, hasPieces],
  );
  const goToSaved = (place: SavedPlace) => {
    const zoom = zoomToSaved(place, status, hasPieces);
    engine()?.goTo({ lng: place.lon, lat: onMap(place.lat), zoom });
  };
  const goToOwn = ({ at: [lon, lat], exact }: OwnPlace) => {
    const precision = exact === "spot" ? "building" : exact;
    const zoom = zoomToward({ lon, lat, precision }, status, hasPieces);
    engine()?.goTo({ lng: lon, lat: onMap(lat), zoom });
  };
  const pickSaved = (n: number) => {
    setIsSavedOpen(false);
    // One of another list than the one that is shown.
    if (savedList !== null && saved[n].list !== savedList) store.setSavedList(null);
    if (!showSaved) store.setShowSaved(true);
    press(null);
    savedWish.make();
    setPickedSaved(n);
    goToSaved(saved[n]);
  };
  /** To where the group comes apart, or as near to that as the map goes by itself to its middle and to each of
   *  those in it. */
  const goToGroup = (members: readonly Spot[]) => {
    const pin = pins.of(members[0].n, step);
    if (!pin) return;
    const { lng, lat } = pin;
    const places = [{ lon: lng, lat }, ...members.flatMap(({ position }) => position ?? [])];
    const most = Math.min(
      ...places.map((at) => zoomToward({ ...at, precision: "building" }, status, hasPieces)),
    );
    const zoom = pins.apart(
      members.map(({ n }) => n),
      step,
      most,
    );
    engine()?.goTo({ lng, lat, zoom });
  };
  const show = useCallback(
    (spot: Spot, row?: Element | null) => {
      setPickedSaved(null);
      setPickedOwn(null);
      openSpot(spot, row);
      goTo(spot);
      // Over the map the list has done its work; beside it, it stays.
      if (!isWide) setListChoice(null);
    },
    [openSpot, goTo, isWide],
  );

  // "Show on map" was pressed on somebody's record in PM. With a pin, its card opens and the map goes there: that
  // waits until it is known how close it may go. Without one, the list opens on it, with what would help: when
  // that has come, the pin is still what was asked for.
  const askedSpot = asked && spots ? findSpot(spots, asked) : undefined;
  const canGo = isSettled || !isDrawn || statusProblem !== null;
  /** The press that the list was opened for. The wish for the keyboard stands before the row does. */
  const [listedFor, setListedFor] = useState(0);
  useEffect(() => {
    if (!asked || !askedSpot) return;
    if (askedSpot.position) {
      if (!canGo) return;
      store.doneAsking();
      show(askedSpot);
    } else if (listedFor !== asked.press) {
      press(null);
      rowWish.make();
      setListedFor(asked.press);
      setListChoice(true);
    }
  }, [store, asked, askedSpot, listedFor, canGo, show, press, rowWish]);
  const unplaced: Unplaced | null =
    asked && askedSpot && listedFor === asked.press
      ? { press: asked.press, spot: askedSpot, wish: rowWish }
      : null;
  const hideList = () => {
    store.doneAsking();
    setListChoice(isWide ? false : null);
  };

  const list = isListOpen && (
    <PeoplePanel
      spots={listed}
      placed={placed}
      asked={unplaced}
      whyNobody={whyNobody(state)}
      isShown={(kind) => !hidden.includes(kind)}
      wish={listWish}
      engine={engine}
      chosen={card?.spot?.n ?? null}
      onPick={(spot) => {
        store.doneAsking();
        show(spot, document.activeElement);
      }}
      onShowKind={(kind, on) => store.setKindShown(kind, on)}
      onOpenCountry={(country) => void store.openCountry(country)}
      onOpenPerson={openPerson}
      onHide={hideList}
    />
  );
  const cardOf = ({ members, spot, after }: Card) =>
    spot ? (
      <PlaceCard
        spot={spot}
        wish={cardWish}
        engine={engine}
        onGo={isDrawn ? () => goTo(spot) : undefined}
        onOpenPerson={() => openPerson(spot)}
        onBack={members.length > 1 ? () => turnTo(null) : undefined}
        onClose={close}
      />
    ) : (
      <GroupCard
        spots={members}
        after={after}
        wish={cardWish}
        engine={engine}
        onPick={({ n }) => turnTo(n)}
        onGo={isDrawn ? () => goToGroup(members) : undefined}
        onClose={close}
      />
    );

  return (
    <>
      <main
        aria-label={say("World Map")}
        className="flex h-full overflow-hidden bg-bg"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          if (card) close();
          else if (savedCard) setPickedSaved(null);
          else if (ownCard) setPickedOwn(null);
          else if (isListOver) hideList();
        }}
      >
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <div ref={holder} data-help="world-map-move" className="absolute inset-0" />
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-end overflow-hidden">
            {!isListOver && (
              <MapButtons
                state={state}
                store={store}
                engine={engine}
                hasMap={isSettled && !isChoosing}
                hasEdges={status !== null && downloaded(status).length > 0}
                isDrawn={isDrawn}
                isFurthest={isFurthest}
                onOpenPlain={openPlain}
                onOpenHere={openHere}
                onShowPeople={onShowPeople}
                onShowTravels={onShowTravels}
                onShowOwn={onShowOwn}
                onOpenSaved={() => setIsSavedOpen(true)}
                onShowList={showPeople && !isListOpen ? showList : undefined}
              />
            )}
            <div className="flex min-h-0 flex-1 items-center justify-center px-2">
              {isListOver ? (
                <Passing key="list" engine={engine}>
                  <div className="wm-panel pointer-events-auto mt-2 min-h-0 w-full self-stretch rounded-[var(--radius)] border border-border2 bg-panel">
                    {list}
                  </div>
                </Passing>
              ) : !isDrawn ? (
                <Passing key="picture" engine={engine}>
                  <NoPicture wasLost={picture === "lost"} failures={failures} onRetry={drawAgain} />
                </Passing>
              ) : (
                isChoosing &&
                !card &&
                !savedCard &&
                !ownCard && (
                  <Passing key="choice" engine={engine}>
                    <Choices
                      onStream={() => {
                        store.leaveArea();
                        openPlain();
                      }}
                      onDownload={() => store.wantArea(areaHere())}
                      onBoth={() => store.wantBoth()}
                    />
                  </Passing>
                )
              )}
            </div>
            {card && (
              <Passing key={card.spot?.n ?? `group ${card.opening}`} engine={engine}>
                {/* A group's list may be of any length: it leaves room for the buttons, and for the map. */}
                <div className={cn("flex min-h-0 shrink px-2 pt-2", !card.spot && "max-h-[60%]")}>
                  {cardOf(card)}
                </div>
              </Passing>
            )}
            {savedCard && (
              <Passing key={`saved ${pickedSaved}`} engine={engine}>
                <div className="flex min-h-0 shrink px-2 pt-2">
                  <SavedCard
                    place={savedCard}
                    wish={savedWish}
                    engine={engine}
                    onGo={isDrawn ? () => goToSaved(savedCard) : undefined}
                    onClose={() => setPickedSaved(null)}
                  />
                </div>
              </Passing>
            )}
            {ownCard && (
              <Passing key={`own ${ownCard.id}`} engine={engine}>
                <div className="flex min-h-0 shrink px-2 pt-2">
                  <OwnCard
                    place={ownCard}
                    wish={savedWish}
                    engine={engine}
                    onGo={isDrawn ? () => goToOwn(ownCard) : undefined}
                    onClose={() => setPickedOwn(null)}
                  />
                </div>
              </Passing>
            )}
            <div className="flex shrink-0 flex-wrap items-end gap-2 p-2">
              <NoticeLine notice={notice} isListOpen={isListOpen} engine={engine} onAct={act} />
              <Credit
                map={status?.attribution ?? null}
                places={showPeople ? (status?.placesAttribution ?? null) : null}
                hasTowns={state.showSpots && state.travels !== null}
              />
            </div>
          </div>
        </div>
        {list && isWide && (
          <Passing engine={engine}>
            <div className="wm-side w-72 shrink-0 border-l border-border2 bg-panel">{list}</div>
          </Passing>
        )}
      </main>
      {/* Beside the page and not in it: a key pressed in the window is none of the page's. */}
      {isSavedOpen && (
        <SavedDialog
          store={store}
          places={saved}
          onPick={pickSaved}
          onClose={() => setIsSavedOpen(false)}
        />
      )}
    </>
  );
}
