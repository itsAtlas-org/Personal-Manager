// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own "Map data" window (#1269): whether PM streams the map and how near while people are on it, the
// areas the person downloaded (`AreaList.tsx`) and the folder they go to (`AreaFolder.tsx`), the lists that
// place an address (`PlaceLists.tsx`), and what else it keeps of the map here. The areas always stand before
// the lists, each under its own heading, since the lists are no map. A map mod can ask for it, on an area, on
// a country or on neither (`ui.openMapData`, through ModPageHooksHost), and Settings → Storage opens it. It
// is the only place that turns streaming on or downloads anything: a mod can't, and nothing else does it for
// the person.
//
// Both tell a website which part of the map someone looks at, so who hears that is said beside each and
// never folded away. What the window says of the kept parts holds with the switch on or off.
//
// A mod chooses when this window appears, so a press that would ask the network, or let a map of people go
// nearer, does nothing until its button has been on screen for a moment (`useHold`). Turning streaming off
// and stopping a download never wait.

import { useEffect, useRef, useState } from "react";

import { formatBytes } from "../../lib/format";
import {
  chooseMapFolder,
  clearMapData,
  deleteMapArea,
  downloadMapArea,
  downloadNextMapPart,
  getMapData,
  keepMapAreaHere,
  openMapFolder,
  setMapStreaming,
  setMapTownLevel,
  sizeMapArea,
  stopMapDownload,
  useOwnMapFolder as keepInOwnFolder,
} from "../../lib/ipc";
import type { MapAreaSize, MapDataInfo } from "../../lib/types";
import type { AreaRequest } from "../mods/modPageHooks";
import { Button, Callout, Dialog, SectionLabel, SettingRow, Toggle, VisuallyHidden } from "../ui";
import { AreaFolder } from "./AreaFolder";
import { AreaList } from "./AreaList";
import { AREA_IS, isBeingPlaced, LIST_UNREAD } from "./areaWords";
import { DownloadArea } from "./DownloadArea";
import { PlaceLists } from "./PlaceLists";
import { useHold } from "./useHold";
import { say } from "../../kit/lib/words";

/** How often the window looks again while an area or a list comes in. */
export const LOOK_EVERY_MS = 1000;

/** Which part of the window something went wrong in, for the words to stand there. */
type Part = "window" | "stream" | "town" | "download" | "areas" | "folder" | "kept";

export function MapDataWindow({
  area,
  country,
  onClose,
}: {
  area?: AreaRequest;
  /** It was opened for the postcodes, from somebody in this country (its two capitals). */
  country?: string;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<MapDataInfo | null>(null);
  // What the area asked for would come to. The form is there while there are sizes to choose from.
  const [sizes, setSizes] = useState<MapAreaSize[] | null>(null);
  const [begun, setBegun] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<{ part: Part; words: string } | null>(null);
  const alive = useRef(true);
  // Goes up with each thing the person does here, so a look that was under way doesn't undo it on screen.
  const turn = useRef(0);

  // The area is the one the window opened on: it is for one area as long as it is open.
  const [asked] = useState(area);
  useEffect(() => {
    alive.current = true;
    // Together, so that everything there is to press comes at once and nothing moves under the pointer.
    Promise.all([getMapData(), asked ? sizeMapArea(asked.bounds) : null])
      .then(([now, comesTo]) => {
        if (!alive.current) return;
        setInfo(now);
        setSizes(comesTo);
      })
      .catch((e: unknown) => {
        if (alive.current) setWrong({ part: "window", words: String(e) });
      });
    return () => {
      alive.current = false;
    };
  }, [asked]);

  const held = useHold(info !== null);

  const running = info?.areas.find((a) => a.state === "downloading");
  const downloading = running !== undefined;
  // PM gives a folder two seconds, and a drive that slept needs more: what the row says then isn't so for long.
  const unanswered = info?.areas.some((a) => a.place === "unreadable") ?? false;
  const listsCome = (info?.listsComing.length ?? 0) > 0;
  // One can wait for a download that isn't on the list any more.
  const waiting = info?.areas.some((a) => a.state === "waiting") ?? false;
  const following = downloading || waiting || unanswered || listsCome;
  useEffect(() => {
    if (!following) return;
    let over = false;
    let next: ReturnType<typeof setTimeout>;
    async function look() {
      const at = turn.current;
      const now = await getMapData().catch(() => null);
      if (over) return;
      if (now && at === turn.current) setInfo(now);
      next = setTimeout(() => void look(), LOOK_EVERY_MS);
    }
    next = setTimeout(() => void look(), LOOK_EVERY_MS);
    return () => {
      over = true;
      clearTimeout(next);
    };
  }, [following]);

  // The person was elsewhere, maybe to connect a drive or to move a file, and what the window says of the
  // areas has to be true before they act on it.
  useEffect(() => {
    let over = false;
    async function look() {
      const at = turn.current;
      const now = await getMapData().catch(() => null);
      if (now && !over && at === turn.current) setInfo(now);
    }
    const back = () => void look();
    window.addEventListener("focus", back);
    return () => {
      over = true;
      window.removeEventListener("focus", back);
    };
  }, []);

  // Focus starts at the top of the text. The trap would give it to Close, the only control there is until
  // the rest has been read, and in a small window that is below the edge.
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => text.current?.focus({ preventScroll: true }), []);
  // Opened on a country, the window begins at the lists, once they are there and unless the person has gone
  // somewhere in it already.
  const listSection = useRef<HTMLElement>(null);
  const isRead = info !== null;
  useEffect(() => {
    if (!isRead || country === undefined || document.activeElement !== text.current) return;
    listSection.current?.focus({ preventScroll: true });
    listSection.current?.scrollIntoView?.({ block: "start" });
  }, [isRead, country]);

  /** Do one thing at a time. Resolves how things stand after it, or null if it didn't work. */
  async function change(part: Part, what: () => Promise<MapDataInfo>): Promise<MapDataInfo | null> {
    if (busy) return null;
    setBusy(true);
    setWrong(null);
    turn.current += 1;
    let now: MapDataInfo | null;
    let done = true;
    try {
      now = await what();
    } catch (e) {
      done = false;
      if (alive.current) setWrong({ part, words: String(e) });
      // Turning it off takes effect also when it couldn't be saved, so what is true now is asked for.
      now = await getMapData().catch(() => null);
    }
    turn.current += 1;
    if (!alive.current) return null;
    if (now) setInfo(now);
    setBusy(false);
    return done ? now : null;
  }

  const wentWrong = (part: Part) =>
    wrong?.part === part && (
      <Callout size="md" className="mt-2">
        {wrong.words}
      </Callout>
    );

  const cantClear = busy || !info?.keptBytes;

  const stream = info && (
    <section>
      <SettingRow
        label={say("Stream the map")}
        emphasis="strong"
        spacing="none"
        description={say(
          "PM asks OpenFreeMap for each part of the map you look at. OpenFreeMap, and Cloudflare, which carries its traffic, can see your internet address and which parts you ask for. OpenFreeMap says its access logs keep neither, but its error log may.",
        )}
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={info.streaming}
            busy={busy || (!info.streaming && held)}
            onChange={(on) => void change("stream", () => setMapStreaming(on))}
          />
        )}
      </SettingRow>
      <p className="mt-2 text-xs text-ink3">
        {info.streaming
          ? say(
              "On, on this computer only. Turn it off and PM stops asking for what you look at, at once.",
            )
          : say(
              "While this is off, PM asks nobody for the map you look at. It asks only for what you choose to download.",
            )}
        {/* Whichever way the switch stands: it has no say over a download. One that only has to be put in its
            place asks nobody. */}
        {running && !isBeingPlaced(running)
          ? ` ${say("An area is being downloaded now, and that goes on until it's done or you stop it.")}`
          : ""}
      </p>
      {wentWrong("stream")}
      <div className="mt-4">
        <SettingRow
          label={say("Show people and your places at town level only while streaming")}
          spacing="none"
          description={say(
            "Going close to a home on the map would tell OpenFreeMap roughly where that is. While a map shows your people or where you've been, PM fetches nothing closer than a town for it, also when you open it again. An area you downloaded still shows its streets.",
          )}
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={info.townLevel}
              busy={busy || (info.townLevel && held)}
              onChange={(on) => void change("town", () => setMapTownLevel(on))}
            />
          )}
        </SettingRow>
        {wentWrong("town")}
      </div>
    </section>
  );

  const lists = info && (
    <PlaceLists
      info={info}
      section={listSection}
      onLists={(now) => {
        turn.current += 1;
        // The lists and nothing else: a switch may have been turned since this was asked for.
        const { lists, listsToGet, listsComing, listsMissed } = now;
        setInfo((was) => was && { ...was, lists, listsToGet, listsComing, listsMissed });
      }}
    />
  );

  const form = info && asked && sizes && (
    <DownloadArea
      area={asked}
      nearPeople={asked.showsPeople === true && info.townLevel}
      sizes={sizes}
      folder={info.folderIsOwn ? null : info.folder}
      busy={busy}
      downloading={downloading}
      wentWrong={wentWrong("download")}
      onDownload={(name, maxZoom) =>
        void change("download", () => downloadMapArea(name, asked.bounds, maxZoom)).then((now) => {
          if (!now) return;
          setSizes(null);
          setBegun(now.areas[0]?.id ?? null);
        })
      }
    />
  );

  const listed =
    info &&
    (info.areas.length > 0 ? (
      <AreaList
        areas={info.areas}
        asking={!!form}
        busy={busy}
        focusOn={begun}
        wentWrong={wentWrong("areas")}
        onNext={(id) => void change("areas", () => downloadNextMapPart(id))}
        onStop={(id) => void change("areas", () => stopMapDownload(id))}
        onKeepHere={(id, shown) => void change("areas", () => keepMapAreaHere(id, shown))}
        onLook={async () => (await change("areas", getMapData))?.areas ?? null}
        onDelete={async (id, shown) => void (await change("areas", () => deleteMapArea(id, shown)))}
      />
    ) : (
      !form && (
        <section>
          <SectionLabel as="h3">{say("Map areas")}</SectionLabel>
          <p className="mt-2 text-xs text-ink3">
            {!info?.listUnread
              ? say(
                  "None yet. {areais} To get one, go close to the place on the map and press Download there.",
                  { areais: AREA_IS },
                )
              : say(
                  "{areais} To get one, go close to the place on the map and press Download there.",
                  { areais: AREA_IS },
                )}
          </p>
        </section>
      )
    ));

  const areas = info && (
    <>
      {listed}
      {info.listUnread && <p className="text-xs text-ink3">{LIST_UNREAD}</p>}
      <div>
        <AreaFolder
          info={info}
          busy={busy}
          onOpen={() =>
            void change("folder", async () => {
              await openMapFolder();
              return getMapData();
            })
          }
          // Closing the system's window without a folder changes nothing.
          onChoose={() =>
            void change("folder", async () => (await chooseMapFolder()) ?? getMapData())
          }
          onOwn={() => void change("folder", keepInOwnFolder)}
        />
        {wentWrong("folder")}
      </div>
    </>
  );

  return (
    <Dialog
      open
      title={say("Map data")}
      helpId="map-data"
      onClose={onClose}
      widthClassName="max-w-lg"
      footer={
        <Button variant="tertiary" onClick={onClose}>
          {say("Close")}
        </Button>
      }
    >
      <div ref={text} tabIndex={-1} className="mt-3 space-y-6 focus:outline-none">
        {wentWrong("window")}
        {info === null ? (
          !wrong && <p className="text-sm text-ink4">{say("Looking at what is here…")}</p>
        ) : (
          <>
            {/* What the person came for stands before the switch, and the areas before the lists. */}
            {asked ? (
              <>
                {form}
                {areas}
                {stream}
                {lists}
              </>
            ) : country !== undefined ? (
              <>
                {areas}
                {lists}
                {stream}
              </>
            ) : (
              <>
                {stream}
                {areas}
                {lists}
              </>
            )}

            <section>
              <SectionLabel as="h3">{say("Kept on this computer")}</SectionLabel>
              <div className="mt-2 flex items-start justify-between gap-4">
                <p className="text-xs text-ink3">
                  {say(
                    "PM keeps what it fetched while you looked for {keptDays} days, encrypted, so it needn't ask for the same part again. It takes up {keptCapBytes} at most and is never in a backup. Turning streaming off doesn't delete it. Clear does, and leaves the areas you downloaded.",
                    { keptDays: info.keptDays, keptCapBytes: formatBytes(info.keptCapBytes) },
                  )}
                </p>
                <div className="flex shrink-0 items-center gap-3">
                  <span role="status" className="font-num text-xs text-ink3">
                    <VisuallyHidden>{say("Kept:")} </VisuallyHidden>
                    <span data-testid="map-kept">
                      {info.keptBytes > 0 ? formatBytes(info.keptBytes) : say("Nothing")}
                    </span>
                  </span>
                  {/* `aria-disabled`, so the press that clears it all keeps its focus. */}
                  <Button
                    variant="secondary"
                    aria-disabled={cantClear || undefined}
                    className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                    onClick={() => {
                      if (!cantClear) void change("kept", clearMapData);
                    }}
                  >
                    {say("Clear")}
                  </Button>
                </div>
              </div>
              {wentWrong("kept")}
            </section>

            <p className="text-xs text-ink4">
              {say("Map data: {credit}", { credit: info.credit })}
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}
