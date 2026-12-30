// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A Google account that signed PM out of Contacts lights the same quiet dot on the Settings row as a
// better-fitting model or a Sheets reconnect (spec 7.2): a dot, never a count, and gone when no
// account is signed out. The People row shows the count it is handed; the sum of owed meetings and
// Changes to check is `peopleBadgeCount`'s, tested with the hook.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "../lib/ipc",
  () =>
    new Proxy({} as Record<string, unknown>, {
      has: () => true,
      get(target, prop: string) {
        if (prop === "then") return undefined;
        if (!(prop in target)) {
          target[prop] = /^on[A-Z]/.test(prop)
            ? vi.fn(async () => () => {})
            : vi.fn(async () => []);
        }
        return target[prop];
      },
    }),
);
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ briefing: null, busy: false, refresh: vi.fn() }),
}));
vi.mock("./Briefing", () => ({ Briefing: () => null }));
vi.mock("../lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
}));

import { Sidebar } from "./Sidebar";
import { ThemeProvider } from "../theme";

function mount(extra: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  return render(
    <ThemeProvider>
      <Sidebar
        onNavigate={vi.fn()}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        onMove={vi.fn()}
        onRename={vi.fn()}
        onNew={vi.fn()}
        onNewProjectChat={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenModels={vi.fn()}
        onOpenWhatsNew={vi.fn()}
        onOpenPalette={vi.fn()}
        onStartResize={vi.fn()}
        view="focus"
        conversations={[]}
        activeId={null}
        reviewCount={0}
        betterFit={false}
        sheetsNudge={false}
        chatModel={null}
        backgroundModel={null}
        chatFallbacks={0}
        backgroundFallbacks={0}
        localAi={null}
        width={240}
        resizing={false}
        {...extra}
      />
    </ThemeProvider>,
  );
}

afterEach(cleanup);

describe("the Settings row's dot for Contacts", () => {
  // Google's or Apple's: the words name no provider, so an Apple password that stopped working never
  // reads as Google signing PM out.
  it("shows when a contacts account signed PM out", () => {
    mount({ contactsNudge: true });
    expect(
      screen.getByRole("status", { name: "A contacts account needs reconnecting" }),
    ).toBeTruthy();
    expect(screen.queryByRole("status", { name: /Google/ })).toBeNull();
  });

  it("is not there otherwise", () => {
    mount({ contactsNudge: false });
    expect(
      screen.queryByRole("status", { name: /contacts account needs reconnecting/ }),
    ).toBeNull();
  });

  it("gives way to the better-fitting model's dot, so the row never carries two", () => {
    mount({ contactsNudge: true, betterFit: true });
    expect(
      screen.queryByRole("status", { name: /contacts account needs reconnecting/ }),
    ).toBeNull();
    expect(screen.getByRole("status", { name: /better-fitting local model/ })).toBeTruthy();
  });

  it("says first that another app's suggestion waits for a yes", async () => {
    const ipc = (await import("../lib/ipc")) as unknown as Record<string, ReturnType<typeof vi.fn>>;
    ipc.assistantWaiting.mockResolvedValueOnce([{ origin: { from: "app" } }]);
    mount({ contactsNudge: true, betterFit: true });
    const dot = await screen.findByRole("status", { name: /suggestion is waiting for your yes/ });
    expect(dot.closest("button")?.textContent).toContain("Settings");
    expect(screen.queryByRole("status", { name: /better-fitting local model/ })).toBeNull();
  });

  it("shows the count it is given beside People", () => {
    mount({ peopleCount: 5 });
    expect(screen.getByText("5")).toBeTruthy();
  });
});
