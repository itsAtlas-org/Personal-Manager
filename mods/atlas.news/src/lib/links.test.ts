// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opening a link: the address goes to PM as it is, a refusal is shown in PM's own sentence or says where
// links are allowed, and the notice of one click is gone at the next.

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { dismissLinkFailure, openLink, showLinkFailure, useLinkFailure } from "./links";
import { LINKS_OFF } from "./permissions";
import { SAID_NO, connectPm } from "./pm";
import { memoryPm, refuse } from "../testing";

afterEach(() => {
  cleanup();
  dismissLinkFailure();
  connectPm(null);
});

const notice = () => renderHook(() => useLinkFailure()).result;

describe("openLink", () => {
  it("hands PM the address as it is, and shows nothing when PM opens it", async () => {
    const pm = await memoryPm({ answers: { "shell.openLink": { opened: true } } });
    const shown = notice();
    await act(async () => {
      openLink("https://example.org/a?b=1");
      await pm.settle();
    });
    expect(pm.of("shell.openLink").map((c) => c.args)).toEqual([
      { url: "https://example.org/a?b=1" },
    ]);
    expect(shown.current).toBeNull();
  });

  it("shows PM's own sentence when PM refuses, and the next click takes it down first", async () => {
    const pm = await memoryPm({
      answers: { "shell.openLink": refuse("MOD-3001", "That is too many links at once.") },
    });
    const shown = notice();
    await act(async () => {
      openLink("https://example.org");
      await pm.settle();
    });
    expect(shown.current).toBe("That is too many links at once.");
    pm.answer("shell.openLink", { opened: true });
    act(() => openLink("https://example.org"));
    // Down before PM has answered: an old notice never sits beside a new click.
    expect(shown.current).toBeNull();
    await act(async () => void (await pm.settle()));
    expect(shown.current).toBeNull();
  });
});

it.each(["MOD-2001", "MOD-2002"])(
  "says where links are allowed when News may not open them (%s)",
  async (code) => {
    const pm = await memoryPm({
      answers: { "shell.openLink": refuse(code, "That permission is off for this mod.") },
    });
    const shown = notice();
    await act(async () => {
      openLink("https://example.org");
      await pm.settle();
    });
    expect(shown.current).toBe(LINKS_OFF);
  },
);

it("says nothing when the person was asked about the address and said no", async () => {
  const pm = await memoryPm({
    answers: { "shell.openLink": refuse("MOD-2004", SAID_NO) },
  });
  const shown = notice();
  await act(async () => {
    openLink("https://example.org");
    await pm.settle();
  });
  expect(pm.of("shell.openLink")).toHaveLength(1);
  expect(shown.current).toBeNull();
});

it("says so when PM's question had run out before the person answered it", async () => {
  const late = "That question has already been answered or has run out, so nothing was done.";
  const pm = await memoryPm({ answers: { "shell.openLink": refuse("MOD-2004", late) } });
  const shown = notice();
  await act(async () => {
    openLink("https://example.org");
    await pm.settle();
  });
  expect(shown.current).toBe(late);
});

it("one notice at a time, until it is dismissed", () => {
  const shown = notice();
  act(() => showLinkFailure("one"));
  act(() => showLinkFailure("two"));
  expect(shown.current).toBe("two");
  act(() => dismissLinkFailure());
  expect(shown.current).toBeNull();
});
