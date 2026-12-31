// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every place one document's file lives (#710/#711).
//
// Before #711 this component would have had nothing to say: a document was its location, so "where
// is this" was one line and the row already carried it. Now one file reached through two Google
// accounts, or as both a shared-drive item and something shared with you, is ONE document with two
// places — and the two differ in exactly the ways that matter when you are deciding whether to
// delete something: which account, which folder, which path, whether PM can still reach it.
//
// Two rules it exists to keep:
//
//   * **A single place renders nothing.** The provenance line beside it already says where the file
//     is, and "In 1 place" under it would be chrome restating the row. This only appears when there
//     is genuinely something the row cannot show.
//   * **The anchor is an ordering, not a verdict.** It is shown first because it is the id PM
//     assigned at birth, and that makes the list stable between sessions. It is NOT the good copy,
//     the primary, or the one to keep — a document is as reachable as its best place, and the anchor
//     is routinely the dead one.

import { useEffect, useState } from "react";

import { documentLocations } from "../lib/ipc";
import { formatDateTime } from "../lib/format";
import { documentBreadcrumb, sourceLabel } from "../lib/sourceLabel";
import type { DocumentLocation } from "../lib/types";
import { DocumentBreadcrumb } from "./DocumentBreadcrumb";
import { Collapsible } from "./ui";
import { say } from "../kit/lib/words";

/** What PM can currently do at one place, in the words a person would use. `null` for a healthy one
 *  — a badge on every row that mostly says "fine" trains people to stop reading badges. */
function reachability(state: DocumentLocation["state"]): string | null {
  switch (state) {
    case "unreachable":
      return say("can’t reach it just now");
    case "source_missing":
      return say("not there any more");
    default:
      return null;
  }
}

/** One place: which account it is in, the folders it sits in there, and anything wrong with it. */
function PlaceRow({ place }: { place: DocumentLocation }) {
  const problem = reachability(place.state);
  // An empty trail is a file at the top of a tracked folder. Passing none lets the crumbs name that
  // folder, which is all that tells two such places apart.
  const trail = place.source_folder_path?.length ? place.source_folder_path : null;
  const doc = {
    source_id: place.source_id,
    source_folder_path: trail,
    source_parent_folder_name: place.source_parent_folder_name,
    // A location is always a connector's, so these two only satisfy the shared shape: with no crumbs
    // at all, they make the line under the account the address.
    source_type: "index_only" as const,
    source_path: null,
    external_ref: place.external_ref,
  };
  // With no folder to name, "Shared with you" or "This device" is all the crumbs can say, so the
  // address goes under them.
  const address =
    !trail && !place.source_parent_folder_name && documentBreadcrumb(doc).length > 0
      ? place.external_ref
      : null;
  return (
    <li className="border-t border-border py-1.5 first:border-t-0">
      {/* The account only: the lines under it name the folder, or else give the address. */}
      <p className="break-words text-xs text-ink2">
        {sourceLabel({ source_id: place.source_id }) ?? place.source_id}
      </p>
      {/* Each place's OWN trail (#736), which is the whole reason a place is worth showing: the same
          Drive file is `My Drive › Projects › Q3` to its owner and `Shared with you › crisis` to
          whoever it was shared with, and until this line the two copies read identically on the one
          screen that asks you to delete one of them. */}
      <DocumentBreadcrumb doc={doc} className="mt-0.5" />
      {address && <p className="mt-0.5 break-words text-xs text-ink3">{address}</p>}
      <p className="mt-0.5 text-xs text-ink3">
        {place.source_modified_at && (
          <>
            {say("Changed {sourceModifiedAt}", {
              sourceModifiedAt: formatDateTime(place.source_modified_at),
            })}
          </>
        )}
        {place.source_modified_at && problem && " · "}
        {problem && <span className="text-[var(--st-due)]">{problem}</span>}
      </p>
    </li>
  );
}

/**
 * The places one document's file lives, folded away until asked for.
 *
 * Fetched per document rather than carried on the `Document` row: the Documents list loads hundreds
 * of rows at a time and none of them need this, so putting it on the row would make every list query
 * pay for a join that two surfaces use.
 */
export function DocumentPlaces({ docId }: { docId: number }) {
  const [places, setPlaces] = useState<DocumentLocation[]>([]);

  useEffect(() => {
    let alive = true;
    documentLocations(docId)
      .then((p) => {
        if (alive) setPlaces(p);
      })
      // Silent: this is supplementary detail on a surface that already works without it, and an
      // error line here would be louder than the thing it is apologising for.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [docId]);

  if (places.length < 2) return null;
  return (
    <Collapsible
      title={
        <span className="text-xs text-ink3">{say("In {n} places", { n: places.length })}</span>
      }
      defaultOpen={false}
      className="mt-2"
    >
      <ul className="mt-1">
        {places.map((place) => (
          <PlaceRow key={place.source_id} place={place} />
        ))}
      </ul>
    </Collapsible>
  );
}
