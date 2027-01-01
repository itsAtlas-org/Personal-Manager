// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where somebody lived, and when. Travel works it out from the nights and asks before it shows any trip, because
// everything it finds hangs on that.

import { useState } from "react";
import { Button, Callout, Dialog } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { HOMES_MOST, isPlaced, type Home, type ProposedHome } from "../exports/homes";
import { endFrom, NOTHING } from "../places/typed";
import type { Day, TravelStore } from "../trips/types";
import { DayField } from "./DayField";
import { FormDialog } from "./FormDialog";
import { Line } from "./Line";
import { PlaceField, typedOf } from "./PlaceField";
import { countText, dayText, placeText } from "./words";

/** One that was worked out says from how many nights. */
export type ShownHome = Home | ProposedHome;

const nightsIn = (home: ShownHome): number => ("nights" in home ? home.nights : 0);

function timeText({ from, to }: Home): string {
  if (from === "" && to === "") return say("All the time");
  if (from === "") return say("Until {day}", { day: dayText(to) });
  if (to === "") return say("Since {day}", { day: dayText(from) });
  return say("{from} to {to}", { from: dayText(from), to: dayText(to) });
}

/** The list of them, to change, to take out of and to add to. */
export function Homes({
  homes,
  onChange,
}: {
  homes: readonly ShownHome[];
  onChange: (homes: readonly ShownHome[]) => void;
}) {
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const at = typeof editing === "number" ? editing : -1;
  const put = (home: Home | null) => {
    const list = homes.flatMap((one, n) => (n === at ? (home === null ? [] : [home]) : [one]));
    onChange(editing === "new" && home !== null ? [...list, home] : list);
    setEditing(null);
  };
  return (
    <div data-help="travel-homes" className="space-y-3">
      {homes.length === 0 ? (
        <Callout tone="warning" size="md">
          {say("Add a home. Without one Travel can't tell where a trip begins, so it finds none.")}
        </Callout>
      ) : (
        <ul aria-label={say("Your homes")} className="space-y-3">
          {homes.map((home, n) => (
            <Line
              key={`${n} ${home.country} ${home.town} ${home.from}`}
              title={placeText(home)}
              about={[
                timeText(home),
                nightsIn(home) > 0
                  ? say("about {n}", { n: countText(nightsIn(home), "night") })
                  : "",
                isPlaced(home) ? "" : say("Travel doesn't know this town"),
              ]
                .filter((part) => part !== "")
                .join(" · ")}
              onEdit={() => setEditing(n)}
            />
          ))}
        </ul>
      )}
      {homes.length < HOMES_MOST && (
        <Button size="sm" onClick={() => setEditing("new")}>
          {say("Add a home")}
        </Button>
      )}
      {editing !== null && (
        <HomeForm home={homes[at] ?? null} onDone={put} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function HomeForm({
  home,
  onDone,
  onClose,
}: {
  home: Home | null;
  /** Null takes it out. */
  onDone: (home: Home | null) => void;
  onClose: () => void;
}) {
  const [place, setPlace] = useState(
    home === null ? NOTHING : typedOf({ airport: null, town: home.town, country: home.country }),
  );
  const [from, setFrom] = useState<Day | "">(home?.from ?? "");
  const [to, setTo] = useState<Day | "">(home?.to ?? "");
  const [refused, setRefused] = useState<{ from: boolean; to: boolean }>({
    from: false,
    to: false,
  });
  const [tried, setTried] = useState(false);
  const end = endFrom(place);
  const unknown = end !== null && !isPlaced(end);
  const turned = from !== "" && to !== "" && to < from;
  const save = () => {
    setTried(true);
    if (end === null || unknown || turned || refused.from || refused.to) return;
    onDone({ town: end.town, country: end.country, from, to });
  };
  return (
    <FormDialog
      title={home === null ? say("Add a home") : say("Edit a home")}
      action={home === null ? say("Add") : say("Save")}
      onSubmit={save}
      onDelete={home === null ? undefined : () => onDone(null)}
      onClose={onClose}
    >
      <PlaceField label={say("Town")} value={place} tried={tried} onChange={setPlace} />
      {tried && unknown && (
        <Callout tone="warning" size="md">
          {say("Travel doesn't know where that is. Choose a larger town nearby from its list.")}
        </Callout>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <DayField
          label={say("First day")}
          value={from}
          tried={tried}
          optional
          about={say("Empty means from the beginning.")}
          onRefused={(is) => setRefused((was) => ({ ...was, from: is }))}
          onChange={setFrom}
        />
        <DayField
          label={say("Last day")}
          value={to}
          tried={tried}
          optional
          about={say("Empty means until now.")}
          onRefused={(is) => setRefused((was) => ({ ...was, to: is }))}
          onChange={setTo}
        />
      </div>
      {tried && turned && (
        <Callout tone="warning" size="md">
          {say("The last day is before the first.")}
        </Callout>
      )}
    </FormDialog>
  );
}

/** The step between reading the files and showing the trips. */
export const HomesStep = (props: {
  homes: readonly ShownHome[];
  onChange: (homes: readonly ShownHome[]) => void;
}) => (
  <>
    <p>
      {say(
        "This is where you lived, as far as your nights say it. Put it right first: a night at any of these homes is never part of a trip.",
      )}
    </p>
    <Homes {...props} />
  </>
);

/** The same list later on. */
export function HomesDialog({
  homes: given,
  store,
  onClose,
}: {
  homes: readonly Home[];
  store: TravelStore;
  onClose: () => void;
}) {
  const [homes, setHomes] = useState<readonly ShownHome[]>(given);
  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Where you lived")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              store.setHomes(bare(homes));
              onClose();
            }}
          >
            {say("Save")}
          </Button>
        </>
      }
    >
      <div className="mt-4 space-y-4 text-sm leading-relaxed text-ink2">
        <p>
          {say(
            "Travel looks at this when it finds trips in your files. The trips you have stay as they are.",
          )}
        </p>
        <Homes homes={homes} onChange={setHomes} />
      </div>
    </Dialog>
  );
}

/** Without what Travel only worked out. */
export const bare = (homes: readonly ShownHome[]): Home[] =>
  homes.map(({ town, country, from, to }) => ({ town, country, from, to }));
