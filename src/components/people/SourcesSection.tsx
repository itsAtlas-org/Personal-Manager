// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The record's Sources section (spec 7.2, 7.3, 7.5, 9.1): where the person's details came from, and
// for each Google account one row with its "In Google Contacts" switch. The row says what is true
// of that link now: in sync (with a switch), copied once (no switch), not syncing, waiting to send,
// waiting to delete, checking whether Google has a contact PM created (with Retry once a complete
// listing missed it), or deleted in Google (with its three answers). A write Google would not keep
// is named under the row, by field and never by value.
//
// Switching a row ON is offered only for an account signed in with sending on. Switching OFF always
// asks: PM stops sending and receiving for them, and a tick can also delete the contact at Google
// (P2). Neither sends anything itself: each queues a change that the outbound pass sends when the
// account is sending. A person in Trash has no switches: Restore comes first.

import { useRef, useState } from "react";
import {
  didntKeepWords,
  sourceKind,
  sourceWords,
  turnOnWords,
  type SendGate,
  type SourceRowKind,
} from "../../lib/contactsWords";
import { canSend } from "../../lib/contactsProvider";
import { sourceLine } from "../../lib/personRecord";
import type { Person, PersonSource } from "../../lib/types";
import { Button, ConfirmDialog, Toggle } from "../ui";
import { DeletedRow } from "./ChangesToCheck";
import { GoogleDeleteTick } from "./GoogleDeleteTick";
import { gateOf, sendingAddresses, type ContactsState } from "./useContactsState";
import { useContactsWrites } from "./useContactsWrites";

interface Props {
  person: Person;
  contacts: ContactsState;
  trashed: boolean;
  /** One write; the tab says its failure and reads the record again. Resolves to whether it worked. */
  run: (write: () => Promise<unknown>) => Promise<boolean>;
}

/** The account links worth a row: a tombstone is hidden when the account has a live link, and only
 *  one is kept of several. An account is its provider and address together, so a Google account and
 *  another provider's at the same address never hide each other's rows. */
function visible(sources: readonly PersonSource[]): PersonSource[] {
  const linked = sources.filter((s) => s.provider !== "vcard");
  const accountOf = (s: PersonSource) => `${s.provider}:${s.account}`;
  const live = new Set(linked.filter((s) => s.state !== "ignored").map(accountOf));
  const seen = new Set<string>();
  const out: PersonSource[] = [];
  for (const s of sources) {
    if (s.provider !== "vcard" && s.state === "ignored") {
      const key = accountOf(s);
      if (live.has(key) || seen.has(key)) continue;
      seen.add(key);
    }
    out.push(s);
  }
  return out;
}

export function SourcesSection({ person, contacts, trashed, run }: Props) {
  const writes = useContactsWrites();
  const [switching, setSwitching] = useState<PersonSource | null>(null);
  const [tick, setTick] = useState(false);
  const [busy, setBusy] = useState(false);
  // One answer in flight: a second click on the same button would reach the backend after the first
  // answer went through and come back refused ("already answered"), which reads as a failure.
  const [pending, setPending] = useState(false);
  const box = useRef<HTMLUListElement>(null);

  const accountOf = (provider: string, acct: string) =>
    contacts.accounts.find((a) => a.provider === provider && a.email === acct);
  const rows = visible(person.sources);
  // A sending account the person has no link on: the row that turns Google on for them (P1).
  const linked = new Set(rows.filter((s) => s.provider === "google").map((s) => s.account));
  const offers = trashed
    ? []
    : sendingAddresses(contacts, "google").filter((acct) => !linked.has(acct));

  /** After a row's own write, focus must not drop to the page if its control went with it. Resolves
   *  to whether the write was attempted: another answer in flight means it was not. */
  async function act(write: () => Promise<unknown>): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    try {
      await run(write);
    } finally {
      setPending(false);
    }
    const active = document.activeElement;
    if (!active || active === document.body) box.current?.focus();
    return true;
  }

  // The delete tick is for a link that exists in Google and an account that is sending.
  const offersDelete =
    switching !== null &&
    switching.state === "linked" &&
    contacts.isSendingFor(switching.provider, switching.account);

  // A create still waiting to be sent: there is no copy in Google to keep (spec 7.5).
  const unsent = switching !== null && switching.state === "pending_create" && switching.dirty;

  const switchOn = (acct: string) =>
    void act(() => writes.switchPerson(person.id, acct, true, false));

  async function confirmOff() {
    if (!switching) return;
    const s = switching;
    const withTick = tick && s.state === "linked" && contacts.isSendingFor(s.provider, s.account);
    setBusy(true);
    const ran = await act(() => writes.switchPerson(person.id, s.account, false, withTick));
    setBusy(false);
    // An answer already in flight means nothing was switched off: the question stays open.
    if (!ran) return;
    setSwitching(null);
    setTick(false);
  }

  return (
    <>
      <ul
        ref={box}
        tabIndex={-1}
        className="m-0 flex list-none flex-col gap-2 p-0 text-sm text-ink3 outline-none"
      >
        {rows.map((s) => {
          // A link on an account Contacts doesn't know (or before it has read) is drawn as the
          // plain line, never as a state PM can't vouch for.
          const acct = accountOf(s.provider, s.account);
          const kind = s.provider !== "vcard" && !acct ? "other" : sourceKind(s, acct);
          return (
            <li key={s.id} className="flex flex-col gap-1">
              {kind === "file" || kind === "other" ? (
                <span>{sourceLine(s)}</span>
              ) : kind === "gone" ? (
                <DeletedRow
                  name={null}
                  account={s.account}
                  provider={s.provider}
                  at={s.synced_at}
                  gate={gateOf(contacts, s.provider, s.account)}
                  busy={trashed || pending}
                  onAnswer={(a) => void act(() => writes.answerDeleted(s.id, a))}
                />
              ) : !canSend(s.provider) ? (
                // PM only reads iCloud: no switch, only what is true of the link.
                <span>{sourceWords(s, kind)}</span>
              ) : (
                <GoogleRow
                  source={s}
                  kind={kind}
                  trashed={trashed}
                  pending={pending}
                  gate={gateOf(contacts, s.provider, s.account)}
                  onSwitchOn={() => switchOn(s.account)}
                  onSwitchOff={() => {
                    setTick(false);
                    setSwitching(s);
                  }}
                  onRetry={() => void act(() => writes.retryCreate(s.id))}
                />
              )}
              {s.didnt_keep && s.didnt_keep.length > 0 && (
                <span className="text-xs text-ink3">{didntKeepWords(s.didnt_keep)}</span>
              )}
            </li>
          );
        })}
        {offers.map((acct) => (
          <li key={`offer:${acct}`} className="flex items-center justify-between gap-3">
            <span>{`Not in Google Contacts (${acct})`}</span>
            <Toggle
              checked={false}
              ariaLabel={`In Google Contacts (${acct})`}
              disabled={pending}
              onChange={() => switchOn(acct)}
            />
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={switching !== null}
        title={`Switch off Google Contacts for ${person.display_name}?`}
        confirmLabel="Switch off"
        busy={busy}
        initialFocus="cancel"
        helpId="people-record"
        onConfirm={() => void confirmOff()}
        onClose={() => {
          setSwitching(null);
          setTick(false);
        }}
      >
        <p>
          PM stops sending and receiving changes for them
          {switching ? ` on ${switching.account}` : ""}.{" "}
          {offersDelete
            ? "Google keeps its copy unless you tick the box below."
            : unsent
              ? "Nothing has been sent to Google for them yet."
              : "Google keeps its copy."}{" "}
          You can switch it on again later.
        </p>
        {switching && offersDelete && (
          <GoogleDeleteTick
            checked={tick}
            onChange={setTick}
            disabled={busy}
            accounts={[switching.account]}
          />
        )}
      </ConfirmDialog>
    </>
  );
}

function GoogleRow({
  source,
  kind,
  trashed,
  pending,
  gate,
  onSwitchOn,
  onSwitchOff,
  onRetry,
}: {
  source: PersonSource;
  kind: Exclude<SourceRowKind, "file" | "gone" | "other">;
  trashed: boolean;
  /** Another answer is on its way: every control waits for it. */
  pending: boolean;
  /** What to turn on before the switch can go on. */
  gate: SendGate;
  onSwitchOn: () => void;
  onSwitchOff: () => void;
  onRetry: () => void;
}) {
  const acct = source.account;
  const label = `In Google Contacts (${acct})`;
  // On: a live link and one waiting to be created. Off: a switched-off link and a delete not yet sent.
  // No switch: a copy (nothing syncs), a link whose account isn't signed in, and a create that was
  // sent and isn't found yet (its switch waits, disabled, until it links or Retry is offered; then
  // switching it off gives the create up).
  const staysOn = kind === "synced" || kind === "paused" || kind === "unsent";
  const off =
    kind === "waiting_delete" ||
    (kind === "not_syncing" && (source.state === "local_only" || source.state === "ignored"));
  const cantGoOn = off && gate !== "open";
  const checking = kind === "checking";
  const canGiveUp = checking && source.retry === true;
  const hasSwitch = staysOn || off || checking;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className="min-w-0 break-words">
        {sourceWords(source, kind)}
        {kind === "checking" && source.retry && (
          <>
            {" "}
            <Button variant="secondary" size="xs" disabled={trashed || pending} onClick={onRetry}>
              Retry
            </Button>
          </>
        )}
      </span>
      {hasSwitch && (
        <Toggle
          checked={staysOn || checking}
          ariaLabel={label}
          disabled={trashed || pending || (checking && !canGiveUp) || cantGoOn}
          title={
            checking && !canGiveUp
              ? "Checking whether Google has it."
              : cantGoOn
                ? `${turnOnWords(gate)} for ${acct} to switch this on.`
                : undefined
          }
          onChange={() => (staysOn || checking ? onSwitchOff() : onSwitchOn())}
        />
      )}
    </div>
  );
}
