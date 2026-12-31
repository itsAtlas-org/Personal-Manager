// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Download this area" in PM's "Map data" window (#1269). The area is the one the map showed, or none; its
// name, how near it goes and where it is kept are the person's to choose here, and nothing is asked of
// anyone until they press Download. That press is a yes of its own: it needs no streaming switch and turns
// none on. Who hears it, and what a folder of their own gives away, are said beside the choices and never
// folded away.

import { useRef, useState, type ReactNode } from "react";

import { chooseMapFolder } from "../../lib/ipc";
import type { MapAreaSize, MapAreaZoom } from "../../lib/types";
import type { AreaRequest } from "../mods/modPageHooks";
import { Button, Callout, Field, Input, RadioChoice, SectionLabel } from "../ui";
import { areaPlace, sizeWords } from "./areaWords";
import { FocusHeir } from "./FocusHeir";
import { useHold } from "./useHold";
import { say } from "../../kit/lib/words";

/** The most characters a name has (Rust `areas::NAME_MAX_CHARS`). */
const NAME_MAX = 60;

const DETAIL: Record<MapAreaZoom, string> = {
  14: say("Streets and buildings"),
  13: say("Streets"),
};

export function DownloadArea({
  area,
  nearPeople,
  sizes,
  busy,
  downloading,
  wentWrong,
  onDownload,
}: {
  area: AreaRequest;
  /** The mod that asked shows people, and PM holds streets back from it for that. */
  nearPeople: boolean;
  /** What it would come to, for each way to do it, the nearest first. */
  sizes: MapAreaSize[];
  /** Something the window asked for is on its way. */
  busy: boolean;
  /** Another area is being downloaded, so this one would wait for it. */
  downloading: boolean;
  /** Why the last press on Download didn't begin one. */
  wentWrong: ReactNode;
  onDownload: (name: string, maxZoom: MapAreaZoom, elsewhere: boolean) => void;
}) {
  const held = useHold(true);
  const [name, setName] = useState(area.name ?? "");
  const [chosen, setChosen] = useState<MapAreaZoom | null>(
    () => sizes.find((size) => !size.tooLarge)?.maxZoom ?? null,
  );
  // The folder as PM's backend named it. Only shown: the backend keeps the one the person chose.
  const [folder, setFolder] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);

  async function choose() {
    if (choosing) return;
    setChoosing(true);
    setFolderError(null);
    try {
      const picked = await chooseMapFolder();
      if (picked !== null) setFolder(picked);
    } catch (e) {
      setFolderError(String(e));
    }
    setChoosing(false);
  }

  const cantStart = held || busy || choosing || chosen === null;

  return (
    <section>
      <SectionLabel as="h3">{say("Download this area")}</SectionLabel>
      <p className="mt-2 text-sm text-ink2">
        {chosen === null
          ? say(
              "A download keeps a part of the map on this computer, so you can look at it without the internet.",
            )
          : say(
              "This keeps the part of the map you were looking at on this computer, so you can look at it without the internet. Nothing is downloaded until you press Download.",
            )}
      </p>
      <p className="mt-2 text-sm text-ink2">{areaPlace(area.bounds)}</p>
      {chosen === null ? (
        <p className="mt-1 text-sm text-ink3">
          {say("That's too large for one download. Zoom in on the map, and ask again there.")}
        </p>
      ) : (
        <div className="mt-3 space-y-4">
          <Field label={say("Name")}>
            {(a11y) => (
              <Input
                {...a11y}
                value={name}
                maxLength={NAME_MAX}
                placeholder={say("Map area")}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>

          <fieldset>
            <legend className="text-sm text-ink2">{say("How close you can look")}</legend>
            {sizes.map((size) => (
              <RadioChoice
                key={size.maxZoom}
                name="map-area-detail"
                value={String(size.maxZoom)}
                current={String(chosen)}
                onSelect={() => setChosen(size.maxZoom)}
                label={DETAIL[size.maxZoom]}
                detail={sizeWords(size)}
                disabled={size.tooLarge}
              />
            ))}
            <p className="mt-1 px-2 text-xs text-ink3">
              {say("The size is a guess: more in a dense city, less in open country.")}
            </p>
          </fieldset>

          <div>
            <p className="text-sm text-ink2">{say("Where to keep it")}</p>
            {/* A status, so that choosing a folder and undoing that are both said. */}
            <p
              role="status"
              className="mt-0.5 break-words text-xs text-ink3"
              data-testid="map-area-folder"
            >
              {folder ?? say("In PM's own folder on this computer.")}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                ref={chooseButton}
                size="sm"
                variant="secondary"
                aria-disabled={choosing || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={() => void choose()}
              >
                {say("Keep it in…")}
              </Button>
              {folder !== null && (
                <FocusHeir heir={chooseButton}>
                  <Button size="sm" variant="tertiary" onClick={() => setFolder(null)}>
                    {say("Use PM's own folder")}
                  </Button>
                </FocusHeir>
              )}
            </div>
            <p className="mt-2 text-xs text-ink3">
              {say(
                "Anyone who can open a folder you choose can read the area there, and see which place interested you. PM moves it there once all of it is here.",
              )}
            </p>
            {folderError && (
              <Callout size="md" className="mt-2">
                {folderError}
              </Callout>
            )}
          </div>

          <div>
            <p className="text-xs text-ink3">
              {say(
                "PM asks OpenFreeMap for every square of this area. OpenFreeMap, and Cloudflare, which carries its traffic, can see your internet address and which area you ask for. With streaming off, looking at it afterwards asks nobody. With streaming on, PM still asks for what the area doesn't have.",
              )}
            </p>
            {nearPeople && (
              <p className="mt-2 text-xs text-ink3">
                {say(
                  "An area drawn closely round somebody's home tells OpenFreeMap roughly where that is. A whole town doesn't.",
                )}
              </p>
            )}
            <div className="mt-2 flex items-center gap-3">
              <Button
                variant="primary"
                aria-disabled={cantStart || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={() => {
                  if (!cantStart) onDownload(name, chosen, folder !== null);
                }}
              >
                {say("Download")}
              </Button>
              {downloading && (
                <span className="text-xs text-ink3">
                  {say("PM downloads one area at a time, so this one waits its turn.")}
                </span>
              )}
            </div>
            <p className="mt-2 text-xs text-ink3">
              {say(
                "After you press Download, you can close this window. The download goes on while PM is open.",
              )}
            </p>
            {wentWrong}
          </div>
        </div>
      )}
    </section>
  );
}
