// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An address's (or a "where they are now" entry's) pin on the record: how exact it is ("Pinned to the
// building", "Pinned to the town"), with the credit OpenStreetMap asks for. Nothing for a row with no
// pin: the online address search that made them was taken out (#1306), so only stored ones show. A
// pin is PM's alone: it settles the person's time difference, and is kept for the World Map when it
// comes.

import { OSM_CREDIT, pinLine } from "../../lib/places";
import type { PersonDetail } from "../../lib/types";

export function AddressPin({ d }: { d: PersonDetail }) {
  if (!d.place) return null;
  return (
    <p className="mt-1 text-xs text-ink3">
      {pinLine(d.place)}
      {d.place.source === "photon" && <span>. {OSM_CREDIT}</span>}
    </p>
  );
}
