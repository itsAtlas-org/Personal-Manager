// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sidebar's model footer never names a model without the route it takes: a role answered
// straight by a provider of the person's own says so beside the model, and a local model answering
// needs no route said at all.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listProjects: () => Promise.resolve([]),
  listArchivedProjects: () => Promise.resolve([]),
  calendarOverview: () => Promise.resolve(null),
  onCalendarSynced: () => Promise.resolve(() => {}),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    accent: "ink",
    depth: "standard",
    modelsVisible: true,
    colorblind: false,
  }),
}));
vi.mock("../lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
}));
vi.mock("./Briefing", () => ({ Briefing: () => null }));
// The sidebar's project menu archives through the shared hook, which needs the briefing; the footer
// under test never touches it.
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ briefing: null, busy: false, refresh: async () => {} }),
}));

import type { LocalLlmStatus } from "../lib/types";
import { Sidebar } from "./Sidebar";

afterEach(cleanup);

function renderSidebar(props: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  return render(
    <Sidebar
      view="focus"
      onNavigate={() => {}}
      conversations={[]}
      activeId={null}
      reviewCount={0}
      onSelect={() => {}}
      onDelete={() => {}}
      onMove={() => {}}
      onNew={() => {}}
      onNewProjectChat={() => {}}
      onOpenProject={() => {}}
      onOpenSettings={() => {}}
      onOpenModels={() => {}}
      onOpenWhatsNew={() => {}}
      onOpenPalette={() => {}}
      betterFit={false}
      sheetsNudge={false}
      chatModel="openai/gpt-6.2-sol"
      backgroundModel="google/gemini-2.5-flash"
      chatFallbacks={0}
      backgroundFallbacks={0}
      localAi={null}
      width={240}
      onStartResize={() => {}}
      resizing={false}
      {...props}
    />,
  );
}

describe("the model footer's route", () => {
  it("says OpenAI direct beside a role answered by the person's own key, and not beside the other", () => {
    renderSidebar({ chatVia: "OpenAI direct", backgroundVia: null });
    expect(screen.getAllByText("OpenAI direct")).toHaveLength(1);
    // The row's title carries the same words for a hover or a screen reader.
    expect(
      screen.getAllByTitle("openai/gpt-6.2-sol, straight to OpenAI with your own key"),
    ).toHaveLength(2);
  });

  it("says Anthropic direct, and names Anthropic in the row's title", () => {
    renderSidebar({
      chatModel: "anthropic/claude-sonnet-5-5",
      chatVia: "Anthropic direct",
      backgroundVia: null,
    });
    expect(screen.getAllByText("Anthropic direct")).toHaveLength(1);
    expect(
      screen.getAllByTitle("anthropic/claude-sonnet-5-5, straight to Anthropic with your own key"),
    ).toHaveLength(2);
  });

  it("never calls this computer a cloud fallback beside the model it is running", () => {
    const local = {
      chat_local_model: "qwen3:8b",
      background_local_model: null,
    } as unknown as LocalLlmStatus;
    renderSidebar({ chatModel: "This computer", localAi: local });
    expect(screen.getByTitle("qwen3:8b — running on Local AI")).toBeTruthy();
    cleanup();
    renderSidebar({ chatModel: "Your Local AI server", localAi: local });
    expect(screen.getByTitle("qwen3:8b — running on Local AI")).toBeTruthy();
    cleanup();
    // A real cloud model beside the local one is still the fallback.
    renderSidebar({ chatModel: "anthropic/claude-sonnet-4.6", localAi: local });
    expect(
      screen.getByTitle(
        "qwen3:8b — running on Local AI; anthropic/claude-sonnet-4.6 is the cloud fallback",
      ),
    ).toBeTruthy();
  });

  it("reads the power view's model first, so a parked model in Ollama's cloud isn't \"Local\"", () => {
    const local = {
      configured: true,
      reachable: true,
      chat_local_model: null,
      background_local_model: null,
      power: {
        chat: { local_model: "gpt-oss:120b-cloud", route: "unchanged" },
        background: { local_model: null, route: "unchanged" },
      },
    } as unknown as LocalLlmStatus;
    renderSidebar({ localAi: local });
    expect(screen.getByText("Ollama")).toBeTruthy();
  });

  it("says nothing extra on OpenRouter, as before", () => {
    renderSidebar({ chatModel: "anthropic/claude-sonnet-4.6" });
    expect(screen.queryByText("OpenAI direct")).toBeNull();
    expect(screen.getByTitle("anthropic/claude-sonnet-4.6")).toBeTruthy();
  });

  it("says nothing about the route while a local model is the one answering", () => {
    const local = {
      chat_local_model: "qwen3:8b",
      background_local_model: null,
    } as unknown as LocalLlmStatus;
    renderSidebar({ chatVia: "OpenAI direct", localAi: local });
    expect(screen.queryByText("OpenAI direct")).toBeNull();
  });

  it("says a Gemini route's terms, with the due tint when it is free or paused", () => {
    renderSidebar({
      chatModel: "gemini/gemini-3.8-flash",
      chatVia: "Gemini direct, paid",
      chatViaTitle:
        "Chat goes straight to Google Gemini with your own key, on Google's paid terms.",
    });
    const paid = screen.getByText("Gemini direct, paid");
    expect(paid.className).toContain("text-ink3");
    expect(paid.className).not.toContain("text-st-due");
    expect(paid.getAttribute("title")).toBe(
      "gemini/gemini-3.8-flash: Chat goes straight to Google Gemini with your own key, on Google's paid terms.",
    );
    cleanup();
    renderSidebar({
      chatModel: "gemini/gemini-3.8-flash",
      chatVia: "Gemini paused",
      chatViaTitle: "Chat is set to Google Gemini, but your key reads as free.",
      chatViaDue: true,
    });
    expect(screen.getByText("Gemini paused").className).toContain("text-st-due");
  });

  // Settings, the Local AI tab and the "Local AI is off" box all call the second role
  // "Background"; the footer called it "Tasks" (#1214).
  it("names the two roles as the settings do", () => {
    renderSidebar();
    expect(screen.getByText("Chat")).toBeTruthy();
    expect(screen.getByText("Background")).toBeTruthy();
    expect(screen.queryByText("Tasks")).toBeNull();
  });

  it("shows no auto-switch count for a direct role, which has no fallbacks", () => {
    renderSidebar({ chatVia: "OpenAI direct", chatFallbacks: 0 });
    expect(screen.queryByText(/^\+\d/)).toBeNull();
  });
});

// Layout can't be measured in jsdom, so the classes that hold it are pinned.
describe("a sidebar in a short, narrow window", () => {
  it("keeps a floor under the navigation, so the footer can't take the whole height", () => {
    const { container } = renderSidebar();
    expect(container.querySelector(".min-h-\\[7rem\\].overflow-y-auto")).toBeTruthy();
  });

  it("puts the search shortcut out of sight where it doesn't fit, not out of the name", () => {
    renderSidebar();
    const search = screen.getByRole("button", { name: /Search….*(Ctrl K|⌘K)/ });
    expect(search.className).toContain("@container");
    expect(search.lastElementChild?.className).toContain("sr-only");
  });
});

describe("a sidebar narrower than its words", () => {
  it("is never narrower than a floor in rem, which follows the text size", () => {
    const { container } = renderSidebar();
    expect(container.querySelector("aside")!.className).toContain("min-w-[8rem]");
  });

  it("shades the edge of the tab list that has more beyond it", () => {
    const { container } = renderSidebar();
    expect(container.querySelector(".pm-scroll-shade nav")).toBeTruthy();
  });

  it("puts a model's name below its label where there is no room beside it", () => {
    renderSidebar({ chatModel: "anthropic/claude-sonnet-4.6" });
    const label = screen.getByText("Chat", { selector: "button span" });
    expect(label.closest("button")!.className).toContain("@container");
    expect(label.parentElement!.className).toContain("@max-[10rem]:flex-wrap");
    expect(label.nextElementSibling!.className).toContain("@max-[10rem]:basis-full");
  });
});
