// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the main window adds to the page hooks a mod's page actions use (`modPageHooks.ts`; PR C, K5): PM's
// own task editor for `ui.openTaskEditor`, the "Map data" window for `ui.openMapData`, the list of
// repeating events for `ui.pickCalendarEvents`, that of flights and stays for `ui.pickBookings`, that of documents for `ui.pickDocuments`
// and `ui.pickDocumentText`, that of people for `ui.pickPeople`, that of places a mod offers for `places.offer`, the Google Calendar window for `ui.openCalendarSync`, the
// way to the People tab for `ui.openPerson`, and to the document engine's setup for MOD-5007's "Set it up".
// It sits in App beside the document reader, which is where every surface a frame can be on already reaches
// PM's own views from, so what is opened here stays when the mod's tab is left.
//
// The editor is core's own `TaskEditor`, the one every task surface opens, mounted ONCE here and opened
// at the mod's request: one at a time (a second request while one is open or loading is refused, and the
// frame is told it is asking too fast), and a task made or changed in it is the person's, not the mod's
// gift. The frame lives only in the main window, so this is only mounted by App: the pop-out Calendar
// has no frames and keeps the editor its CalendarView mounts.
//
// Prefill is text and is shown as the value of the editor's own fields; the mod gets only that the
// editor opened (`ui.openTaskEditor` does not wait for it to close). The frame re-reads on
// `tasks.changed`, which core's own `tasks://changed` after a save raises.

import { useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import { listTasks } from "../../lib/ipc";
import type { BookingHad, DocumentsWanted, ModEvent } from "../../lib/modsTypes";
import type { PlaceOffered } from "../../kit/mapData";
import type { Task, TaskInput } from "../../lib/types";
import { isAnyDialogOpen } from "../../lib/useDialogLayer";
import { MapDataWindow } from "../mapData/MapDataWindow";
import { TaskEditor } from "../tasks/TaskEditor";
import { OfferPlacesWindow } from "./OfferPlacesWindow";
import { PickBookingsWindow } from "./PickBookingsWindow";
import { PickDocumentsWindow } from "./PickDocumentsWindow";
import { PickEventsWindow } from "./PickEventsWindow";
import { PickPeopleWindow } from "./PickPeopleWindow";
import { SyncCalendarWindow } from "./SyncCalendarWindow";
import {
  ModPageHooksContext,
  type AreaRequest,
  type ModPageHooks,
  type ModSource,
  type TaskEditorRequest,
} from "./modPageHooks";

/** What is open: an existing task, or a new one starting from what the mod prefilled. */
type Editing = { task: Task } | { defaults: Partial<TaskInput> };

/** Which list is open, and for whom. */
type Picking = { from: ModSource; session: string } & (
  | { of: "events" }
  | { of: "bookings"; have: readonly BookingHad[] }
  | { of: "documents" | "text"; wanted: DocumentsWanted }
  | { of: "people"; event: ModEvent | null }
  | { of: "places"; places: readonly PlaceOffered[] }
);

export function ModPageHooksHost({
  children,
  onOpenEngineSetup,
  onOpenPerson,
}: {
  children: ReactNode;
  onOpenEngineSetup: () => void;
  /** Show the People tab on the person by that uid, or on nobody when there is none any more. */
  onOpenPerson: (uid: string) => void;
}) {
  const outer = useContext(ModPageHooksContext);
  const [editing, setEditing] = useState<Editing | null>(null);
  // Set the moment a request is accepted and cleared when the editor closes (or fails to open), so two
  // requests in one tick can't both get through: the state would still say "closed" to the second.
  const busy = useRef(false);

  const open = useCallback((_from: ModSource, request: TaskEditorRequest): boolean => {
    if (busy.current) return false;
    busy.current = true;
    if ("id" in request) {
      const wanted = request.id;
      listTasks().then(
        (tasks) => {
          const task = tasks.find((t) => t.id === wanted);
          if (task) setEditing({ task });
          else busy.current = false;
        },
        () => {
          busy.current = false;
        },
      );
    } else {
      const { title, project, deadline } = request.new;
      setEditing({
        defaults: {
          ...(title !== null ? { title } : {}),
          ...(project !== null ? { project } : {}),
          ...(deadline !== null ? { deadline } : {}),
        },
      });
    }
    return true;
  }, []);

  const close = useCallback(() => {
    busy.current = false;
    setEditing(null);
  }, []);

  // Asked for again while it is open, it stays as it is, on another area too: a form must not change under
  // the person's hand. The ref answers a second request in the same tick, as `busy` does above.
  const [mapData, setMapData] = useState<{ area?: AreaRequest; country?: string } | null>(null);
  const mapDataOpen = useRef(false);
  const openMapData = useCallback(
    (_from: ModSource, area: AreaRequest | undefined, country?: string): boolean => {
      if (mapDataOpen.current) return true;
      // Beside another dialog it would open under that one, or take the keyboard from it.
      if (isAnyDialogOpen()) return false;
      mapDataOpen.current = true;
      setMapData({ area, country });
      return true;
    },
    [],
  );
  const closeMapData = useCallback(() => {
    mapDataOpen.current = false;
    setMapData(null);
  }, []);

  // One list at a time, and what is ticked goes to the frame it opened for: another frame is refused.
  const [picking, setPicking] = useState<Picking | null>(null);
  const pickingFor = useRef<string | null>(null);
  const pick = useCallback((next: Picking): boolean => {
    const asked = `${next.of} ${next.session}`;
    if (pickingFor.current !== null) return pickingFor.current === asked;
    if (isAnyDialogOpen()) return false;
    pickingFor.current = asked;
    setPicking(next);
    return true;
  }, []);
  const pickCalendarEvents = useCallback(
    (from: ModSource, session: string) => pick({ of: "events", from, session }),
    [pick],
  );
  const pickBookings = useCallback(
    (from: ModSource, session: string, have: readonly BookingHad[]) =>
      pick({ of: "bookings", from, session, have }),
    [pick],
  );
  const pickDocuments = useCallback(
    (from: ModSource, session: string, wanted: DocumentsWanted) =>
      pick({ of: "documents", from, session, wanted }),
    [pick],
  );
  const pickDocumentText = useCallback(
    (from: ModSource, session: string, wanted: DocumentsWanted) =>
      pick({ of: "text", from, session, wanted }),
    [pick],
  );
  const pickPeople = useCallback(
    (from: ModSource, session: string, event: ModEvent | null) =>
      pick({ of: "people", from, session, event }),
    [pick],
  );
  const offerPlaces = useCallback(
    (from: ModSource, session: string, places: readonly PlaceOffered[]) =>
      pick({ of: "places", from, session, places }),
    [pick],
  );
  const closePicking = useCallback(() => {
    pickingFor.current = null;
    setPicking(null);
  }, []);

  // The window for a mod's list in Google Calendar, which stays as it is when it is asked for again.
  const [syncing, setSyncing] = useState<ModSource | null>(null);
  const syncingFor = useRef<string | null>(null);
  const openCalendarSync = useCallback((from: ModSource): boolean => {
    if (syncingFor.current !== null) return syncingFor.current === from.modId;
    if (isAnyDialogOpen()) return false;
    syncingFor.current = from.modId;
    setSyncing(from);
    return true;
  }, []);
  const closeSyncing = useCallback(() => {
    syncingFor.current = null;
    setSyncing(null);
  }, []);

  const hooks = useMemo<ModPageHooks>(
    () => ({
      ...outer,
      openTaskEditor: open,
      openEngineSetup: onOpenEngineSetup,
      openMapData,
      pickCalendarEvents,
      pickBookings,
      pickDocuments,
      pickDocumentText,
      pickPeople,
      offerPlaces,
      openCalendarSync,
      openPerson: onOpenPerson,
    }),
    [
      outer,
      open,
      onOpenEngineSetup,
      openMapData,
      pickCalendarEvents,
      pickBookings,
      pickDocuments,
      pickDocumentText,
      pickPeople,
      offerPlaces,
      openCalendarSync,
      onOpenPerson,
    ],
  );

  return (
    <ModPageHooksContext.Provider value={hooks}>
      {children}
      <TaskEditor
        open={editing !== null}
        task={editing && "task" in editing ? editing.task : null}
        defaults={editing && "defaults" in editing ? editing.defaults : undefined}
        onClose={close}
      />
      {mapData && (
        <MapDataWindow area={mapData.area} country={mapData.country} onClose={closeMapData} />
      )}
      {picking?.of === "events" && (
        <PickEventsWindow from={picking.from} session={picking.session} onClose={closePicking} />
      )}
      {picking?.of === "bookings" && (
        <PickBookingsWindow
          from={picking.from}
          session={picking.session}
          have={picking.have}
          onClose={closePicking}
        />
      )}
      {picking?.of === "people" && (
        <PickPeopleWindow
          from={picking.from}
          session={picking.session}
          event={picking.event}
          onClose={closePicking}
        />
      )}
      {picking?.of === "places" && (
        <OfferPlacesWindow
          from={picking.from}
          session={picking.session}
          offered={picking.places}
          onClose={closePicking}
        />
      )}
      {(picking?.of === "documents" || picking?.of === "text") && (
        <PickDocumentsWindow
          from={picking.from}
          session={picking.session}
          wanted={picking.wanted}
          text={picking.of === "text"}
          onClose={closePicking}
        />
      )}
      {syncing && <SyncCalendarWindow from={syncing} onClose={closeSyncing} />}
    </ModPageHooksContext.Provider>
  );
}
