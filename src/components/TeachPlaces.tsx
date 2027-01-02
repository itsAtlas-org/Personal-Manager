// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Your places" in the Teach tab (#1707): home, work and what else the person gave a name. They add one by an
// address, a postcode, a town or a position pasted from a map; PM says what it found before anything is kept.
// It finds that in the lists on this computer, and the page is never told a position, only the town and how
// exactly PM knows it.

import { useCallback, useEffect, useState, type ReactNode } from "react";

import { say, sayAs, sayWith } from "../kit/lib/words";
import {
  deleteOwnPlace,
  findOwnPlace,
  getOwnPlaces,
  joinOwnPlaces,
  saveOwnPlace,
} from "../lib/ipc";
import type { FoundPlace, OwnPlace, OwnPlaceExact, OwnPlaceKind } from "../lib/types";
import { MapDataWindow } from "./mapData/MapDataWindow";
import { modText } from "./mods/modText";
import { PLACE_KINDS } from "./placeWords";
import { useModRows } from "../lib/modRows";
import {
  Button,
  Callout,
  Card,
  ConfirmDialog,
  Dialog,
  Explain,
  Field,
  Input,
  Select,
  SettingRow,
  Skeleton,
  Toggle,
} from "./ui";

/** How long the person has to stop typing before PM looks. */
export const LOOK_AFTER_MS = 400;

const EXACT: Record<OwnPlaceExact, string> = {
  spot: say("The exact spot"),
  postcode: say("The area of its postcode"),
  town: say("The town only"),
};

const bold = (c: ReactNode) => <span className="font-medium text-ink2">{c}</span>;

export function TeachPlaces() {
  const { rows: mods } = useModRows();
  /** What the mod is called that offered a place. Nothing for one the person added, or once the mod is gone. */
  const nameOf = (source: string) => modText(mods.find((mod) => mod.id === source)?.name ?? "");
  // null = first load.
  const [places, setPlaces] = useState<OwnPlace[] | null>(null);
  const [isTheirs, setIsTheirs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<OwnPlace | "new" | null>(null);
  const [deleting, setDeleting] = useState<OwnPlace | null>(null);
  const [joining, setJoining] = useState<OwnPlace | null>(null);

  const load = useCallback(async () => {
    try {
      const mine = await getOwnPlaces();
      setIsTheirs(mine === null);
      setPlaces(mine ?? []);
    } catch (e) {
      setError(String(e));
      setPlaces((was) => was ?? []);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<OwnPlace[]>) {
    setBusy(true);
    setError(null);
    try {
      setPlaces(await work());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 border-t border-rule pt-5" data-help="teach-places">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h2 className="pm-h2">{say("Your places")}</h2>
            <Explain title={say("What are your places?")}>
              <p>{say("Home, work and other places you want PM to know by name.")}</p>
              <p>
                {say(
                  "Travel can offer the places where you often were, and the World Map the ones you saved in Google Maps. You tick what PM should keep.",
                )}
              </p>
              <p>
                {say(
                  "PM keeps them in your vault and in your backups. It finds an address with lists on this computer and asks no website.",
                )}
              </p>
              <p>{say("The World Map can show them if you allow it to. No AI sees them.")}</p>
            </Explain>
          </div>
          <p className="mt-0.5 text-sm text-ink3">{say("The places that matter to you.")}</p>
        </div>
        {!isTheirs && (
          <Button variant="secondary" onClick={() => setEditing("new")} disabled={busy}>
            {say("Add a place")}
          </Button>
        )}
      </div>

      {error && (
        <Callout size="md" className="mt-3">
          {error}
        </Callout>
      )}

      {places == null ? (
        <Skeleton className="mt-4 h-14 w-full" />
      ) : isTheirs ? (
        <p className="mt-4 text-sm text-ink3">
          {say(
            "In a shared vault, PM keeps the places of whoever set it up, and only they can see them.",
          )}
        </p>
      ) : places.length === 0 ? (
        <p className="mt-4 text-sm text-ink3">
          {say("None yet. Start with your home or where you work.")}
        </p>
      ) : (
        <ul className="mt-4 flex flex-col gap-2">
          {places.map((place) => (
            <li key={place.id}>
              <Card className="flex items-start justify-between gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm text-ink2">{place.name}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink3">
                    <span className="rounded-[var(--radius-sm)] bg-accent-soft px-1.5 py-0.5 text-accent-text">
                      {PLACE_KINDS[place.kind]}
                    </span>
                    {place.town && <span>{place.town}</span>}
                    <span>{EXACT[place.exact]}</span>
                    {nameOf(place.source) && (
                      <span>{say("From {place}", { place: nameOf(place.source) })}</span>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                  {places.length > 1 && (
                    <Button
                      variant="tertiary"
                      onClick={() => setJoining(place)}
                      disabled={busy}
                      aria-label={say("Join {name} with another place", { name: place.name })}
                    >
                      {sayAs("two places", "Join…")}
                    </Button>
                  )}
                  <Button
                    variant="tertiary"
                    onClick={() => setEditing(place)}
                    disabled={busy}
                    aria-label={say("Edit {name}", { name: place.name })}
                  >
                    {say("Edit")}
                  </Button>
                  <Button
                    variant="tertiary"
                    onClick={() => setDeleting(place)}
                    disabled={busy}
                    aria-label={say("Delete {name}", { name: place.name })}
                  >
                    {say("Delete")}
                  </Button>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <PlaceDialog
          place={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(now) => {
            setPlaces(now);
            setError(null);
            setEditing(null);
          }}
        />
      )}

      {joining && places && (
        <JoinDialog
          gone={joining}
          others={places.filter((place) => place.id !== joining.id)}
          onClose={() => setJoining(null)}
          onJoin={(keep) => {
            const gone = joining.id;
            setJoining(null);
            void run(() => joinOwnPlaces(keep, gone));
          }}
        />
      )}

      <ConfirmDialog
        open={deleting != null}
        title={say("Delete this place?")}
        danger
        confirmLabel={say("Delete")}
        onConfirm={() => {
          const id = deleting?.id;
          setDeleting(null);
          if (id != null) void run(() => deleteOwnPlace(id));
        }}
        onClose={() => setDeleting(null)}
      >
        {deleting && (
          <p className="text-ink2">
            {say("PM forgets “{name}” and where it is.", { name: deleting.name })}
          </p>
        )}
      </ConfirmDialog>
    </section>
  );
}

function PlaceDialog({
  place,
  onClose,
  onSaved,
}: {
  place: OwnPlace | null;
  onClose: () => void;
  onSaved: (places: OwnPlace[]) => void;
}) {
  const [name, setName] = useState(place?.name ?? "");
  const [kind, setKind] = useState<OwnPlaceKind>(place?.kind ?? "home");
  const [at, setAt] = useState("");
  // Home and work are no use to the kilometre; of any other place PM keeps the town unless asked.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const spot = chosen ?? kind !== "other";
  const [found, setFound] = useState<FoundPlace | null>(null);
  const [looking, setLooking] = useState(false);
  const [lists, setLists] = useState<string | null>(null);
  const [looks, setLooks] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = at.trim();

  useEffect(() => {
    setFound(null);
    if (!text) {
      setLooking(false);
      return;
    }
    let here = true;
    setLooking(true);
    const timer = setTimeout(() => {
      findOwnPlace(text, spot)
        .then((now) => {
          if (!here) return;
          setFound(now);
          setError(null);
        })
        .catch((e) => here && setError(String(e)))
        .finally(() => here && setLooking(false));
    }, LOOK_AFTER_MS);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [text, spot, looks]);

  const ready = name.trim() !== "" && (text ? found?.what === "here" : place != null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveOwnPlace(place?.id ?? null, name, kind, text || null, spot));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog
        open={lists == null}
        onClose={busy ? () => {} : onClose}
        widthClassName="max-w-lg"
        title={place ? say("Edit place") : say("Add a place")}
        footer={
          <>
            <Button variant="tertiary" onClick={onClose} disabled={busy}>
              {say("Cancel")}
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={busy || !ready}>
              {busy ? say("Saving…") : place ? say("Save") : say("Add place")}
            </Button>
          </>
        }
      >
        <div className="mt-4 flex flex-col gap-4">
          <Field label={say("Name")}>
            {(a11y) => (
              <Input
                {...a11y}
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
                placeholder={say("e.g. Home, or Grandma's house")}
                className="w-full"
              />
            )}
          </Field>
          <Field label={say("What it is")}>
            {(a11y) => (
              <Select
                {...a11y}
                value={kind}
                onChange={(e) => setKind(e.target.value as OwnPlaceKind)}
                className="w-full"
              >
                {(Object.keys(PLACE_KINDS) as OwnPlaceKind[]).map((key) => (
                  <option key={key} value={key}>
                    {PLACE_KINDS[key]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div>
            <Field
              label={place ? say("Where it is now, if that changed") : say("Where it is")}
              description={say(
                "An address, a postcode, or a town with its country. For the exact spot, paste the position a map shows, like 55.9533, -3.1883.",
              )}
            >
              {(a11y) => (
                <Input
                  {...a11y}
                  value={at}
                  maxLength={300}
                  onChange={(e) => setAt(e.target.value)}
                  className="w-full"
                />
              )}
            </Field>
            <div role="status" className="mt-2 min-h-5 text-sm text-ink2">
              {text && looking && <span className="text-ink3">{say("Looking…")}</span>}
              {text && found && !looking && <Found found={found} onGetLists={setLists} />}
            </div>
          </div>
          {(text || !place) && (
            <SettingRow
              label={say("Keep the exact spot")}
              description={
                spot
                  ? say("As exact as what you typed.")
                  : say("PM keeps the town and nothing closer.")
              }
              spacing="none"
            >
              {(a11y) => <Toggle {...a11y} checked={spot} onChange={setChosen} />}
            </SettingRow>
          )}
          {error && <Callout size="md">{error}</Callout>}
        </div>
      </Dialog>
      {lists != null && (
        <MapDataWindow
          country={lists}
          onClose={() => {
            setLists(null);
            setLooks((n) => n + 1);
          }}
        />
      )}
    </>
  );
}

/** What PM makes of the words, before they are kept. */
function Found({
  found,
  onGetLists,
}: {
  found: FoundPlace;
  onGetLists: (country: string) => void;
}) {
  switch (found.what) {
    case "here":
      return (
        <p>
          {found.town
            ? sayWith("Found in <b>{town}</b>.", { b: bold, town: found.town })
            : say("Found.")}{" "}
          <span className="text-ink3">
            {found.exact === "spot"
              ? say("PM knows the exact spot.")
              : found.exact === "postcode"
                ? say("PM knows the area of its postcode.")
                : say("PM knows the town only.")}
          </span>
        </p>
      );
    case "needs":
      return (
        <div className="flex flex-wrap items-center gap-2">
          <p>{say("PM needs its lists of postcodes and towns to find that.")}</p>
          <Button size="sm" variant="secondary" onClick={() => onGetLists(found.country)}>
            {say("Get the lists")}
          </Button>
        </div>
      );
    case "unknown":
      return (
        <p>
          {say("PM can't tell where that is. Add the town or the country, or paste the position.")}
        </p>
      );
    case "no_town":
      return <p>{say("There is no town near there. Keep the exact spot instead.")}</p>;
  }
}

function JoinDialog({
  gone,
  others,
  onClose,
  onJoin,
}: {
  gone: OwnPlace;
  others: OwnPlace[];
  onClose: () => void;
  onJoin: (keep: number) => void;
}) {
  const [keep, setKeep] = useState<number | null>(others.length === 1 ? others[0].id : null);
  return (
    <Dialog
      open
      onClose={onClose}
      widthClassName="max-w-md"
      title={say("Join two places")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={keep == null}
            onClick={() => keep != null && onJoin(keep)}
          >
            {sayAs("two places", "Join")}
          </Button>
        </>
      }
    >
      <p className="mt-2 text-sm leading-relaxed text-ink3">
        {sayWith(
          "For a place that is on your list twice. <b>{name}</b> goes, and the one you choose keeps its name. PM keeps the more exact position of the two.",
          { b: bold, name: gone.name },
        )}
      </p>
      <Field label={say("Keep this place")} className="mt-4">
        {(a11y) => (
          <Select
            {...a11y}
            value={keep ?? ""}
            onChange={(e) => setKeep(e.target.value ? Number(e.target.value) : null)}
            className="w-full"
          >
            <option value="">{say("Choose a place…")}</option>
            {others.map((place) => (
              <option key={place.id} value={place.id}>
                {place.town ? `${place.name} (${place.town})` : place.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </Dialog>
  );
}
