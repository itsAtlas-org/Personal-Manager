// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Link everything at once": the form that asks Google or Microsoft for an account's calendar, contacts,
// files and mail in one page, with the right to change things there. It stands in a new account's card, over
// the tiles that link one thing at a time, and an account that doesn't let PM do everything yet offers the
// rest of it. What came of it is said per thing, because one can fail and leave the others linked.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ACCOUNT_SERVICES,
  GOOGLE_APIS,
  SERVICE_NAMES,
  googleApiPage,
  leftWords,
  outcomeWords,
  type SignInCompany,
} from "../../lib/everything";
import { linkGoogleEverything } from "../../lib/ipc";
import type { AccountLeft, AccountService } from "../../lib/types";
import { GoogleOwnProjectConnect } from "../GoogleOwnProjectConnect";
import { Button, Callout, Explain } from "../ui";
import { useAccountsLeft, useEverything, type Everything } from "./useEverything";
import { say, sayCommas, sayWith } from "../../kit/lib/words";

/** What PM may do once everything is on, behind the ?. */
export function AboutEverything({ company }: { company: SignInCompany }) {
  return (
    <Explain title={say("What does everything include?")}>
      <p>
        {company === "Google"
          ? say(
              "PM may then see and change your calendar, contacts and files, make and share calendars, and read, file and send your mail and make rules for it. It is what PM would ask for later, one by one, as you turn each thing on.",
            )
          : company === "Microsoft"
            ? say(
                "PM may then see and change your calendar and files, and read, file and send your mail and make rules for it. Contacts are only read. It is what PM would ask for later, one by one, as you turn each thing on.",
              )
            : say(
                "PM may then see and change your calendar and files, and read, file and send your mail and make rules for it. It is what PM would ask for later, one by one, as you turn each thing on.",
              )}
      </p>
      <p>
        {say(
          "PM still changes and sends only what you tell it to, and nothing is sent without your press on Send. You can turn each thing off again in its own settings here.",
        )}
      </p>
      {company === "Google" ? (
        <p>
          {say(
            "Google shows a box for each permission: leave them all ticked. Your Google project needs these turned on: {join}.",
            {
              join: sayCommas(ACCOUNT_SERVICES.flatMap((s) => GOOGLE_APIS[s]).map((a) => a.name)),
            },
          )}
        </p>
      ) : (
        <p>
          {say(
            "For a work or school account an admin may have to approve it first, most often because of mail. If Microsoft refuses, try again without Mail.",
          )}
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
            {say("What to link")}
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
            ? say("Waiting for {company}…", { company })
            : account !== null
              ? say("Allow all of it")
              : all
                ? say("Link everything")
                : say("Link these")}
        </Button>
        {onCancel && (
          <Button variant="tertiary" disabled={disabled} onClick={onCancel}>
            {say("Cancel")}
          </Button>
        )}
        <span className="text-xs text-ink3">
          {account !== null
            ? say("{company} opens in your browser: pick {account}.", { company, account })
            : company === "Google"
              ? say("Google asks once. Leave every box ticked.")
              : say("Microsoft asks once.")}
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
        {say("Everything at once")}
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
  const { busy, came, link } = everything;
  // Answered: the outcome above says how, and what is left is another ask.
  const [answer, setAnswer] = useState(came);
  if (answer !== came) {
    setAnswer(came);
    if (came?.email.toLowerCase() === account.toLowerCase()) setAsking(false);
  }
  return (
    <div data-help="connectors-everything" className="conn-foot">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="flex min-w-0 items-center gap-1 text-xs text-ink3">
          {say("Not allowed yet: {company}.", { company: leftWords(company, left) })}
          <AboutEverything company={company} />
        </p>
        {!asking && (
          <Button
            size="sm"
            aria-label={say("Allow everything for {account}", { account })}
            onClick={() => setAsking(true)}
          >
            {say("Allow everything")}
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
  // The press was in a card further down, and the page in the browser took minutes.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || came) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [error, came]);
  if (error)
    return (
      <div ref={box} className="mb-3">
        <Callout as="p">{error}</Callout>
      </div>
    );
  if (!came) return null;
  const { on, rest } = outcomeWords(company, came);
  const says = new Map(came.services.map((s) => [s.service, s.says]));
  return (
    <div ref={box} role="status" className="conn-outcome">
      <div className="min-w-0 flex-1">
        {on && (
          <p className="text-ink2">
            <span aria-hidden>✓ </span>
            {say("{on} of {email}: linked, with everything on.", { on, email: came.email })}
          </p>
        )}
        {rest.map(({ service, text }) => {
          const page = company === "Google" ? googleApiPage(service, says.get(service)) : null;
          return (
            <p key={service}>
              {page ? (
                <>
                  {sayWith(
                    "{service} isn’t linked: the {name} isn’t turned on in your Google project. <link>Turn it on</link>, give it a minute, then press Allow everything.",
                    {
                      service: SERVICE_NAMES[company][service],
                      name: page.name,
                      link: (c) => (
                        <a
                          href={page.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-accent-text underline hover:brightness-110"
                        >
                          {c}
                        </a>
                      ),
                    },
                  )}
                </>
              ) : (
                text
              )}
            </p>
          );
        })}
      </div>
      <Button variant="tertiary" size="sm" onClick={clear}>
        {say("Close")}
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
      <div
        role="group"
        aria-label={say("A new {company} account", { company })}
        className="conn-card"
      >
        <p className="conn-card-name">{say("A new {company} account", { company })}</p>
        <NewEverything company={company} everything={everything} />
      </div>
    </div>
  );
}
