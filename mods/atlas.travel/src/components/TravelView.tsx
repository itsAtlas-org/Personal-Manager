// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: the trips, each with a page of its own, and the map, the passport and the costs of all of them.

import { useRef, useState, type ReactNode } from "react";
import { Button, Callout, ConfirmDialog, SegmentedControl } from "../../../../src/kit";
import { todayIso } from "../../../../src/kit/lib/dateField";
import { useNowTick } from "../../../../src/kit/lib/useNowTick";
import { besides, isCuttable, tripName } from "../trips/trip";
import type { TravelStore, Trip } from "../trips/types";
import { AddForm } from "./AddForm";
import { BudgetForm, CostForm, RatesForm } from "./CostForm";
import { CostsTab } from "./CostsTab";
import { IdeasDialog } from "./IdeasDialog";
import { ImportDialog } from "./ImportDialog";
import { DayForm } from "./Itinerary";
import { JourneyForm, StayForm, TripForm } from "./forms";
import { ListDialog } from "./ListDialog";
import { MapTab } from "./MapTab";
import { PassportTab } from "./PassportTab";
import { TicketsDialog } from "./TicketsDialog";
import { CutDialog } from "./CutDialog";
import { TripPage, type Opened } from "./TripPage";
import { TripsTab } from "./TripsTab";
import { useTravel } from "./useTravel";
import type { Chosen } from "./WorldMap";
import { say } from "../../../../src/kit/lib/words";

const LOCKED = say(
  "Travel couldn't read your trips, so it has left them as they are. Open this tab again, or update Travel, to try again.",
);

type Tab = "trips" | "map" | "passport" | "costs";
const NAMES: Readonly<Record<Tab, string>> = {
  trips: say("Trips"),
  map: say("Map"),
  passport: say("Passport"),
  costs: say("Costs"),
};
/** What the way back from a trip says. */
const BACK: Readonly<Record<Tab, string>> = {
  trips: say("All trips"),
  map: say("Back to the map"),
  passport: say("Back to the passport"),
  costs: say("Back to the costs"),
};
const TABS = (Object.keys(NAMES) as Tab[]).map((value) => ({ value, label: NAMES[value] }));

type Open = Opened | { form: "new" | "import" | "list" | "ideas" };

export function TravelView({ store }: { store: TravelStore }) {
  const { ready, trips, seen, homes, wishes, home, rates, lines, picked, locked } =
    useTravel(store);
  const today = todayIso(useNowTick());
  const [open, setOpen] = useState<Open | null>(null);
  const [deleting, setDeleting] = useState<Trip | null>(null);
  const [tab, setTab] = useState<Tab>("trips");
  /** The trip whose page is open, and the part of the page that the way back leads to. */
  const [openTrip, setOpenTrip] = useState<string | null>(null);
  const [cameFrom, setCameFrom] = useState<Tab>("trips");
  /** What is chosen on the map. */
  const [chosen, setChosen] = useState<Chosen | null>(null);

  const scroller = useRef<HTMLDivElement>(null);
  const shown = openTrip === null ? undefined : trips.find(({ id }) => id === openTrip);

  /** To another part of the page, from its top. */
  const go = (next: Tab, trip: string | null = null) => {
    setTab(next);
    setOpenTrip(trip);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const toTrip = (id: string) => {
    setCameFrom(tab);
    go("trips", id);
  };

  /** Add something, and go to the page of the trip it is in now. */
  const adding = (put: () => void) => {
    const before = new Map(store.get().trips.map((trip) => [trip.id, trip]));
    put();
    close();
    const into = store.get().trips.find((trip) => before.get(trip.id) !== trip);
    if (into) toTrip(into.id);
  };

  const add = (
    <div className="flex flex-wrap gap-2">
      <Button variant="primary" onClick={() => setOpen({ form: "new" })}>
        {say("Add a trip")}
      </Button>
      <Button data-help="travel-google" onClick={() => setOpen({ form: "import" })}>
        {say("Bring in trips")}
      </Button>
      {trips.length > 0 && (
        <>
          <Button
            variant="tertiary"
            data-help="travel-ideas"
            onClick={() => setOpen({ form: "ideas" })}
          >
            {say("Ask for ideas")}
          </Button>
          <Button
            variant="tertiary"
            data-help="travel-file"
            onClick={() => void store.saveToFile()}
          >
            {say("Save all trips to a file")}
          </Button>
        </>
      )}
    </div>
  );

  const page = (): ReactNode => {
    if (!ready) return <p className="text-sm text-ink3">{say("Opening your trips…")}</p>;
    if (locked) {
      return (
        <Callout tone="warning" size="md">
          {LOCKED}
        </Callout>
      );
    }
    if (empty) {
      return (
        <div data-help="travel-trips" className="mx-auto max-w-[46rem] space-y-4">
          <h2 className="pm-h2 font-head text-xl font-semibold text-ink">{say("No trips yet")}</h2>
          <p className="max-w-prose text-sm leading-relaxed text-ink3">
            {say(
              "Add a trip you have planned, or one you have been on. Travel keeps its flights, places and booking references together, puts the dates on PM's Calendar, and counts where you have been each year. It can also find your past trips in an export from Google Photos, Timeline, OpenFlights or myFlightradar24, and the flights, trains and hotels in your calendar and your mail.",
            )}
          </p>
          {add}
        </div>
      );
    }
    switch (tab) {
      case "passport":
        return (
          <PassportTab
            {...{ trips, seen, homes, wishes, home, today, store }}
            onShow={(next) => {
              setChosen(next);
              go("map");
            }}
          />
        );
      case "costs":
        return (
          <CostsTab
            trips={trips}
            rates={rates}
            onTrip={toTrip}
            onRates={() => setOpen({ form: "rates" })}
          />
        );
      default:
        return shown ? (
          <TripPage
            key={shown.id}
            trip={shown}
            canCut={isCuttable(shown) || besides(trips, shown).length > 0}
            today={today}
            rates={rates}
            store={store}
            onOpen={setOpen}
            back={BACK[cameFrom]}
            onBack={() => go(cameFrom)}
          />
        ) : (
          <TripsTab trips={trips} today={today} rates={rates} store={store} onOpen={toTrip} />
        );
    }
  };
  const usable = ready && !locked;
  const empty = trips.length === 0 && seen.size === 0 && wishes.length === 0;

  const close = () => setOpen(null);
  const form = () => {
    if (open === null) return null;
    switch (open.form) {
      case "import":
        return (
          <ImportDialog store={store} onList={() => setOpen({ form: "list" })} onClose={close} />
        );
      case "list":
        return <ListDialog store={store} onClose={close} />;
      case "ideas":
        return <IdeasDialog trips={trips} store={store} onClose={close} />;
      case "new":
        return (
          <AddForm
            onClose={close}
            onTrip={(draft, place, journeys) => {
              adding(() => store.addTrip(draft, place, journeys));
            }}
            onJourney={(draft) => {
              adding(() => store.addJourney(null, draft));
            }}
          />
        );
      case "rates":
        return (
          <RatesForm
            trips={trips}
            rates={rates}
            onClose={close}
            onSave={(next) => {
              store.setRates(next);
              close();
            }}
          />
        );
      case "cost": {
        const { trip, cost } = open;
        return (
          <CostForm
            cost={cost}
            trip={trip}
            rates={rates}
            onClose={close}
            onSave={(draft) => {
              if (cost) store.changeCost(trip.id, cost.id, draft);
              else store.addCost(trip.id, draft);
              close();
            }}
            onDelete={
              cost
                ? () => {
                    store.removeCost(trip.id, cost.id);
                    close();
                  }
                : undefined
            }
          />
        );
      }
      case "budget": {
        const { trip } = open;
        return (
          <BudgetForm
            budget={trip.budget}
            trip={trip}
            rates={rates}
            onClose={close}
            onSave={(budget) => {
              store.setBudget(trip.id, budget);
              close();
            }}
            onDelete={
              trip.budget
                ? () => {
                    store.setBudget(trip.id, null);
                    close();
                  }
                : undefined
            }
          />
        );
      }
      case "day": {
        const { trip, day } = open;
        return (
          <DayForm
            day={day}
            diary={trip.diary}
            onClose={close}
            onSave={(on, text) => {
              store.writeDay(trip.id, on, text);
              close();
            }}
          />
        );
      }
      case "trip":
        return (
          <TripForm
            trip={open.trip}
            onClose={close}
            onSave={(draft) => {
              store.changeTrip(open.trip.id, draft);
              close();
            }}
            onDelete={() => {
              setDeleting(open.trip);
              close();
            }}
          />
        );
      case "cut":
        return (
          <CutDialog
            trip={open.trip}
            trips={trips}
            store={store}
            onJoined={(id) => {
              setOpenTrip(id);
              close();
            }}
            onClose={close}
          />
        );
      case "journey": {
        const { trip, journey } = open;
        return (
          <JourneyForm
            journey={journey}
            start={trip.known === "day" ? trip.from : ""}
            dayNeeded={trip.known === "day"}
            onClose={close}
            onSave={(draft) => {
              if (journey) store.changeJourney(trip.id, journey.id, draft);
              else store.addJourney(trip.id, draft);
              close();
            }}
            onDelete={
              journey
                ? () => {
                    store.removeJourney(trip.id, journey.id);
                    close();
                  }
                : undefined
            }
          />
        );
      }
      case "stay": {
        const { trip, stay } = open;
        return (
          <StayForm
            stay={stay}
            trip={trip}
            onClose={close}
            onSave={(draft) => {
              if (stay) store.changeStay(trip.id, stay.id, draft);
              else store.addStay(trip.id, draft);
              close();
            }}
            onDelete={
              stay
                ? () => {
                    store.removeStay(trip.id, stay.id);
                    close();
                  }
                : undefined
            }
          />
        );
      }
    }
  };

  return (
    <main aria-label={say("Travel")} className="pm-page flex min-h-0 flex-1 flex-col">
      {usable && !empty && (
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-rule px-4 py-3 sm:px-6">
          <SegmentedControl
            ariaLabel={say("Parts of Travel")}
            options={TABS}
            value={tab}
            onChange={(next) => go(next)}
          />
          {add}
        </header>
      )}
      {usable && !empty && tab === "map" ? (
        <MapTab
          {...{ trips, seen, homes, wishes, home, today, lines, store, chosen }}
          onChoose={setChosen}
          onTrip={toTrip}
        />
      ) : (
        <div
          ref={scroller}
          className="pm-scrollbars min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
        >
          <div className="mx-auto max-w-[110rem] px-4 pb-12 pt-5 sm:px-6">{page()}</div>
        </div>
      )}
      {form()}
      {picked !== null && ready && !locked && (
        <TicketsDialog
          picked={picked}
          trips={trips}
          onDone={(tickets) => store.addTickets(tickets)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={say("Delete {x}?", { x: deleting ? tripName(deleting) : "" })}
        confirmLabel={say("Delete")}
        danger
        initialFocus="cancel"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) store.removeTrip(deleting.id);
          setOpenTrip(null);
          setDeleting(null);
        }}
      >
        {say("The trip goes for good, with its journeys and places. Its documents stay in PM.")}
      </ConfirmDialog>
    </main>
  );
}
