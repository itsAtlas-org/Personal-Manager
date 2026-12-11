// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sidebar footer's model name and "+N" are read from the app's settings snapshot, and a chat walk
// that marks rows not working changes the list under it. App must hear `route://changed` and read the
// snapshot again, without Settings being opened, and must do it as a settings-only read: help mode is
// not touched (`refreshSettings` also sets it from the stored value, which could undo a toggle whose
// write has not landed yet).

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { settingsFor } from "./lib/directProvidersFixture";
import { claudeRow, geminiRow, localRow, orRow, routeView } from "./lib/routeFixture";
import type { Settings } from "./lib/types";

const m = vi.hoisted(() => ({
  settings: null as unknown,
  handlers: [] as Array<() => void>,
}));

// Every IPC call App makes answers "nothing" except the two this test is about.
vi.mock("./lib/ipc", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const stub = Object.fromEntries(
    Object.keys(real).map((k) => [
      k,
      k.startsWith("on") ? () => Promise.resolve(() => {}) : () => Promise.resolve(null),
    ]),
  );
  return {
    ...stub,
    // Past the vault gates and onboarding, so the sidebar (and its footer) is drawn.
    aiProviderStatus: () =>
      Promise.resolve({ onboarding_done: true, has_cloud_key: true, local_configured: false }),
    listSharedVaults: () => Promise.resolve([]),
    listConversations: () => Promise.resolve([]),
    listProjects: () => Promise.resolve([]),
    listArchivedProjects: () => Promise.resolve([]),
    getSettings: () => Promise.resolve(m.settings),
    onRouteChanged: (h: () => void) => {
      m.handlers.push(h);
      return Promise.resolve(() => {
        m.handlers = m.handlers.filter((x) => x !== h);
      });
    },
  };
});

import App from "./App";
import { CapabilityProvider } from "./lib/capabilities";
import { ThemeProvider, UserTimeProvider } from "./theme";

const down = { kind: "not_working" as const };
const chatList = (rows: ReturnType<typeof orRow>[]): Settings =>
  settingsFor({
    chat_provider: "anthropic",
    chat_cloud_model: "anthropic/claude-sonnet-5-5",
    chat_route: routeView(rows, false),
  });

beforeEach(() => {
  m.handlers = [];
});
afterEach(cleanup);

function renderApp() {
  return render(
    <ThemeProvider>
      <UserTimeProvider surface="main">
        <CapabilityProvider>
          <App />
        </CapabilityProvider>
      </UserTimeProvider>
    </ThemeProvider>,
  );
}

/** The backend announces `route://changed`: every handler App registered runs. */
async function announce() {
  await act(async () => {
    for (const h of m.handlers) h();
  });
}

describe("App's sidebar footer", () => {
  it("drops the +N after route://changed marks the rows behind not working, with Settings never opened", async () => {
    m.settings = chatList([orRow("a/one"), geminiRow(), localRow()]);
    renderApp();
    await waitFor(() => expect(screen.getByText("+2")).toBeTruthy());

    m.settings = chatList([
      orRow("a/one"),
      geminiRow({ status: down }),
      localRow({ status: down }),
    ]);
    await announce();
    await waitFor(() => expect(screen.queryByText("+2")).toBeNull());
  });

  it("names the row that now answers when the first row is the one that went down", async () => {
    m.settings = chatList([claudeRow(), geminiRow(), localRow()]);
    renderApp();
    await waitFor(() => expect(screen.getByText("+2")).toBeTruthy());
    expect(screen.queryByText("This computer")).toBeNull();

    m.settings = chatList([claudeRow({ status: down }), geminiRow({ status: down }), localRow()]);
    await announce();
    await waitFor(() => expect(screen.getAllByText("This computer").length).toBeGreaterThan(0));
    expect(screen.queryByText("+2")).toBeNull();
  });

  it("re-reads the settings only: help mode is left as the person set it", async () => {
    m.settings = { ...chatList([claudeRow(), localRow()]), help_mode: false };
    const { container } = renderApp();
    await waitFor(() => expect(screen.getByText("+1")).toBeTruthy());
    expect(container.querySelector(".help-mode")).toBeNull();

    // The stored value is not what the page shows (a toggle's write has not landed yet): an event
    // must not drag the page to it.
    m.settings = { ...chatList([claudeRow({ status: down }), localRow()]), help_mode: true };
    await announce();
    await waitFor(() => expect(screen.queryByText("+1")).toBeNull());
    expect(container.querySelector(".help-mode")).toBeNull();
  });
});
