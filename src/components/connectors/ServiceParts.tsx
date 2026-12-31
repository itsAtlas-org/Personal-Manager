// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a connector block draws: its settings for each account, its way to add one, and what it has to
// say. On a connector's page (`AccountBoard`) that goes into the open account's card; anywhere else it is
// one plain list. The block stays mounted either way, so its syncs and listeners run on.

import { createContext, useContext, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Explain } from "../ui";
import { BoardContext, sameAccount, type PartState } from "./board";
import { say, sayWith } from "../../kit/lib/words";

export interface AccountPart extends PartState {
  /** The account's settings for this service. */
  body: ReactNode;
}

export function ServiceParts({
  service,
  title,
  about,
  parts,
  add,
  notes,
  foot,
}: {
  /** The key the page knows this service by. */
  service: string;
  title: string;
  /** What the ? beside the title says. */
  about: { title: string; body: ReactNode };
  /** Null until they are read. */
  parts: AccountPart[] | null;
  /** How to add this service for an account the page has already, or (null) for a new one. */
  add: (account: string | null) => ReactNode;
  /** What an action or a sync has to say. Shown whether or not the service's settings are open. */
  notes?: ReactNode;
  /** The last thing in the open settings. */
  foot?: ReactNode;
}) {
  const board = useContext(BoardContext);
  const report = board?.report;
  // Compared as text: a fresh object each render would report each render.
  const said =
    parts &&
    JSON.stringify(
      parts.map(({ account, status, tone, sync }) => ({ account, status, tone, sync })),
    );
  useEffect(() => {
    report?.(service, said === null ? null : (JSON.parse(said) as PartState[]));
  }, [report, service, said]);

  const heading = (
    <div className="flex items-center gap-1">
      <h4 className="text-sm font-semibold text-ink">{title}</h4>
      <Explain title={about.title}>{about.body}</Explain>
    </div>
  );

  if (!board) {
    return (
      <>
        {heading}
        {parts !== null && parts.length > 0 && (
          <ul className="mt-2 divide-y divide-rule">
            {parts.map((p) => (
              <li key={p.account} className="py-2">
                <p className="truncate text-sm text-ink">{p.account}</p>
                {p.body}
              </li>
            ))}
          </ul>
        )}
        {parts !== null && add(null)}
        {notes}
        {foot}
      </>
    );
  }

  const { open, slot } = board;
  if (open?.service !== service || slot === null) return <>{notes}</>;
  const part = parts?.find((p) => sameAccount(p.account, open.account));
  return createPortal(
    <>
      {heading}
      {part ? part.body : parts !== null && add(open.account)}
      {notes}
      {foot}
    </>,
    slot,
  );
}

/** The way in to a provider's sign-in, and what it will ask. */
export function AddByBrowser({
  account,
  company,
  waiting,
  disabled,
  label,
  onAdd,
  children,
}: {
  account: string | null;
  company: string;
  waiting: boolean;
  disabled: boolean;
  label: string;
  onAdd: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="conn-add">
      {children}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="primary" onClick={onAdd} disabled={disabled}>
          {waiting ? say("Waiting for {company}…", { company }) : label}
        </Button>
        {account !== null && (
          <span className="text-xs text-ink3">
            {say("{company} opens in your browser: pick {account}.", { company, account })}
          </span>
        )}
      </div>
    </div>
  );
}

/** Where a provider's sign-in is set up, for a page that has no place for it above its cards. */
export const SignInContext = createContext<Record<string, ReactNode>>({});

/** In place of the way in, while the provider's own sign-in isn't set up. */
export function SignInFirst({ company, to }: { company: string; to: string }) {
  const here = useContext(SignInContext)[company];
  return (
    <>
      <p className="mt-2 text-xs text-ink3">
        {sayWith("Set up <span>{company} sign-in</span> first to {to}.", {
          span: (c) => <span className="text-ink2">{c}</span>,
          company,
          to,
        })}
      </p>
      {here && <div className="mt-3">{here}</div>}
    </>
  );
}

/** The first line of an account's settings for one service, the same for all of them: how it stands and
 *  when it was last read on the left, what to do about it on the right. */
export function PartBar({ status, children }: { status?: ReactNode; children: ReactNode }) {
  return (
    <div className="conn-bar">
      <p className="min-w-0 flex-1 basis-40 text-xs text-ink3">{status}</p>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}
