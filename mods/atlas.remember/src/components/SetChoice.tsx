// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which set something goes into, and a new one without leaving the page.

import { useState } from "react";
import { Button, Select } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import type { RememberStore } from "../recall/store";
import { isOver } from "../recall/timing";
import type { Deck } from "../recall/types";
import { DeckDialog } from "./DeckDialog";
import { useRemember } from "./useRemember";

/** The set last chosen, or the first without a day. None yet: one is made when something is added. */
export const useChosenSet = (
  decks: readonly Deck[],
  into: string | null,
  now: number,
): Deck | undefined => {
  const open = decks.filter((deck) => deck.id === into || !isOver(deck, now));
  return open.find(({ id }) => id === into) ?? open.find(({ when }) => when === null);
};

export function SetChoice({
  store,
  decks,
  chosen,
  now,
  onChange,
}: {
  store: RememberStore;
  decks: readonly Deck[];
  chosen: Deck | undefined;
  now: number;
  onChange: (deck: string) => void;
}) {
  const { coming } = useRemember(store);
  const [making, setMaking] = useState(false);
  const open = decks.filter((deck) => deck === chosen || !isOver(deck, now));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        compact
        aria-label={say("Which set it goes into")}
        value={chosen?.id ?? ""}
        onChange={(event) => onChange(event.target.value)}
      >
        {chosen === undefined && <option value="">{say("In general")}</option>}
        {open.map(({ id, title }) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </Select>
      <Button size="sm" onClick={() => setMaking(true)}>
        {say("New set")}
      </Button>
      {making && (
        <DeckDialog
          deck={null}
          coming={coming}
          onClose={() => setMaking(false)}
          onSave={(draft) => {
            setMaking(false);
            const id = store.addDeck(draft);
            if (id !== null) onChange(id);
          }}
        />
      )}
    </div>
  );
}
