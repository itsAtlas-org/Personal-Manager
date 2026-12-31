// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One kind of thing (calendars, contacts, files, mail) from every company: a tile for each account that
// brings it and one to add an account of each company. The blocks are the ones `AccountBoard` holds, and
// think they are on a board of their own company.

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Skeleton } from "../ui";
import { AccountCard, type ServiceTile } from "./AccountCard";
import { BoardContext, sameAccount, type Board, type PartState } from "./board";
import { useLocated, useWaited } from "./located";
import { say } from "../../kit/lib/words";

export interface KindSource {
  /** Whose it is: "Google". */
  company: string;
  /** What to add: "Google Calendar". */
  name: string;
  helpId?: string;
  /** What a link elsewhere in PM jumps to: it lands on this company's tile and opens it. */
  anchor?: string;
  block: ReactNode;
}

type Open = { company: string; account: string | null };
type Said = Record<string, PartState[] | null>;

/** One company's block, on a board that knows no other company. */
function Source({
  company,
  service,
  open,
  slot,
  onReport,
  children,
}: {
  company: string;
  service: string;
  open: Open | null;
  slot: HTMLElement | null;
  onReport: (company: string, parts: PartState[] | null) => void;
  children: ReactNode;
}) {
  const report = useCallback(
    (_service: string, parts: PartState[] | null) => onReport(company, parts),
    [onReport, company],
  );
  const mine = open?.company === company;
  const account = mine ? open.account : null;
  const board = useMemo<Board>(
    () => ({ report, open: mine ? { service, account } : null, slot }),
    [report, mine, service, account, slot],
  );
  return <BoardContext value={board}>{children}</BoardContext>;
}

export function KindBoard({
  service,
  icon,
  sources,
}: {
  /** What the blocks call this kind. */
  service: string;
  icon: ReactNode;
  sources: KindSource[];
}) {
  const [said, setSaid] = useState<Said>({});
  const [chosen, setChosen] = useState<Open | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const waited = useWaited();

  const before = useRef<Said>({});
  const report = useCallback((company: string, parts: PartState[] | null) => {
    const had = before.current[company];
    before.current = { ...before.current, [company]: parts };
    setSaid(before.current);
    // A sign-in that has just worked: go on in the new account's own settings.
    const fresh = had && parts?.find((p) => !had.some((h) => sameAccount(h.account, p.account)));
    if (fresh)
      setChosen((o) =>
        o?.company === company && o.account === null ? { company, account: fresh.account } : o,
      );
  }, []);

  /** Whose tile a link to `company` is about: the account that needs something, else its first, else
   *  the one that adds it. */
  const landing = (company: string) =>
    (said[company]?.find((p) => p.tone === "attention") ?? said[company]?.[0])?.account ?? null;

  const wanted = chosen ?? (landed ? { company: landed, account: landing(landed) } : null);
  // An account that has gone takes its open settings with it.
  const open =
    wanted &&
    (wanted.account === null ||
      said[wanted.company]?.some((p) => sameAccount(p.account, wanted.account)))
      ? wanted
      : null;

  const root = useRef<HTMLDivElement>(null);
  useLocated(root, (id) => {
    const source = sources.find((s) => s.anchor === id);
    if (!source) return;
    setChosen(null);
    setLanded(source.company);
  });
  const landedOn = landed && open ? open.account : undefined;
  useLayoutEffect(() => {
    if (landedOn !== undefined) slot?.closest(".conn-card")?.scrollIntoView?.({ block: "nearest" });
  }, [landedOn, slot]);

  const keyOf = (o: Open) => `${o.company}:${o.account?.toLowerCase() ?? ""}`;
  const at = new Map<string, Open>();
  const tile = (o: Open, rest: Omit<ServiceTile, "key" | "icon">): ServiceTile => {
    at.set(keyOf(o), o);
    return { key: keyOf(o), icon, ...rest };
  };
  const anchorOf = (s: KindSource, account: string | null) => {
    const to = landing(s.company);
    return (to === null ? account === null : sameAccount(to, account)) ? s.anchor : undefined;
  };
  const accounts = sources.flatMap((s) =>
    (said[s.company] ?? []).map((p) =>
      tile(
        { company: s.company, account: p.account },
        {
          name: p.account,
          status: `${s.company} · ${p.status}`,
          tone: p.tone,
          sync: p.sync,
          helpId: s.helpId,
          id: anchorOf(s, p.account),
        },
      ),
    ),
  );
  const read = (s: KindSource) => (said[s.company] ?? null) !== null;
  const adds = sources.map((s) =>
    tile(
      { company: s.company, account: null },
      {
        name: s.name,
        status: read(s) || waited ? say("Add an account") : "…",
        tone: "none",
        helpId: s.helpId,
        id: anchorOf(s, null),
      },
    ),
  );
  const unread = !waited && !sources.every(read);

  return (
    <div ref={root}>
      {sources.map((s) => (
        <Source
          key={s.company}
          company={s.company}
          service={service}
          open={open}
          slot={slot}
          onReport={report}
        >
          {s.block}
        </Source>
      ))}
      <div className="conn-cards conn-kind">
        {accounts.length === 0 && unread ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <AccountCard
            name={accounts.length > 0 ? say("Accounts") : say("Where should PM get it from?")}
            tiles={[...accounts, ...adds]}
            open={open ? keyOf(open) : null}
            onOpen={(key) => {
              setLanded(null);
              setChosen(key === null ? null : (at.get(key) ?? null));
            }}
            panelRef={setSlot}
          />
        )}
      </div>
    </div>
  );
}
