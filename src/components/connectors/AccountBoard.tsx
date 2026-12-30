// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A connector's page: a card for each account, with a tile for each service, whoever of the blocks inside
// knows it. The blocks (`ServiceParts`) read and act as they always did; the board only gathers what they
// say by account and gives the open one a place to draw.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button, Skeleton } from "../ui";
import { AccountCard, type ServiceTile } from "./AccountCard";
import { BoardContext, sameAccount, type Board, type PartState } from "./board";

/** How long the page waits for every block before it offers a new account. */
const PATIENCE_MS = 600;

export interface BoardService {
  key: string;
  name: string;
  icon: ReactNode;
  helpId?: string;
  /** The id a link elsewhere in PM jumps to: it lands on this service's tile and opens it. */
  anchor?: string;
}

export function AccountBoard({
  company,
  services,
  children,
}: {
  /** "Google": whose accounts these are. */
  company: string;
  services: BoardService[];
  /** The blocks. */
  children: ReactNode;
}) {
  const [said, setSaid] = useState<Record<string, PartState[] | null>>({});
  const [chosen, setChosen] = useState<Board["open"]>(null);
  // The service a link landed on: opened for whichever account it turns out to be about.
  const [landed, setLanded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  const before = useRef<Record<string, PartState[] | null>>({});
  const report = useCallback((service: string, parts: PartState[] | null) => {
    const had = before.current[service];
    before.current = { ...before.current, [service]: parts };
    setSaid(before.current);
    // A sign-in that has just worked: go on in the new account's own card.
    const fresh = had && parts?.find((p) => !had.some((h) => sameAccount(h.account, p.account)));
    if (!fresh) return;
    setAdding(false);
    setChosen((o) =>
      o?.service === service && o.account === null ? { service, account: fresh.account } : o,
    );
  }, []);

  const partOf = (service: string, account: string | null) =>
    said[service]?.find((p) => sameAccount(p.account, account));
  // In the order the services list them: the first account connected heads the list.
  const accounts: string[] = [];
  for (const s of services)
    for (const p of said[s.key] ?? [])
      if (!accounts.some((a) => sameAccount(a, p.account))) accounts.push(p.account);
  // A block that can't read its accounts never says any. Its silence mustn't keep the page empty.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, []);
  const unread = !waited && services.some((s) => (said[s.key] ?? null) === null);

  /** Whose tile a link to `service` is about: the account that needs something, else the first that has
   *  it, else the first there is. */
  const landing = (service: string) =>
    (
      said[service]?.find((p) => p.tone === "attention") ??
      said[service]?.[0] ?? { account: accounts[0] }
    ).account ?? null;

  const wanted = chosen ?? (landed ? { service: landed, account: landing(landed) } : null);
  // An account that has gone takes its open settings with it.
  const open =
    wanted && (wanted.account === null || accounts.some((a) => sameAccount(a, wanted.account)))
      ? wanted
      : null;
  const newCard = adding || open?.account === null || (accounts.length === 0 && !unread);

  // Settings marks the element a link lands on (`pm-locate`): open what it is about.
  const root = useRef<HTMLDivElement>(null);
  const byAnchor = useRef(services);
  useEffect(() => {
    byAnchor.current = services;
  });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const seen = new MutationObserver(() => {
      const hit = el.querySelector(".pm-locate");
      const service = hit && byAnchor.current.find((s) => s.anchor === hit.id);
      if (!service) return;
      setChosen(null);
      setLanded(service.key);
    });
    seen.observe(el, { attributes: true, attributeFilter: ["class"], subtree: true });
    return () => seen.disconnect();
  }, []);
  // The card a link is about can change while the services are still being read.
  const landedOn = landed && open ? open.account : undefined;
  useLayoutEffect(() => {
    if (landedOn !== undefined) slot?.closest(".conn-card")?.scrollIntoView?.({ block: "nearest" });
  }, [landedOn, slot]);

  const show = (account: string | null) => (service: string | null) => {
    setLanded(null);
    setChosen(service === null ? null : { service, account });
  };
  const anchorAt = (service: BoardService, account: string | null) => {
    if (!service.anchor) return undefined;
    const at = landing(service.key);
    return (at === null ? account === null : sameAccount(at, account)) ? service.anchor : undefined;
  };

  const tilesFor = (account: string | null): ServiceTile[] =>
    services.map((s) => {
      const part = partOf(s.key, account);
      const read = (said[s.key] ?? null) !== null;
      return {
        key: s.key,
        name: s.name,
        icon: s.icon,
        helpId: s.helpId,
        id: anchorAt(s, account),
        status: part?.status ?? (read ? "Add" : "…"),
        tone: part?.tone ?? (read ? "none" : "quiet"),
      };
    });

  const isOpen = (account: string | null) =>
    open !== null && (open.account === account || sameAccount(open.account ?? "", account));
  const openService = open?.service;
  const openAccount = open?.account ?? null;
  const board = useMemo<Board>(
    () => ({
      report,
      open: openService === undefined ? null : { service: openService, account: openAccount },
      slot,
    }),
    [report, openService, openAccount, slot],
  );

  return (
    <div ref={root}>
      <BoardContext value={board}>{children}</BoardContext>
      <div className="conn-cards">
        {accounts.map((account) => (
          <AccountCard
            key={account.toLowerCase()}
            name={account}
            tiles={tilesFor(account)}
            open={isOpen(account) ? open!.service : null}
            onOpen={show(account)}
            panelRef={isOpen(account) ? setSlot : undefined}
          />
        ))}
        {accounts.length === 0 && unread && <Skeleton className="h-24 w-full" />}
        {newCard && (
          <AccountCard
            name={`A new ${company} account: what should PM get from it first?`}
            tiles={tilesFor(null)}
            open={isOpen(null) ? open!.service : null}
            onOpen={show(null)}
            panelRef={isOpen(null) ? setSlot : undefined}
          />
        )}
      </div>
      {accounts.length > 0 && (
        <Button
          className="mt-3"
          onClick={() => {
            if (newCard) show(null)(null);
            setAdding(!newCard);
          }}
        >
          {newCard ? "Cancel" : `Add a ${company} account`}
        </Button>
      )}
    </div>
  );
}
