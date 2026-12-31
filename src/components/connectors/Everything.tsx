// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Link everything at once": the form that asks Google or Microsoft for an account's calendar, contacts,
// files and mail in one page, with the right to change things there. It stands in a new account's card, over
// the tiles that link one thing at a time, and an account that doesn't let PM do everything yet offers the
// rest of it. What came of it is said per thing, because one can fail and leave the others linked.

import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import {
  ACCOUNT_SERVICES,
  GOOGLE_APIS,
  SERVICE_NAMES,
  googleApiPage,
  leftWords,
  outcomeWords,
  type SignInCompany,
} from "../../lib/everything";
import {
  accountsNotEverything,
  linkGoogleEverything,
  linkMicrosoftEverything,
  syncCalendar,
} from "../../lib/ipc";
import type { AccountLeft, AccountService, LinkedEverything } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { GoogleOwnProjectConnect } from "../GoogleOwnProjectConnect";
import { Button, Callout, Explain } from "../ui";

/** The one page, and what it came to. `onLinked`: the blocks of each service read their accounts again. */
export function useEverything(company: SignInCompany, onLinked: () => unknown) {
  const { busy, error, run } = useBusyRun();
  const [came, setCame] = useState<LinkedEverything | null>(null);
  const settle = useCallback(
    async (out: LinkedEverything) => {
      setCame(out);
      // Linking lists the calendars; their events come with a sync, which nobody waits for here.
      if (out.services.some((s) => s.service === "calendar" && s.came !== "not"))
        void syncCalendar().catch(() => {});
      await onLinked();
    },
    [onLinked],
  );
  const link = (services: AccountService[], email?: string) =>
    run(email ?? "new", async () => {
      setCame(null);
      await settle(
        company === "Google"
          ? await linkGoogleEverything(services, { email })
          : await linkMicrosoftEverything(services, email),
      );
    });
  return { busy, error, came, link, settle, clear: () => setCame(null) };
}
export type Everything = ReturnType<typeof useEverything>;

/** The accounts of a company that don't let PM do everything yet. Read again when `signal` changes, and when
 *  PM's window comes back to the front, as it does after a page in the browser. */
export function useAccountsLeft(company: SignInCompany, signal: unknown): AccountLeft[] {
  const [left, setLeft] = useState<AccountLeft[]>([]);
  useEffect(() => {
    let live = true;
    const read = () =>
      void accountsNotEverything()
        .then((all) => {
          if (live && Array.isArray(all))
            setLeft(all.filter((a) => a.company === company.toLowerCase()));
        })
        // It is an offer, not a state: without an answer it just isn't made.
        .catch(() => {});
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [company, signal]);
  return left;
}

/** What PM may do once everything is on, behind the ?. */
export function AboutEverything({ company }: { company: SignInCompany }) {
  return (
    <Explain title="What does everything include?">
      <p>
        PM may then see and change your calendar{company === "Google" ? ", contacts" : ""} and
        files, and read, {company === "Google" ? "file and send" : "and send"} your mail and make
        rules for it.
        {company === "Microsoft" && " Contacts are only read."} It is what PM would ask for later,
        one by one, as you turn each thing on.
      </p>
      <p>
        PM still changes and sends only what you tell it to, and nothing is sent without your press
        on Send. You can turn each thing off again in its own settings here.
      </p>
      {company === "Google" ? (
        <p>
          Google shows a box for each permission: leave them all ticked. Your Google project needs
          these turned on:{" "}
          {ACCOUNT_SERVICES.flatMap((s) => GOOGLE_APIS[s])
            .map((a) => a.name)
            .join(", ")}
          .
        </p>
      ) : (
        <p>
          For a work or school account an admin may have to approve it first, most often because of
          mail. If Microsoft refuses, try again without Mail.
        </p>
      )}
    </Explain>
  );
}

/** Which things, all ticked to begin with, and the button. */
export function EverythingForm({
  company,
  offered,
  account,
  waiting,
  disabled,
  onLink,
  onCancel,
  children,
}: {
  company: SignInCompany;
  offered: readonly AccountService[];
  /** Null for an account PM doesn't know yet. */
  account: string | null;
  waiting: boolean;
  disabled: boolean;
  onLink: (services: AccountService[]) => void;
  onCancel?: () => void;
  /** Another way in, told what is ticked. */
  children?: (wanted: AccountService[]) => ReactNode;
}) {
  const id = useId();
  const [without, setWithout] = useState<ReadonlySet<AccountService>>(new Set());
  const wanted = offered.filter((s) => !without.has(s));
  const all = wanted.length === ACCOUNT_SERVICES.length;
  return (
    <div className="flex flex-col gap-2">
      {offered.length > 1 && (
        <div role="group" aria-labelledby={`${id}-ticks`} className="conn-ticks">
          <span id={`${id}-ticks`} className="sr-only">
            What to link
          </span>
          {offered.map((s) => (
            <label key={s} className="flex items-center gap-2 text-sm text-ink2">
              <input
                type="checkbox"
                checked={!without.has(s)}
                disabled={disabled}
                onChange={(e) => {
                  const next = new Set(without);
                  if (e.currentTarget.checked) next.delete(s);
                  else next.add(s);
                  setWithout(next);
                }}
              />
              {SERVICE_NAMES[company][s]}
            </label>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          variant="primary"
          disabled={disabled || wanted.length === 0}
          onClick={() => onLink([...wanted])}
        >
          {waiting
            ? `Waiting for ${company}…`
            : account !== null
              ? "Allow all of it"
              : all
                ? "Link everything"
                : "Link these"}
        </Button>
        {onCancel && (
          <Button variant="tertiary" disabled={disabled} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <span className="text-xs text-ink3">
          {account !== null
            ? `${company} opens in your browser: pick ${account}.`
            : company === "Google"
              ? "Google asks once. Leave every box ticked."
              : "Microsoft asks once."}
        </span>
      </div>
      {children?.([...wanted])}
    </div>
  );
}

/** In a new account's card, over the tiles. */
export function NewEverything({
  company,
  everything,
}: {
  company: SignInCompany;
  everything: Everything;
}) {
  const { busy, link, settle, clear } = everything;
  return (
    <div data-help="connectors-everything" className="conn-everything">
      <p className="flex items-center gap-1 text-sm font-medium text-ink">
        Everything at once
        <AboutEverything company={company} />
      </p>
      <EverythingForm
        company={company}
        offered={ACCOUNT_SERVICES}
        account={null}
        waiting={busy === "new"}
        disabled={busy !== null}
        onLink={(services) => void link(services)}
      >
        {(wanted) =>
          company === "Google" &&
          wanted.length > 0 && (
            <GoogleOwnProjectConnect
              service="everything"
              disabled={busy !== null}
              connect={async (clientId, clientSecret, projectOf) => {
                clear();
                await settle(
                  await linkGoogleEverything(wanted, { email: projectOf, clientId, clientSecret }),
                );
              }}
              onConnected={() => {}}
            />
          )
        }
      </EverythingForm>
    </div>
  );
}

/** At the foot of an account's card: what it doesn't let PM do yet, and one press for all of it. */
export function RestOfAccount({
  company,
  account,
  left,
  everything,
}: {
  company: SignInCompany;
  account: string;
  left: AccountLeft["left"];
  everything: Everything;
}) {
  const [asking, setAsking] = useState(false);
  const { busy, link } = everything;
  return (
    <div data-help="connectors-everything" className="conn-foot">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="flex min-w-0 items-center gap-1 text-xs text-ink3">
          Not allowed yet: {leftWords(company, left)}.
          <AboutEverything company={company} />
        </p>
        {!asking && (
          <Button
            size="sm"
            aria-label={`Allow everything for ${account}`}
            onClick={() => setAsking(true)}
          >
            Allow everything
          </Button>
        )}
      </div>
      {asking && (
        <EverythingForm
          company={company}
          offered={left.map((l) => l.service)}
          account={account}
          waiting={busy === account}
          disabled={busy !== null}
          onLink={(services) => void link(services, account)}
          onCancel={() => setAsking(false)}
        />
      )}
    </div>
  );
}

/** What it came to, or why it failed. */
export function EverythingOutcome({
  company,
  everything: { came, error, clear },
}: {
  company: SignInCompany;
  everything: Everything;
}) {
  if (error)
    return (
      <Callout as="p" className="mb-3">
        {error}
      </Callout>
    );
  if (!came) return null;
  const { on, rest } = outcomeWords(company, came);
  const says = new Map(came.services.map((s) => [s.service, s.says]));
  return (
    <div role="status" className="conn-outcome">
      <div className="min-w-0 flex-1">
        {on && (
          <p className="text-ink2">
            <span aria-hidden>✓ </span>
            {on} of {came.email}: linked, with everything on.
          </p>
        )}
        {rest.map(({ service, text }) => {
          const page = company === "Google" ? googleApiPage(service, says.get(service)) : null;
          return (
            <p key={service}>
              {page ? (
                <>
                  {SERVICE_NAMES[company][service]} isn&rsquo;t linked: the {page.name} isn&rsquo;t
                  turned on in your Google project.{" "}
                  <a
                    href={page.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent-text underline hover:brightness-110"
                  >
                    Turn it on
                  </a>
                  , give it a minute, then press Allow everything.
                </>
              ) : (
                text
              )}
            </p>
          );
        })}
      </div>
      <Button variant="tertiary" size="sm" onClick={clear}>
        Close
      </Button>
    </div>
  );
}

/** Outside the accounts' own cards (the page sorted by kind): the accounts that don't let PM do everything
 *  yet, and a new one. */
export function EverythingHere({
  company,
  signal,
  onLinked,
}: {
  company: SignInCompany;
  signal: unknown;
  onLinked: () => unknown;
}) {
  const everything = useEverything(company, onLinked);
  const left = useAccountsLeft(company, signal);
  return (
    <div className="conn-cards mt-3">
      <EverythingOutcome company={company} everything={everything} />
      {left.map((a) => (
        <div key={a.email} role="group" aria-label={a.email} className="conn-card">
          <p className="conn-card-name">{a.email}</p>
          <RestOfAccount
            company={company}
            account={a.email}
            left={a.left}
            everything={everything}
          />
        </div>
      ))}
      <div role="group" aria-label={`A new ${company} account`} className="conn-card">
        <p className="conn-card-name">A new {company} account</p>
        <NewEverything company={company} everything={everything} />
      </div>
    </div>
  );
}
