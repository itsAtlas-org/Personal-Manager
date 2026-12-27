// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const webSearchState = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ webSearchState }));

import type { WebSearchState } from "./types";
import { announceWebSearchChanged, useWebSearchOffered, webSourceLink } from "./webSearch";

const settle = () => act(async () => {});
beforeEach(() => void webSearchState.mockReset());

describe("useWebSearchOffered", () => {
  it.each<[WebSearchState, "off" | "auto" | null]>([
    [{ enabled: true, key: "present" }, "off"],
    [{ enabled: true, key: "present", auto: true }, "auto"],
    [{ enabled: false, key: "present", auto: true }, null],
    [{ enabled: true, key: "absent", auto: true }, null],
    [{ enabled: true, key: "unreadable" }, null],
  ])("%j: %s", async (state, offered) => {
    webSearchState.mockResolvedValue(state);
    const { result } = renderHook(useWebSearchOffered);
    expect(result.current).toBeNull();
    await settle();
    expect(result.current).toBe(offered);
  });

  it("asks again when Settings says something changed, and offers nothing it can't be sure of", async () => {
    webSearchState.mockResolvedValue({ enabled: true, key: "present" });
    const { result } = renderHook(useWebSearchOffered);
    await settle();
    expect(result.current).toBe("off");
    webSearchState.mockRejectedValue("no");
    act(announceWebSearchChanged);
    await settle();
    expect(result.current).toBeNull();
  });

  it("goes by the last question it asked, not the last answer it got", async () => {
    const answers: ((s: WebSearchState) => void)[] = [];
    webSearchState.mockImplementation(() => new Promise((r) => answers.push(r)));
    const { result } = renderHook(useWebSearchOffered);
    act(announceWebSearchChanged);
    await act(async () => answers[1]({ enabled: true, key: "absent" }));
    await act(async () => answers[0]({ enabled: true, key: "present" }));
    expect(result.current).toBeNull();
  });
});

describe("webSourceLink", () => {
  it.each([
    ["https://news.example.org/launch?x=1", "news.example.org"],
    ["http://news.example.org:8080/", "news.example.org:8080"],
  ])("links %s", (address, host) => {
    expect(webSourceLink(address)).toEqual({ href: address, host });
  });

  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:x",
    "file:///etc/passwd",
    "mailto:someone@example.org",
    "https://bank.example.org@evil.example.org/",
    "https://user:pass@example.org/",
    "https://:pass@example.org/",
    "//evil.example.org/x",
    "/settings",
    "https://",
    "",
  ])("never links %j", (address) => {
    expect(webSourceLink(address)).toBeNull();
  });

  it("names the site as it really is when its letters only look familiar", () => {
    // A Cyrillic "а".
    expect(webSourceLink("https://ex\u0430mple.org/")?.host).toBe("xn--exmple-4nf.org");
  });
});
