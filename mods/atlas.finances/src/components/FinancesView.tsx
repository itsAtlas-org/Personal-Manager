// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: what the subscriptions come to, the ones that go on with the next charge first, and the ones
// that were stopped.

import { useMemo, useState, type ReactNode } from "react";
import { Button, Callout, ConfirmDialog } from "../../../../src/kit";
import { todayIso } from "../../../../src/kit/lib/dateField";
import { formatDateOnly } from "../../../../src/kit/lib/format";
import { useNowTick } from "../../../../src/kit/lib/useNowTick";
import { currencyText, homeCurrency, moneyText } from "../../../../src/kit/lib/money";
import { offersOf } from "../money/google";
import { nextCancelBy, nextCharge } from "../money/recur";
import { totals } from "../money/totals";
import type { Day, MoneyStore, Subscription, Waiting } from "../money/types";
import { suggest, type Found } from "../statement/suggest";
import { FromCalendar } from "./FromCalendar";
import { Group } from "./Group";
import { Changed, WhereTheyAre } from "./InGoogle";
import { StatementButton, type StatementFile } from "./StatementButton";
import { StatementForm } from "./StatementForm";
import { FoundInStatements, StatementMonths } from "./Statements";
import { SubscriptionForm } from "./SubscriptionForm";
import { useMoney } from "./useMoney";
import { dayText, rhythmText } from "./words";
import { say, sayCount } from "../../../../src/kit/lib/words";

const LOCKED = say(
  "Finances couldn't read your subscriptions, so it has left them as they are. Open this tab again, or update Finances, to try again.",
);

export function FinancesView({ store }: { store: MoneyStore }) {
  const { ready, subscriptions, waiting, locked, google, statements } = useMoney(store);
  const today = todayIso(useNowTick());
  /** The form is open: on one of them, or on a new one. */
  const [editing, setEditing] = useState<Subscription | "new" | null>(null);
  /** The form is open on an event that was brought in. */
  const [finishing, setFinishing] = useState<Waiting | null>(null);
  /** The form is open on payments that look like one. */
  const [changing, setChanging] = useState<Found | null>(null);
  /** A statement file that was chosen, until it is added. */
  const [file, setFile] = useState<StatementFile | null>(null);
  const [deleting, setDeleting] = useState<Subscription | null>(null);

  const going = subscriptions
    .filter((s) => s.stopped === null)
    .map((sub) => ({ sub, next: nextCharge(sub, today) }))
    .sort((a, b) => (a.next < b.next ? -1 : a.next > b.next ? 1 : 0));
  const stopped = subscriptions
    .filter((s) => s.stopped !== null)
    .sort((a, b) => ((a.stopped ?? "") < (b.stopped ?? "") ? 1 : -1));
  const offers = offersOf(subscriptions, google.changes);
  const found = useMemo(
    () => suggest(statements.payments, subscriptions, statements.answered),
    [statements, subscriptions],
  );
  const newest = subscriptions[subscriptions.length - 1];
  const currency = newest?.currency ?? homeCurrency(navigator.languages);

  const page = () => {
    if (!ready) return <p className="text-sm text-ink3">{say("Opening your subscriptions…")}</p>;
    if (locked) {
      return (
        <Callout tone="warning" size="md">
          {LOCKED}
        </Callout>
      );
    }
    const add = (
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setEditing("new")}>
          {say("Add a subscription")}
        </Button>
        <Button data-help="finances-import" onClick={() => store.pick()}>
          {say("Bring in from a calendar")}
        </Button>
        {!statements.locked && <StatementButton onOpen={setFile} onProblem={store.say} />}
      </div>
    );
    const papers = statements.payments.length > 0;
    if (subscriptions.length === 0 && waiting.length === 0 && !papers) {
      return (
        <div data-help="finances-subscriptions" className="space-y-4">
          <h2 className="pm-h2 font-head text-xl font-semibold text-ink">
            {say("No subscriptions yet")}
          </h2>
          <p className="max-w-prose text-sm leading-relaxed text-ink3">
            {say(
              "Add what you pay for again and again, bring it in from a calendar that has it, or add a bank statement and Finances looks for it there. It adds it all up and puts the next charges on PM's Calendar.",
            )}
          </p>
          {add}
        </div>
      );
    }
    return (
      <div className="space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <Totals subscriptions={subscriptions} />
          {add}
        </div>
        {waiting.length > 0 && (
          <Group title={say("From your calendar")} help="finances-import">
            {waiting.map((w) => (
              <FromCalendar
                key={w.id}
                waiting={w}
                today={today}
                currency={currency}
                onAdd={(draft) => store.finish(w.id, draft)}
                onEdit={() => setFinishing(w)}
                onLeaveOut={() => store.leaveOut(w.id)}
              />
            ))}
          </Group>
        )}
        <FoundInStatements
          found={found}
          onAdd={({ key, draft }) => store.addFound(key, draft)}
          onEdit={setChanging}
          onLeaveOut={({ key }) => store.notOne(key)}
        />
        {offers.length > 0 && (
          <Group title={say("Changed in Google Calendar")} help="finances-google">
            {offers.map((offer) => (
              <Changed key={offer.sub.id} offer={offer} store={store} />
            ))}
          </Group>
        )}
        {going.length > 0 && (
          <Group title={say("Coming up")} help="finances-subscriptions">
            {going.map(({ sub, next }) => (
              <Row
                key={sub.id}
                sub={sub}
                when={dayText(next, today)}
                more={<CancelBy sub={sub} today={today} />}
              >
                <Button
                  size="sm"
                  aria-label={say("Edit {name}", { name: sub.name })}
                  onClick={() => setEditing(sub)}
                >
                  {say("Edit")}
                </Button>
                <Button
                  size="sm"
                  variant="tertiary"
                  aria-label={say("Mark {name} as stopped", { name: sub.name })}
                  title={say("You have cancelled it")}
                  onClick={() => store.stop(sub.id)}
                >
                  {say("Mark stopped")}
                </Button>
              </Row>
            ))}
          </Group>
        )}
        {going.length > 0 && (
          <div data-help="finances-calendar">
            <WhereTheyAre store={store} />
          </div>
        )}
        {stopped.length > 0 && (
          <Group title={say("Stopped")} help="finances-subscriptions">
            {stopped.map((sub) => (
              <Row
                key={sub.id}
                sub={sub}
                when={say("since {date}", { date: formatDateOnly(sub.stopped ?? "") })}
              >
                <Button
                  size="sm"
                  aria-label={say("Start {name} again", { name: sub.name })}
                  onClick={() => setEditing(sub)}
                >
                  {say("Start again")}
                </Button>
                <Button
                  size="sm"
                  variant="tertiary"
                  aria-label={say("Delete {name}", { name: sub.name })}
                  onClick={() => setDeleting(sub)}
                >
                  {say("Delete")}
                </Button>
              </Row>
            ))}
          </Group>
        )}
        {statements.locked && (
          <Callout tone="warning">
            {say(
              "Finances couldn't read what came in from your statements, so it has left it as it is. Open this tab again, or update Finances, to try again.",
            )}
          </Callout>
        )}
        <StatementMonths payments={statements.payments} onForget={store.forgetAccount} />
      </div>
    );
  };

  return (
    <main
      aria-label={say("Finances")}
      className="pm-page pm-scrollbars min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
    >
      <div className="mx-auto max-w-[46rem] px-4 pb-12 pt-5">{page()}</div>
      {editing !== null && (
        <SubscriptionForm
          sub={editing === "new" ? null : editing}
          today={today}
          currency={currency}
          onClose={() => setEditing(null)}
          onSave={(draft) => {
            if (editing === "new") store.add(draft);
            else store.change(editing.id, draft);
            setEditing(null);
          }}
        />
      )}
      {finishing !== null && (
        <SubscriptionForm
          sub={null}
          waiting={finishing}
          today={today}
          currency={currency}
          onClose={() => setFinishing(null)}
          onSave={(draft) => {
            store.finish(finishing.id, draft);
            setFinishing(null);
          }}
        />
      )}
      {changing !== null && (
        <SubscriptionForm
          sub={null}
          start={changing.draft}
          today={today}
          currency={currency}
          onClose={() => setChanging(null)}
          onSave={(draft) => {
            store.addFound(changing.key, draft);
            setChanging(null);
          }}
        />
      )}
      {file !== null && (
        <StatementForm
          file={file}
          statements={statements}
          currency={currency}
          onClose={() => setFile(null)}
          onSave={(layout, payments) => {
            store.addStatement(layout, payments);
            setFile(null);
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={say("Delete {x}?", { x: deleting?.name ?? "" })}
        confirmLabel={say("Delete")}
        danger
        initialFocus="cancel"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) store.remove(deleting.id);
          setDeleting(null);
        }}
      >
        {say("It goes for good.")}
      </ConfirmDialog>
    </main>
  );
}

function Totals({ subscriptions }: { subscriptions: readonly Subscription[] }) {
  const found = totals(subscriptions);
  if (found.length === 0)
    return <p className="text-sm text-ink3">{say("Nothing goes on at the moment.")}</p>;
  return (
    <dl data-help="finances-totals" className="flex flex-wrap gap-x-10 gap-y-3">
      {found.map(({ currency, month, year }) => (
        <div key={currency}>
          <dt className="text-xs text-ink3">
            {sayCount(found.length, "All together", "All in {currency}", {
              currency: currencyText(currency),
            })}
          </dt>
          <dd className="font-num text-2xl font-semibold text-ink">
            {moneyText(month, currency)}
            <span className="ml-1 text-sm font-normal text-ink3">{say("a month")}</span>
          </dd>
          <dd className="font-num text-sm text-ink3">
            {say("{year} a year", { year: moneyText(year, currency) })}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CancelBy({ sub, today }: { sub: Subscription; today: Day }) {
  const day = nextCancelBy(sub, today);
  if (day === null) return null;
  return <p>{say("Last day to cancel: {day}", { day: dayText(day, today) })}</p>;
}

function Row({
  sub,
  when,
  more,
  children,
}: {
  sub: Subscription;
  when: string;
  more?: ReactNode;
  /** Its buttons. */
  children: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-xs text-ink3">
        <h3 className="break-words font-head text-base font-semibold text-ink">{sub.name}</h3>
        <p>
          <span className="font-num">{moneyText(sub.amount, sub.currency)}</span>
          {" · "}
          {rhythmText(sub)}
        </p>
        {more}
        {sub.note !== "" && <p className="break-words">{sub.note}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <p className="font-num text-sm text-ink2">{when}</p>
        <div className="flex gap-1">{children}</div>
      </div>
    </li>
  );
}
