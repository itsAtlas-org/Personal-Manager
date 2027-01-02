// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The ways to put something into a set, and the windows they open.

import { useState } from "react";
import { Button } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import type { RememberStore } from "../recall/store";
import { ImportDialog } from "./ImportDialog";
import { CardDialog, DateDialog } from "./ItemDialog";
import { TakeDialog } from "./TakeDialog";
import { useRemember } from "./useRemember";

export function AddBar({
  store,
  into,
  bring = false,
}: {
  store: RememberStore;
  /** The set it goes into. Null for what belongs to none, which gets one when something is added. */
  into: string | null;
  /** Only what is written already, somewhere else. */
  bring?: boolean;
}) {
  const { coming } = useRemember(store);
  const [open, setOpen] = useState<"point" | "date" | "notes" | "file" | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <div data-help="remember-add" className="flex flex-wrap gap-2">
        {!bring && (
          <>
            <Button onClick={() => setOpen("point")}>{say("Something to know")}</Button>
            <Button onClick={() => setOpen("date")}>{say("A birthday or other day")}</Button>
            <Button onClick={() => store.pickPeople(into)}>{say("People")}</Button>
          </>
        )}
        <Button onClick={() => store.pickDocument(into)}>{say("From a document")}</Button>
        <Button onClick={() => setOpen("notes")}>{say("From notes")}</Button>
        <Button onClick={() => setOpen("file")}>{say("From Anki")}</Button>
      </div>
      {open === "point" && <CardDialog item={null} store={store} deck={into} onClose={close} />}
      {open === "date" && (
        <DateDialog item={null} coming={coming} store={store} deck={into} onClose={close} />
      )}
      {open === "file" && <ImportDialog store={store} onClose={close} />}
      {open === "notes" && (
        <TakeDialog
          paper={null}
          onClose={close}
          onAdd={(points) => {
            store.addPoints(into, points);
            close();
          }}
        />
      )}
    </>
  );
}
