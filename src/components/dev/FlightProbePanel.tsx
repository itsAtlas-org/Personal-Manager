// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Developer mode: the travel check's Step 0 probe (docs: travel-check spec, section 5). Does this
// vault's Gmail put flights in the calendar, do they carry both time zones, do their titles say
// "flight", and what does each flight rule find? Counts, zones and times only: the backend
// (`dev_flight_probe`) sends no title, place, guest or event id, so nothing here can show one.
// Read-only, like every DevPanel; it sits in the Developer tab, which App shows only in developer
// mode (`useDevMode`), so it works on the installed PM, where the real calendar is.

import { useCallback, useEffect, useState } from "react";
import { formatDateTime } from "../../lib/format";
import { devFlightProbe, locationZone } from "../../lib/ipc";
import { cityOf } from "../../lib/zoneLabel";
import { locationStatusText, wallClockText } from "../../lib/travelCheck";
import type {
  LocationState,
  DevFlightProbe,
  DevFlightProbeCounts,
  DevFlightProbeLeg,
  FlightLegKind,
} from "../../lib/types";
import { Button, SectionInfo } from "../ui";
import { DevPanel } from "./DevPanel";

/** Each count, in the order the questions are asked, with a plain label. */
const COUNTS: { key: keyof DevFlightProbeCounts; label: string }[] = [
  { key: "google_rows", label: "Google events" },
  { key: "google_with_a_zone", label: "Google events with a time zone" },
  { key: "gmail", label: "Added by Gmail" },
  { key: "gmail_both_zones", label: "Added by Gmail, with start and end time zones" },
  { key: "gmail_zones_differ", label: "Added by Gmail, start and end on different clocks" },
  { key: "gmail_flight_word", label: "Added by Gmail, title says “flight”" },
  { key: "gmail_flight_word_both_zones", label: "Added by Gmail, says “flight”, both time zones" },
  { key: "other_flight_word", label: "Other events whose title says “flight”" },
  {
    key: "other_flight_word_zones_differ",
    label: "Other “flight” events, start and end on different clocks",
  },
  { key: "rule_gmail", label: "Accepted: Gmail flight" },
  { key: "rule_gmail_zones", label: "Accepted: Gmail, two time zones" },
  { key: "rule_keyword", label: "Accepted: typed flight" },
];

/** A rule in words. */
function legKindText(kind: FlightLegKind): string {
  if (kind === "gmail") return "Gmail flight";
  if (kind === "gmail_zones") return "Gmail, two time zones";
  return "Typed flight";
}

/** An instant as DD-MM-YYYY and the locale's clock time in `zone`, or the raw value if unreadable. */
function when(iso: string, zone: string): string {
  const w = wallClockText(iso, zone);
  return w ? `${w.date} ${w.time}` : iso;
}

export function FlightProbePanel() {
  const [probe, setProbe] = useState<DevFlightProbe | null>(null);
  // What Rust remembers of the location (a `peek`: never a read), as zone names and a status.
  const [location, setLocation] = useState<LocationState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(() => {
    setBusy(true);
    setError(null);
    locationZone("peek")
      .then(setLocation)
      .catch(() => setLocation(null));
    devFlightProbe()
      .then(setProbe)
      .catch((e) => {
        setProbe(null);
        setError(String(e));
      })
      .finally(() => setBusy(false));
  }, []);
  useEffect(read, [read]);

  return (
    <DevPanel
      title="Travel check: flights in your calendar"
      helpId="dev-flights"
      subtitle="What your mirrored Google events say about flights, as counts. No titles, places or guests."
      actions={
        <Button variant="tertiary" onClick={read} disabled={busy}>
          {busy ? "Reading…" : "Read again"}
        </Button>
      }
    >
      {error && <p className="text-xs text-[var(--st-due)]">{error}</p>}
      {!probe && !error && <p className="text-xs text-ink3">Reading…</p>}
      {probe && <ProbeBody probe={probe} />}
      <p className="mt-3 text-xs text-ink3" data-testid="probe-location">
        Location:{" "}
        {location && location.status !== "not_opted_in"
          ? (locationStatusText(true, location, new Date()) ?? "off")
          : "off"}
      </p>
    </DevPanel>
  );
}

function ProbeBody({ probe }: { probe: DevFlightProbe }) {
  return (
    <div className="flex flex-col gap-3 text-xs">
      <SectionInfo title="How to read these counts">
        <ul className="list-disc space-y-0.5 pl-4 text-ink3">
          <li>
            “Recent” counts from the start of last month: every sync reads those events again, so
            their time zones are current. Older events get time zones only when Google changes them.
          </li>
          <li>
            If “Google events with a time zone” is 0 under Recent, sync once, then read again.
          </li>
          <li>
            Gmail flight: Gmail added it and the title says “flight”. Gmail, two time zones: Gmail
            added it and its start and end are on different clocks (trains too). Typed flight: an
            event you made with “flight” in the title and two different time zones.
          </li>
        </ul>
      </SectionInfo>
      <p className="text-ink3">
        Last full sync: {probe.last_sync ? formatDateTime(probe.last_sync) : "never"}
      </p>
      <table className="w-full border-collapse" aria-label="Event counts">
        <thead>
          <tr className="text-left text-ink3">
            <th rowSpan={2} className="py-1 align-bottom font-normal">
              Count
            </th>
            <th colSpan={2} className="py-1 text-center font-normal">
              Last 365 days
            </th>
            <th rowSpan={2} className="py-1 text-right align-bottom font-normal">
              Next 365 days
            </th>
          </tr>
          <tr className="border-b border-rule text-ink3">
            <th className="py-1 text-right font-normal">Recent</th>
            <th className="py-1 text-right font-normal">All</th>
          </tr>
        </thead>
        <tbody>
          {COUNTS.map(({ key, label }) => (
            <tr key={key} className="border-b border-rule last:border-0">
              <td className="py-1 text-ink3">{label}</td>
              <td className="py-1 text-right font-num text-ink">{probe.past_live[key]}</td>
              <td className="py-1 text-right font-num text-ink">{probe.past[key]}</td>
              <td className="py-1 text-right font-num text-ink">{probe.upcoming[key]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <LegsTable legs={probe.legs} />
    </div>
  );
}

function LegsTable({ legs }: { legs: DevFlightProbeLeg[] }) {
  if (legs.length === 0) {
    return <p className="text-ink3">No flights found from 30 days ago to 30 days ahead.</p>;
  }
  return (
    <table className="w-full border-collapse" aria-label="Flights found">
      <thead>
        <tr className="border-b border-rule text-left text-ink3">
          <th className="py-1 font-normal">Rule</th>
          <th className="py-1 font-normal">From</th>
          <th className="py-1 font-normal">Leaves (its time)</th>
          <th className="py-1 font-normal">To</th>
          <th className="py-1 font-normal">Lands (its time)</th>
        </tr>
      </thead>
      <tbody>
        {legs.map((leg) => (
          <tr
            key={`${leg.depart}|${leg.arrive}|${leg.from_zone}|${leg.to_zone}`}
            className="border-b border-rule last:border-0"
          >
            <td className="py-1 text-ink2">{legKindText(leg.kind)}</td>
            <td className="py-1 text-ink2" title={leg.from_zone}>
              {cityOf(leg.from_zone)}
            </td>
            <td className="py-1 font-num text-ink2">{when(leg.depart, leg.from_zone)}</td>
            <td className="py-1 text-ink2" title={leg.to_zone}>
              {cityOf(leg.to_zone)}
            </td>
            <td className="py-1 font-num text-ink2">{when(leg.arrive, leg.to_zone)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
