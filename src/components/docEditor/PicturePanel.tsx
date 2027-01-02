// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What can be said about the picture that is selected in the document editor: what it shows, for who can't
// see it and for PM's own search, and how wide it is.

import { type ReactNode, useState } from "react";

import { plainAlt } from "../../lib/pictures";
import { Button, Input, useFieldA11y } from "../ui";
import { say, sayAs } from "../../kit/lib/words";

/** As wide as the page's lines are (`.pm-doc-page .ProseMirror` in index.css). */
const FULL = 680;

const SIZES: readonly { label: string; width: number | null }[] = [
  { label: sayAs("the size of a picture", "Small"), width: 200 },
  { label: sayAs("the size of a picture", "Medium"), width: 400 },
  { label: say("As wide as the text"), width: FULL },
  { label: say("Its own size"), width: null },
];

interface Props {
  alt: string;
  width: number | null;
  /** `more` of the same description is being typed. */
  onAlt: (alt: string, more: boolean) => void;
  onWidth: (width: number | null) => void;
  onDelete: () => void;
  /** Back to the text. */
  onLeave: () => void;
}

export function PicturePanel({ alt, width, onAlt, onWidth, onDelete, onLeave }: Props) {
  const [words, setWords] = useState(alt);
  const field = useFieldA11y();
  const [typing, setTyping] = useState(false);
  // Undo, or a picture changed some other way: the box has what is there now.
  const shown = plainAlt(words) === alt ? words : alt;
  const button = (label: string, pressed: boolean, onClick: () => void): ReactNode => (
    <Button
      key={label}
      variant={pressed ? "secondary" : "tertiary"}
      size="xs"
      aria-pressed={pressed}
      // The picture stays selected in the text.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  return (
    <div
      role="group"
      aria-label={say("Picture")}
      data-help="document-editor-picture"
      className="flex shrink-0 flex-wrap items-end gap-x-4 [&_button]:mb-1.5 gap-y-2 border-t border-border px-5 py-2"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Out of the panel, not out of the document.
        e.stopPropagation();
        e.preventDefault();
        onLeave();
      }}
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <label {...field.labelProps} className="text-xs text-ink2">
          {say("What the picture shows")}
        </label>
        <Input
          {...field.controlProps}
          value={shown}
          onChange={(e) => {
            setWords(e.target.value);
            if (plainAlt(e.target.value) === alt) return;
            onAlt(plainAlt(e.target.value), typing);
            setTyping(true);
          }}
          onBlur={() => setTyping(false)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {SIZES.map((s) => button(s.label, width === s.width, () => onWidth(s.width)))}
      </div>
      <Button
        variant="tertiary"
        size="xs"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDelete}
      >
        {say("Delete")}
      </Button>
    </div>
  );
}
