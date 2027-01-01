// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Once, in Documents: some photos know where they were taken, and with the list of the world's towns PM can find
// them by the town (#1707). The list comes by the one press in PM's "Map data" window, like for everything else
// that needs it. Whatever the person answers, PM doesn't ask again.

import { useEffect, useState } from "react";

import { say } from "../kit/lib/words";
import { readPhotoTownsAnswered, writePhotoTownsAnswered } from "../lib/documentPrefs";
import { photosWantTowns } from "../lib/ipc";
import { MapDataWindow } from "./mapData/MapDataWindow";
import { Button, Callout } from "./ui";

/** `busy` while files are being added: PM looks again after them. */
export function PhotoTownsOffer({ busy }: { busy: boolean }) {
  const [wanted, setWanted] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (busy || readPhotoTownsAnswered()) return;
    let here = true;
    photosWantTowns()
      .then((now) => here && setWanted(now))
      .catch(() => {});
    return () => {
      here = false;
    };
  }, [busy]);

  const answer = (map: boolean) => {
    writePhotoTownsAnswered();
    setWanted(false);
    setOpen(map);
  };

  return (
    <>
      {wanted && (
        <Callout tone="info" size="md" live={false} className="mt-3">
          <p>
            {say(
              "Some of your photos know where they were taken. With a list of the world's towns, you can ask PM for them by the town, like “my photos from Edinburgh”. PM looks that up on this computer and sends no photo and no place to anybody.",
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => answer(true)}>
              {say("Get the list")}
            </Button>
            <Button size="sm" variant="tertiary" onClick={() => answer(false)}>
              {say("No thanks")}
            </Button>
          </div>
        </Callout>
      )}
      {open && <MapDataWindow country="" onClose={() => setOpen(false)} />}
    </>
  );
}
