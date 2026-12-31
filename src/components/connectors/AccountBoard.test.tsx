// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountBoard, type BoardService } from "./AccountBoard";
import type { TileTone } from "./AccountCard";
import { ServiceParts, type AccountPart } from "./ServiceParts";

const ANA = "ana@example.com";
const BEN = "ben@example.com";
const part = (account: string, what: string, tone: TileTone = "ok"): AccountPart => ({
  account,
  status: `${what} status`,
  tone,
  body: <p>{`${what} of ${account}`}</p>,
});
const SERVICES: BoardService[] = [
  { key: "calendar", name: "Calendar", icon: null },
  { key: "mail", name: "Mail", icon: null, anchor: "go-mail" },
];

function Page({
  calendar,
  mail,
  note,
  configured = false,
}: {
  calendar: AccountPart[] | null;
  mail: AccountPart[] | null;
  note?: string;
  configured?: boolean;
}) {
  const block = (service: string, title: string, parts: AccountPart[] | null) => (
    <ServiceParts
      service={service}
      title={title}
      about={{ title: `What is ${title.toUpperCase()}?`, body: <p>Words</p> }}
      parts={parts}
      add={(account) => <p>{`Add ${title} for ${account ?? "a new account"}`}</p>}
      notes={service === "calendar" && note ? <p>{note}</p> : null}
    />
  );
  return (
    <AccountBoard company="Google" services={SERVICES} configured={configured} onLinked={() => {}}>
      {block("calendar", "Calendar", calendar)}
      {block("mail", "Mail", mail)}
    </AccountBoard>
  );
}

const card = (name: string | RegExp) => screen.getByRole("group", { name });
const tile = (name: string | RegExp, service: RegExp) =>
  within(card(name)).getByRole("button", { name: service });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a connector's page of accounts", () => {
  it("offers everything at once over a new account's tiles, once the sign-in is set up", () => {
    const { rerender } = render(<Page calendar={[]} mail={[]} />);
    expect(screen.queryByRole("button", { name: "Link everything" })).toBeNull();
    rerender(<Page calendar={[]} mail={[]} configured />);
    expect(
      within(card("A new Google account")).getByRole("button", { name: "Link everything" }),
    ).toBeTruthy();
    expect(tile("A new Google account", /Mail/)).toBeTruthy();
  });

  it("has one card for each account, whoever of the blocks knows it, however it is typed", () => {
    render(
      <Page
        calendar={[part(ANA, "cal"), part(BEN, "cal")]}
        mail={[part("Ana@Example.com", "mail")]}
      />,
    );
    expect(screen.getAllByRole("group")).toHaveLength(2);
    expect(tile(ANA, /Mail/).textContent).toContain("mail status");
    expect(tile(BEN, /Mail/).textContent).toContain("Add");
  });

  it("opens one service's settings at a time, and shuts them again", () => {
    render(<Page calendar={[part(ANA, "cal")]} mail={[part(ANA, "mail")]} />);
    expect(screen.queryByText(`cal of ${ANA}`)).toBeNull();
    fireEvent.click(tile(ANA, /Calendar/));
    expect(within(card(ANA)).getByText(`cal of ${ANA}`)).toBeTruthy();
    expect(tile(ANA, /Calendar/).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(tile(ANA, /Mail/));
    expect(screen.queryByText(`cal of ${ANA}`)).toBeNull();
    expect(screen.getByText(`mail of ${ANA}`)).toBeTruthy();
    fireEvent.click(tile(ANA, /Mail/));
    expect(screen.queryByText(`mail of ${ANA}`)).toBeNull();
  });

  it("offers a service an account doesn't have yet, for that account", () => {
    render(<Page calendar={[part(ANA, "cal")]} mail={[]} />);
    fireEvent.click(tile(ANA, /Mail/));
    expect(screen.getByText(`Add Mail for ${ANA}`)).toBeTruthy();
  });

  it("adds an account in a card of its own, and goes on in that account's card", () => {
    const page = render(<Page calendar={[part(ANA, "cal")]} mail={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a Google account" }));
    fireEvent.click(tile(/A new Google account/, /Calendar/));
    expect(screen.getByText("Add Calendar for a new account")).toBeTruthy();
    page.rerender(<Page calendar={[part(ANA, "cal"), part(BEN, "cal")]} mail={[]} />);
    expect(screen.queryByRole("group", { name: /A new Google account/ })).toBeNull();
    expect(within(card(BEN)).getByText(`cal of ${BEN}`)).toBeTruthy();
  });

  it("shows what a block has to say while its settings are shut", () => {
    render(<Page calendar={[part(ANA, "cal")]} mail={[]} note="Couldn't sync." />);
    expect(screen.getByText("Couldn't sync.")).toBeTruthy();
  });

  it("still offers a new account when a block never manages to read its own", () => {
    render(<Page calendar={null} mail={[]} />);
    expect(screen.queryByRole("group")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(tile(/A new Google account/, /Calendar/)).toBeTruthy();
  });

  it("opens the service a link lands on, for the account that needs something", async () => {
    vi.useRealTimers();
    render(
      <Page
        calendar={[part(ANA, "cal"), part(BEN, "cal")]}
        mail={[part(ANA, "mail"), part(BEN, "mail", "attention")]}
      />,
    );
    const at = document.getElementById("go-mail")!;
    expect(card(BEN).contains(at)).toBe(true);
    await act(async () => at.classList.add("pm-locate"));
    expect(screen.getByText(`mail of ${BEN}`)).toBeTruthy();
  });
});
