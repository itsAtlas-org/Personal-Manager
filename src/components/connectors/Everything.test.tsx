// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
// "Link everything at once" over a stubbed backend: made-up accounts only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  accountsNotEverything: vi.fn(),
  linkGoogleEverything: vi.fn(),
  linkMicrosoftEverything: vi.fn(),
  syncCalendar: vi.fn(),
  googleSavedProjects: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ({
  ...ipc,
  connectDrive: vi.fn(),
  connectGoogleCalendarAccount: vi.fn(),
  linkGoogleMail: vi.fn(),
}));

import { EverythingHere } from "./Everything";

const ANA = "ana@example.com";
const onLinked = vi.fn();
const show = async (company: "Google" | "Microsoft" = "Google") => {
  render(<EverythingHere company={company} signal={0} onLinked={onLinked} />);
  await act(async () => {});
};
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const came = (over: Record<string, unknown> = {}) => ({
  email: ANA,
  services: ["calendar", "contacts", "files", "mail"].map((service) => ({
    service,
    came: "on",
    says: null,
    ...((over[service] as object) ?? {}),
  })),
});

beforeEach(() => {
  vi.resetAllMocks();
  ipc.accountsNotEverything.mockResolvedValue([]);
  ipc.googleSavedProjects.mockResolvedValue([]);
  ipc.syncCalendar.mockResolvedValue(0);
});
afterEach(cleanup);

it("asks once for a new account's everything, and reads the calendar's events after it", async () => {
  ipc.linkGoogleEverything.mockResolvedValue(came());
  await show();
  await press("Link everything");
  expect(ipc.linkGoogleEverything.mock.calls).toEqual([
    [["calendar", "contacts", "files", "mail"], { email: undefined }],
  ]);
  expect(ipc.syncCalendar).toHaveBeenCalledTimes(1);
  expect(onLinked).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status").textContent).toContain(
    `Calendar, Contacts, Drive and Gmail of ${ANA}: linked, with everything on.`,
  );
});

it("leaves out what is unticked, and has nothing to ask for with nothing ticked", async () => {
  ipc.linkMicrosoftEverything.mockResolvedValue({ email: ANA, services: [] });
  await show("Microsoft");
  fireEvent.click(screen.getByRole("checkbox", { name: "Mail" }));
  await press("Link these");
  expect(ipc.linkMicrosoftEverything).toHaveBeenCalledWith(
    ["calendar", "contacts", "files"],
    undefined,
  );
  expect(ipc.syncCalendar).not.toHaveBeenCalled();
  for (const box of screen.getAllByRole<HTMLInputElement>("checkbox"))
    if (box.checked) fireEvent.click(box);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Link these" }).disabled).toBe(true);
});

it("asks an account that is linked only for what it doesn't allow yet", async () => {
  ipc.accountsNotEverything.mockResolvedValue([
    {
      company: "google",
      email: ANA,
      left: [
        { service: "calendar", linked: true },
        { service: "mail", linked: false },
      ],
    },
    { company: "microsoft", email: "ben@example.com", left: [{ service: "mail", linked: false }] },
  ]);
  ipc.linkGoogleEverything.mockResolvedValue({ email: ANA, services: [] });
  await show();
  expect(screen.queryByText("ben@example.com")).toBeNull();
  const card = within(screen.getByRole("group", { name: ANA }));
  expect(card.getByText(/Not allowed yet/).textContent).toContain(
    "Gmail, and changes in Calendar.",
  );
  await press(`Allow everything for ${ANA}`);
  expect(ipc.linkGoogleEverything).not.toHaveBeenCalled();
  await press("Allow all of it");
  expect(ipc.linkGoogleEverything).toHaveBeenCalledWith(["calendar", "mail"], { email: ANA });
  // Answered, the ask is put away.
  expect(screen.queryByRole("button", { name: "Allow all of it" })).toBeNull();
});

it("says what each thing came to when not all of it did", async () => {
  ipc.linkGoogleEverything.mockResolvedValue(
    came({
      calendar: { came: "reads" },
      contacts: { came: "held" },
      files: { came: "not", says: "Something else." },
      mail: { came: "not", says: "The Gmail API isn't turned on in your Google Cloud project." },
    }),
  );
  await show();
  await press("Link everything");
  const said = screen.getByRole("status");
  expect(said.textContent).toContain("Calendar is linked, and PM only reads it");
  expect(said.textContent).toContain("Contacts is linked. Sending your changes is paused");
  expect(said.textContent).toContain("Drive isn’t linked. Something else.");
  expect(within(said).getByRole("link", { name: "Turn it on" }).getAttribute("href")).toContain(
    "gmail.googleapis.com",
  );
  await press("Close");
  expect(screen.queryByRole("status")).toBeNull();
});

it("signs in through an account's own project with the same ticks", async () => {
  ipc.linkGoogleEverything.mockResolvedValue(came());
  await show();
  fireEvent.click(screen.getByRole("checkbox", { name: "Contacts" }));
  await press("Advanced Protection account? Use its own project →");
  fireEvent.change(screen.getByPlaceholderText(/Client ID/), { target: { value: "made-up" } });
  fireEvent.change(screen.getByPlaceholderText("Client secret"), { target: { value: "x" } });
  await press("Connect with this project");
  expect(ipc.linkGoogleEverything).toHaveBeenCalledWith(["calendar", "files", "mail"], {
    email: undefined,
    clientId: "made-up",
    clientSecret: "x",
  });
});

it("says why it failed and keeps the form", async () => {
  ipc.linkMicrosoftEverything.mockRejectedValue("Microsoft didn't allow it.");
  await show("Microsoft");
  await press("Link everything");
  expect(screen.getByText("Microsoft didn't allow it.")).toBeTruthy();
  expect(onLinked).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Link everything" }).disabled).toBe(
    false,
  );
});
