// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The record's Sources section (spec 7.2, 7.3, 7.5, 9.1): where the person's details came from, and
// for each linked account one row with its "In Google Contacts" (or iCloud Contacts)
// switch. The row says what is true of that link now: in sync (with a switch), copied once (no
// switch), not syncing, waiting to send, waiting to delete, checking whether the provider has a
// contact PM created (with Retry once a complete listing missed it), or deleted there (with its
// answers). A write Google would not keep is named under the row, by field and never by value.
//
// Switching a row ON is offered only for an account signed in with sending on. Switching OFF always
// asks: PM stops sending and receiving for them, and a tick can also delete the contact there (P2).
// Neither sends anything itself: each queues a change that the outbound pass sends when the account
// is sending. A person in Trash has no switches: Restore comes first. Two people merged into one can
// have two contacts on one account: each has a row, and its switch is that contact's alone.
//
// An account kept in sync that the person isn't in has a row too, whether or not PM is sending to it:
// with sending off the switch waits, and the row says for what.
//
// PM only reads Outlook, so an Outlook row has no switch, and an account the person isn't in no row.

import { useId, useRef, useState } from "react";
import {
  cantGoOnWords,
  checkingWords,
  didntKeepWords,
  needsReconnect,
  notSendingWords,
  sourceKind,
  sourceWords,
  stillWaitingWords,
  switchOffWords,
  type SendGate,
  type SourceRowKind,
} from "../../lib/contactsWords";
import { canSendTo, contactsBookName } from "../../lib/contactsProvider";
import { sourceLine } from "../../lib/personRecord";
import type { Person, PersonSource } from "../../lib/types";
import { Button, ConfirmDialog, Toggle } from "../ui";
import { DeletedRow } from "./ChangesToCheck";
import { DeleteThereTick } from "./DeleteThereTick";
import { gateOf, keptInSync, statusOf, type ContactsState } from "./useContactsState";
import { useContactsWrites } from "./useContactsWrites";
import { say } from "../../kit/lib/words";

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
  // An account the person has no link on: the row that turns it on for them (P1).
  const linked = new Set(rows.map((s) => `${s.provider}:${s.account}`));
  const offers = trashed
    ? []
    : keptInSync(contacts).filter(
        (a) => canSendTo(a.provider) && !linked.has(`${a.provider}:${a.email}`),
      );
  /** The person's contacts on one account whose switch is on. */
  const onAt = (s: PersonSource) =>
    rows.filter(
      (r) =>
        r.provider === s.provider &&
        r.account === s.account &&
        (r.state === "linked" || r.state === "pending_create"),
    );
  /** ", 1 of 2" for a switch that shares its account with another: they would read the same. */
  const which = (s: PersonSource) => {
    const there = rows.filter((r) => r.provider === s.provider && r.account === s.account);
    return there.length > 1
      ? say(", {x} of {n}", { x: there.indexOf(s) + 1, n: there.length })
      : "";
  };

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

  // The delete tick is for a link that exists at the provider and an account that is sending.
  const offersDelete =
    switching !== null &&
    switching.state === "linked" &&
    contacts.isSendingFor(switching.provider, switching.account);

  const others = switching ? onAt(switching).filter((s) => s.id !== switching.id).length : 0;

  const switchOn = (provider: string, acct: string, link: number | null) =>
    void act(() => writes.switchPerson(provider, person.id, acct, link, true, false));

  async function confirmOff() {
    if (!switching) return;
    const s = switching;
    const withTick = tick && s.state === "linked" && contacts.isSendingFor(s.provider, s.account);
    setBusy(true);
    const ran = await act(() =>
      writes.switchPerson(s.provider, person.id, s.account, s.id, false, withTick),
    );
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
          // A row reads as synced, or waiting to send, whether or not anything is sent: say so where
          // it isn't.
          const gate = gateOf(contacts, s.provider, s.account);
          const notSending =
            (kind === "synced" || kind === "unsent") && acct && !trashed && gate !== "open"
              ? notSendingWords(acct, gate, needsReconnect(acct, statusOf(contacts.statuses, acct)))
              : null;
          // A change waiting on an account PM is sending to: why the last try didn't send it.
          const stillWaiting =
            s.dirty && (kind === "synced" || kind === "unsent") && !trashed && gate === "open"
              ? stillWaitingWords(
                  s.provider,
                  statusOf(contacts.statuses, { provider: s.provider, email: s.account }),
                )
              : null;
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
                  gate={gate}
                  busy={trashed || pending}
                  onAnswer={(a) => void act(() => writes.answerDeleted(s.id, a))}
                />
              ) : (
                <AccountRow
                  source={s}
                  kind={kind}
                  trashed={trashed}
                  pending={pending}
                  gate={gate}
                  which={which(s)}
                  onSwitchOn={() => switchOn(s.provider, s.account, s.id)}
                  onSwitchOff={() => {
                    setTick(false);
                    setSwitching(s);
                  }}
                  onRetry={() => void act(() => writes.retryCreate(s.id))}
                />
              )}
              {notSending && <span className="text-xs text-ink3">{notSending}</span>}
              {stillWaiting && <span className="text-xs text-ink3">{stillWaiting}</span>}
              {s.didnt_keep && s.didnt_keep.length > 0 && (
                <span className="text-xs text-ink3">
                  {didntKeepWords(s.provider, s.didnt_keep)}
                </span>
              )}
            </li>
          );
        })}
        {offers.map((a) => (
          <OfferRow
            key={`offer:${a.provider}:${a.email}`}
            provider={a.provider}
            account={a.email}
            pending={pending}
            gate={gateOf(contacts, a.provider, a.email)}
            reconnect={needsReconnect(a, statusOf(contacts.statuses, a))}
            onSwitchOn={() => switchOn(a.provider, a.email, null)}
          />
        ))}
      </ul>
      <ConfirmDialog
        open={switching !== null}
        title={say("Switch off {contactsBookName} for {displayName}?", {
          contactsBookName: contactsBookName(switching?.provider ?? "google"),
          displayName: person.display_name,
        })}
        confirmLabel={say("Switch off")}
        busy={busy}
        initialFocus="cancel"
        helpId="people-record"
        onConfirm={() => void confirmOff()}
        onClose={() => {
          setSwitching(null);
          setTick(false);
        }}
      >
        <p>{switching && switchOffWords(switching, others, offersDelete)}</p>
        {switching && offersDelete && (
          <DeleteThereTick
            provider={switching.provider}
            one={others > 0}
            account={switching.account}
            checked={tick}
            onChange={setTick}
            disabled={busy}
          />
        )}
      </ConfirmDialog>
    </>
  );
}

/** An account the person isn't in. While PM isn't sending to it nobody can be added, so the switch waits
 *  and the row says for what. */
function OfferRow({
  provider,
  account,
  pending,
  gate,
  reconnect,
  onSwitchOn,
}: {
  provider: string;
  account: string;
  pending: boolean;
  gate: SendGate;
  /** The account needs its sign-in again, which comes before anything else. */
  reconnect: boolean;
  onSwitchOn: () => void;
}) {
  const why = useId();
  const waits = gate !== "open";
  return (
    <li className="flex items-center justify-between gap-3">
      <span className="min-w-0 break-words">
        {say("Not in {provider} ({account})", { provider: contactsBookName(provider), account })}
        {waits && (
          <span id={why} className="block text-xs text-ink3">
            {cantGoOnWords(gate, account, reconnect)}
          </span>
        )}
      </span>
      <Toggle
        checked={false}
        ariaLabel={say("In {provider} ({account})", {
          provider: contactsBookName(provider),
          account,
        })}
        aria-describedby={waits ? why : undefined}
        disabled={pending || waits}
        onChange={onSwitchOn}
      />
    </li>
  );
}

function AccountRow({
  source,
  kind,
  trashed,
  pending,
  gate,
  which,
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
  /** Told apart from their other contact on the account, for a screen reader; "" for the only one. */
  which: string;
  onSwitchOn: () => void;
  onSwitchOff: () => void;
  onRetry: () => void;
}) {
  const acct = source.account;
  const label = say("In {provider} ({acct}){which}", {
    provider: contactsBookName(source.provider),
    acct,
    which,
  });
  // On: a live link and one waiting to be created. Off: a switched-off link and a delete not yet sent.
  // No switch: a copy (nothing syncs) and a link whose account isn't signed in. A Google create that was
  // sent and isn't found yet has one that waits, disabled, until it links or Retry is offered; switching
  // it off then gives the create up. iCloud's never offers Retry (the next pass looks for the card by its
  // name), and nothing looks while PM isn't sending, so that one can be given up at any time.
  const staysOn = kind === "synced" || kind === "paused" || kind === "unsent";
  const off =
    kind === "waiting_delete" ||
    (kind === "not_syncing" && (source.state === "local_only" || source.state === "ignored"));
  const cantGoOn = off && gate !== "open";
  const checking = kind === "checking";
  const canGiveUp = checking && (source.retry === true || source.provider === "icloud");
  const hasSwitch = canSendTo(source.provider) && (staysOn || off || checking);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className="min-w-0 break-words">
        {sourceWords(source, kind)}
        {kind === "checking" && source.retry && (
          <>
            {" "}
            <Button variant="secondary" size="xs" disabled={trashed || pending} onClick={onRetry}>
              {say("Retry")}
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
              ? checkingWords(source.provider)
              : cantGoOn
                ? cantGoOnWords(gate, acct)
                : undefined
          }
          onChange={() => (staysOn || checking ? onSwitchOff() : onSwitchOn())}
        />
      )}
    </div>
  );
}
