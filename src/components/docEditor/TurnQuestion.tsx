// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The question before a Google Doc or a Word file becomes a document of PM's own (`turnDocument`): what
// becomes of it, and what it has that PM's documents can't hold.

import { useState } from "react";

import { placeOf } from "../../lib/docEditor/keptEdit";
import { closeEditor, type EditorShown, stayFile, turnNow } from "../../lib/docEditor/shown";
import { holdsWords } from "../../lib/docEditor/turning";
import { openSource } from "../../lib/ipc";
import { Button, Callout } from "../ui";
import { say } from "../../kit/lib/words";

export function TurnQuestion({
  shown: { doc, title, home, holds, from },
  titleId,
}: {
  shown: Extract<EditorShown, { state: "turning" }>;
  titleId: string;
}) {
  const place = placeOf(home);
  const found = holdsWords(holds);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <div className="overflow-y-auto p-5">
      <h1 id={titleId} className="font-head text-lg font-semibold text-ink">
        {say("Turn “{title}” into a PM document?", { title })}
      </h1>
      <div className="mt-2 max-w-prose space-y-2 text-sm text-ink2">
        <p>
          {say(
            "Its text, formatting, tables and pictures go into a document of PM’s own, in your vault. It opens at once, also without the internet, and has all of the editor’s tools.",
          )}
        </p>
        <p>
          {say(
            "The two stay in step: what you write in PM goes into the one in {place}, and what is changed there comes into PM. The one in {place} stays where it is, and you can end the link whenever you like.",
            { place },
          )}
        </p>
      </div>
      {found.length > 0 ? (
        <Callout tone="warning" body="ink" className="mt-4" live={false}>
          <p>
            {say("PM’s documents can’t hold all of it. This stays only in the one in {place}:", {
              place,
            })}
          </p>
          <ul className="mt-1 list-disc pl-5">
            {found.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Callout>
      ) : (
        <p className="mt-4 max-w-prose text-sm text-ink2">
          {say("PM looked through it and found nothing its documents can’t hold.")}
        </p>
      )}
      <p className="mt-2 max-w-prose text-xs text-ink3">
        {say("Fonts, text sizes and page breaks also stay only in {place}.", { place })}
      </p>
      {failed && (
        <Callout as="p" className="mt-3" body="ink">
          {failed}
        </Callout>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button
          variant="tertiary"
          onClick={() => void openSource(doc.id).catch((e) => setFailed(String(e)))}
        >
          {say("Open it in {place}", { place })}
        </Button>
        {from === "edit" && (
          <Button variant="tertiary" onClick={closeEditor}>
            {say("Cancel")}
          </Button>
        )}
        <Button variant="secondary" onClick={() => void stayFile()}>
          {from === "edit" ? say("Edit it as it is") : say("Keep it as it is")}
        </Button>
        <Button variant="primary" onClick={() => void turnNow()}>
          {say("Turn into a PM document")}
        </Button>
      </div>
    </div>
  );
}
