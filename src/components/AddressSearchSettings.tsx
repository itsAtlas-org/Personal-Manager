// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Address search: the switch behind every Find button in People, the service
// Find sends to, and this computer's yes.
//
// Find looks an address up in OpenStreetMap through a Photon server (komoot's free public one by
// default). It sends only what was typed in that one field, the language and your IP address, and
// only when Find is pressed. The off switch hides every Find button (the address and flat fields stay).
// The service address can point at a server you run: https for a public host, or http for this
// computer or a private network, which Rust checks before anything is saved. The yes is kept per
// computer and asked again after a restore.

import { useState } from "react";
import { setPlaceLookup, setPlaceSearch } from "../lib/ipc";
import { errorWords } from "../lib/people";
import { setPlaceSearchState, usePlaceSearchState } from "../lib/placeSearchState";
import { SEARCH_CREDIT } from "../lib/places";
import { Button, Input, SectionInfo, SettingRow, Toggle } from "./ui";

export function AddressSearchSettings() {
  const state = usePlaceSearchState();
  // What is typed in the address box, once it has been touched; until then the saved one.
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (state === null) {
    return (
      <p className="text-xs text-ink4" role="status">
        The address search's settings couldn't be read.
      </p>
    );
  }

  const shown = typed ?? state.service;

  async function save(on: boolean, service: string) {
    setBusy(true);
    try {
      const next = await setPlaceSearch(on, service);
      setPlaceSearchState(next);
      // Flipping the switch sends the saved address, so an address typed but not saved stays in the
      // box; it is let go only once a save has sent it (or the default).
      if (service !== state!.service) setTyped(null);
      setProblem(null);
    } catch (e) {
      setProblem(errorWords(e, "PM couldn't save that. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function askAgain() {
    try {
      await setPlaceLookup(false);
      setPlaceSearchState({ ...state!, agreed: false });
    } catch {
      setProblem("PM couldn't do that. Try again.");
    }
  }

  const changed = typed !== null && typed.trim() !== state.service;

  return (
    <div data-help="settings-address-search">
      <SettingRow label="Find places for addresses" emphasis="strong" spacing="none">
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={state.on}
            disabled={busy}
            onChange={(on) => void save(on, state.service)}
          />
        )}
      </SettingRow>
      <div className="mt-3 flex flex-col gap-1">
        <label htmlFor="address-search-service" className="text-sm text-ink2">
          Service address
        </label>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <Input
              id="address-search-service"
              value={shown}
              spellCheck={false}
              aria-invalid={problem !== null ? true : undefined}
              aria-describedby={problem !== null ? "address-search-problem" : undefined}
              onChange={(e) => {
                setTyped(e.target.value);
                setProblem(null);
              }}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || !changed}
            onClick={() => void save(state.on, typed ?? "")}
          >
            Save
          </Button>
          {state.service !== state.default_service && (
            <Button
              variant="tertiary"
              size="sm"
              disabled={busy}
              onClick={() => void save(state.on, state.default_service)}
            >
              Use the default
            </Button>
          )}
        </div>
        {problem !== null && (
          <p id="address-search-problem" role="alert" className="text-xs text-st-due">
            {problem}
          </p>
        )}
      </div>
      <p className="mt-3 text-xs text-ink3">
        {state.agreed
          ? "This computer is allowed to send searches there."
          : state.on
            ? "This computer hasn't been asked yet: the first Find explains what is sent, and asks."
            : "Find is off. If you turn it on, the first Find explains what is sent, and asks."}{" "}
        {state.agreed && (
          <Button variant="tertiary" size="xs" onClick={() => void askAgain()}>
            Ask me again
          </Button>
        )}
      </p>
      <SectionInfo title="What does Find send?">
        <p>
          Only when you press Find (or Enter in the box), and only after you have said yes on this
          computer: the text in that one address or place box, the language PM is in, and your IP
          address, which every web request carries. Never their name, their other details, an id or
          an account. Nothing is sent while you type or when you save.
        </p>
        <p>
          The default is komoot's free public Photon server, which is for occasional searches and
          publishes no terms on what it keeps. For more, run your own Photon server and put its
          address here: https for a public host, or http for this computer or a private network.
        </p>
        <p>
          Places come from OpenStreetMap. PM keeps the map position of a place you pick, for the
          World Map when it comes. That position stays in PM and is never sent to Google or Apple.
          The address itself is a detail like any other, sent to Google or iCloud if you have turned
          that on. Turning this off hides every Find button; the address boxes work as plain text.{" "}
          {SEARCH_CREDIT}.
        </p>
      </SectionInfo>
    </div>
  );
}
