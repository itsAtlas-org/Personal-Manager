// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A picture for one side of a card: chosen from the computer, made small, and shown before the card is saved.

import { useRef, useState } from "react";
import { Button } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { newId } from "../lib/id";
import { holdPicture, PictureError, shrink } from "../recall/pictures";
import { Canvas } from "./Picture";

export const PICTURE_KINDS = "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif";

/** A button that opens the computer's files, for one picture. It gives back the picture's id. */
export function ChoosePicture({
  label,
  primary = false,
  onChosen,
}: {
  label: string;
  primary?: boolean;
  onChosen: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const take = async (file: File) => {
    setBusy(true);
    setFault(null);
    try {
      const picture = await shrink(file);
      const id = newId();
      holdPicture(id, picture);
      onChosen(id);
    } catch (error) {
      setFault(
        error instanceof PictureError
          ? error.message
          : say("That isn't a picture Remember can open."),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <input
        ref={input}
        type="file"
        accept={PICTURE_KINDS}
        hidden
        aria-label={label}
        onChange={({ target }) => {
          const file = target.files?.[0];
          target.value = "";
          if (file !== undefined) void take(file);
        }}
      />
      <Button
        type="button"
        size={primary ? undefined : "sm"}
        variant={primary ? "primary" : "secondary"}
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        {busy ? say("Opening the picture…") : label}
      </Button>
      {fault !== null && (
        <span role="alert" className="text-xs text-st-due">
          {fault}
        </span>
      )}
    </span>
  );
}

export function PictureField({
  add,
  about,
  id,
  onChange,
}: {
  /** What the button says while there is none. */
  add: string;
  /** What the picture is, for who can't see it. */
  about: string;
  id: string | null;
  onChange: (id: string | null) => void;
}) {
  return (
    <div className="space-y-2">
      {id !== null && <Canvas id={id} label={about} low />}
      <div className="flex flex-wrap gap-2">
        <ChoosePicture label={id === null ? add : say("Another picture")} onChosen={onChange} />
        {id !== null && (
          <Button type="button" size="sm" variant="tertiary" onClick={() => onChange(null)}>
            {say("Take the picture off")}
          </Button>
        )}
      </div>
    </div>
  );
}
