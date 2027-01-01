// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The files a person chose, read on this computer: every zip of a Google Photos export, the one file a phone's
// Timeline makes, the zips of a Snapchat export, or the table of a flight log. Only the small files with words in
// them are opened, never a picture, and of Snapchat's only the two with places: the others hold chats and friends.

import { ZipError, zipEntries, zipText, type ZipEntry } from "../../../../src/kit/lib/zip";
import { flightLog, type FlightLog } from "./flightLog";
import { isOwnFile, readOwn, type OwnFile } from "./ownFile";
import {
  photoMoment,
  timeline,
  type Flown,
  type Found,
  type Moment,
  type Move,
  type Slept,
} from "./moments";
import { isSnapchatFile, snapchatPlaces } from "./snapchat";
import { say } from "../../../../src/kit/lib/words";

/** Something about the file, in words for the person. */
export class ExportError extends Error {}

const BROKEN = say("That zip file is damaged or wasn't downloaded completely. Download it again.");

export interface Reading {
  /** What was looked at so far, of how many. */
  onProgress: (done: number, all: number) => void;
  /** Whether the person stopped it. */
  stopped: () => boolean;
}

export interface Exported extends Required<Found> {
  /** How many pictures' files were read, and Snapchat's memories, with or without a place. */
  photos: number;
  /** What the flight logs hold, together, or null when none was among the files. */
  log: FlightLog | null;
  /** What a file of Travel's own holds, or null when none was among the files. */
  own: OwnFile | null;
  /** One of the zips has a folder for Timeline with nothing in it. */
  hollow: boolean;
}

const NOTHING = say(
  "There is nothing in that file that Travel can read. It takes the zip files of a Google Photos or Snapchat export, the Timeline file from your phone, and a .csv file from OpenFlights or myFlightradar24.",
);
/** What Google Takeout makes on the web since Timeline moved to the phone. */
export const HOLLOW = say(
  "There is no Timeline data in that file. Google Takeout on the web doesn't have it any more, only your phone does. Export it there and choose that file.",
);
const NO_PLACES = say(
  "There are no places in that Snapchat export. When you ask Snapchat for your data, choose the locations and the memories, and switch on Export JSON Files.",
);
const NEWER = say(
  "That file of trips can't be read. It is from a newer Travel, or something in it was changed. Update Travel and try again.",
);
const TOO_LARGE = say("That file is too large for a Timeline file.");
const NO_TIMELINE = say("That isn't a Timeline file from Google.");
const TGZ = say("Travel can't open .tgz files. When you make the export, choose .zip.");

const NO_LOG = say(
  "That .csv file isn't a list of flights. Its first line has to name the columns, with Date, From and To among them.",
);

/** A picture's file is about 1 KB. */
const PHOTO_MOST = 1024 * 1024;
/** Twenty years of Timeline are about 100 MB. */
const TIMELINE_MOST = 400 * 1024 * 1024;
/** A line is about 200 bytes. */
const LOG_MOST = 20 * 1024 * 1024;
/** Files read at the same time. */
const AT_ONCE = 24;

const json = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** The monthly files of Timeline in an older Takeout. Its Records.json holds every single measurement, which
 *  says no more about the days. */
const isTimelineFile = (name: string): boolean =>
  /\/(?:\d{4}_[A-Z]+|Timeline|location-history)\.json$/i.test(name);

/** A folder or a file that Google Takeout makes for Timeline, whether or not anything is in it. */
const isForTimeline = (name: string): boolean =>
  /(?:^|\/)(?:Timeline|Location History|Standortverlauf)|\/Timeline Edits\.json$/i.test(name);

const joined = (a: OwnFile | null, b: OwnFile): OwnFile => ({
  trips: [...(a?.trips ?? []), ...b.trips],
  faults: [...(a?.faults ?? []), ...b.faults],
});

const together = (a: FlightLog, b: FlightLog): FlightLog => ({
  flights: [...a.flights, ...b.flights],
  undated: a.undated + b.undated,
  unplaced: a.unplaced + b.unplaced,
  unknown: new Set([...a.unknown, ...b.unknown]),
});

/** Read the files, or say in words (`ExportError`) why one of them can't be. Null when it was stopped. */
export async function readExport(
  files: readonly File[],
  reading: Reading,
): Promise<Exported | null> {
  try {
    return await readAll(files, reading);
  } catch (error) {
    throw error instanceof ZipError ? new ExportError(BROKEN) : error;
  }
}

async function readAll(
  files: readonly File[],
  { onProgress, stopped }: Reading,
): Promise<Exported | null> {
  const moments = new Map<string, Moment>();
  const flights = new Map<string, Flown>();
  const nights = new Map<string, Slept>();
  const moves = new Map<string, Move>();
  let log: FlightLog | null = null;
  let own: OwnFile | null = null;
  let photos = 0;
  let expected = false;
  let timelines = 0;
  let snapchat = false;
  const take = (found: Required<Found>) => {
    timelines += found.moments.length + found.flights.length;
    for (const moment of found.moments) moments.set(moment.key, moment);
    for (const f of found.flights) flights.set(`${f.day} ${f.time}`, f);
    for (const m of found.moves) moves.set(`${m.left} ${m.by}`, m);
    for (const night of found.nights) {
      if (night.minutes > (nights.get(night.day)?.minutes ?? 0)) nights.set(night.day, night);
    }
  };
  /** False when it isn't one of Snapchat's. */
  const takeSnapchat = (raw: unknown): boolean => {
    const found = snapchatPlaces(raw);
    if (found === null) return false;
    snapchat = true;
    photos += found.memories;
    for (const moment of found.moments) moments.set(moment.key, moment);
    return true;
  };

  const work: { file: File; entry: ZipEntry }[] = [];
  for (const file of files) {
    if (/\.t(?:ar\.)?gz$/i.test(file.name)) throw new ExportError(TGZ);
    if (/\.csv$/i.test(file.name)) {
      const found = file.size > LOG_MOST ? null : flightLog(await file.text());
      if (found === null) throw new ExportError(NO_LOG);
      log = log === null ? found : together(log, found);
      continue;
    }
    if (!/\.zip$/i.test(file.name)) {
      if (file.size > TIMELINE_MOST) throw new ExportError(TOO_LARGE);
      const raw = json(await file.text());
      if (isOwnFile(raw)) {
        const trips = readOwn(raw);
        if (trips === null) throw new ExportError(NEWER);
        own = joined(own, trips);
        continue;
      }
      if (takeSnapchat(raw)) continue;
      const found = timeline(raw);
      if (found === null) throw new ExportError(NO_TIMELINE);
      take(found);
      continue;
    }
    const entries = await zipEntries(file, (name) => {
      expected ||= isForTimeline(name);
      return /\.json$/i.test(name);
    });
    const placed = entries.filter((entry) => isSnapchatFile(entry.name));
    work.push(...(placed.length > 0 ? placed : entries).map((entry) => ({ file, entry })));
  }

  let next = 0;
  let done = 0;
  const reader = async () => {
    while (next < work.length && !stopped()) {
      const { file, entry } = work[next];
      next += 1;
      const old = isTimelineFile(entry.name);
      const snaps = isSnapchatFile(entry.name);
      const text = await zipText(file, entry, old || snaps ? TIMELINE_MOST : PHOTO_MOST);
      const raw = text === null ? undefined : json(text);
      if (old) {
        const found = timeline(raw);
        if (found !== null) take(found);
      } else if (snaps) {
        takeSnapchat(raw);
      } else if (typeof raw === "object" && raw !== null && "photoTakenTime" in raw) {
        photos += 1;
        const moment = photoMoment(raw);
        if (moment !== null) moments.set(moment.key, moment);
      }
      done += 1;
      if (done % 200 === 0 || done === work.length) onProgress(done, work.length);
    }
  };
  onProgress(0, work.length);
  await Promise.all(Array.from({ length: AT_ONCE }, reader));
  if (stopped()) return null;
  const hollow = expected && timelines === 0;
  if (photos + moments.size + flights.size + moves.size === 0 && log === null && own === null)
    throw new ExportError(hollow ? HOLLOW : snapchat ? NO_PLACES : NOTHING);
  return {
    ...{ moments: [...moments.values()], flights: [...flights.values()] },
    ...{ nights: [...nights.values()], moves: [...moves.values()] },
    ...{ photos, log, own, hollow },
  };
}
