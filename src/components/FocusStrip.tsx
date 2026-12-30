// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The line along the top of Focus (#1272): one a day, from a mod's own list or put there by PM. PM draws
// it as plain text, and which one it is was chosen in the backend (`mods::focus::strip`).

import { useModRows } from "../lib/modRows";
import type { ModView } from "../lib/nav";
import type { FocusStripLine } from "../lib/types";
import { ModName } from "./mods/ModName";
import { Callout } from "./ui";
import { useOpenFocusLine } from "./useOpenFocusLine";

export function FocusStrip({
  shown: { from, line },
  onOpenMod,
}: {
  shown: FocusStripLine;
  onOpenMod?: (view: ModView) => void;
}) {
  const row = useModRows().rows.find((r) => r.id === from?.mod_id);
  const opener = useOpenFocusLine(from?.mod_id ?? null, from?.tab ?? null, onOpenMod);
  const press = opener.press(line);
  const words = (
    <>
      {line.text}
      {line.detail && <span className="ml-2 inline-block text-xs text-ink3">{line.detail}</span>}
    </>
  );
  return (
    <section className="pm-focus-strip" aria-label="Line of the day">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {press ? (
          <button
            type="button"
            onClick={press.act}
            disabled={opener.working}
            title={press.title}
            className="min-w-0 break-words text-left hover:text-accent-text"
          >
            {words}
          </button>
        ) : (
          <p className="min-w-0 break-words">{words}</p>
        )}
        {/* Whose words these are. One of Atlas's own mods is the person's own list. */}
        {from && row?.tier !== "first" && (
          <span className="text-xs text-ink3">
            From <ModName name={row?.name ?? from.mod_id} />
          </span>
        )}
      </div>
      {opener.error && (
        <Callout as="p" className="mt-2">
          {opener.error}
        </Callout>
      )}
      {opener.question}
    </section>
  );
}
