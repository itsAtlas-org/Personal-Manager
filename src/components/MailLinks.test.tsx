// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTargetOpener } from "../lib/targets";
import { MailLinks } from "./MailLinks";

afterEach(cleanup);

const mails = Array.from({ length: 8 }, (_, n) => ({
  id: n + 1,
  url: null,
  label: `Mail ${n + 1}`,
}));

describe("MailLinks", () => {
  it("opens the mail that is pressed", () => {
    const open = vi.fn();
    renderHook(() => useTargetOpener(open));
    render(<MailLinks mails={mails.slice(0, 2)} />);
    fireEvent.click(screen.getByRole("link", { name: "Mail 2" }));
    expect(open).toHaveBeenCalledWith("#pm-open/mail/2");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("opens one that is only in Gmail there", () => {
    const open = vi.fn();
    renderHook(() => useTargetOpener(open));
    const url = "https://mail.google.com/mail/#all/18c";
    render(<MailLinks mails={[{ id: null, url, label: "An old one" }]} />);
    fireEvent.click(screen.getByRole("link", { name: "An old one" }));
    expect(open).toHaveBeenCalledWith(`#pm-open/online/${encodeURIComponent(url)}`);
  });

  it("shows a few, and the rest on a press", () => {
    render(<MailLinks mails={mails} />);
    expect(screen.getAllByRole("link")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "2 more" }));
    expect(screen.getAllByRole("link")).toHaveLength(8);
  });
});
