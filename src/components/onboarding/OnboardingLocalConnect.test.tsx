// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// First-run Connect checks the server before saving it, and that check asks whether the server also
// answers on the network. The answer used to be thrown away here (#1214).

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const checkLocalLlmEndpoint = vi.hoisted(() => vi.fn());
vi.mock("../../lib/ipc", () => ({
  checkLocalLlmEndpoint: () => checkLocalLlmEndpoint(),
  probeLocalLlmPorts: () => Promise.resolve([]),
  setLocalLlmEndpoint: (url: string) => Promise.resolve(url),
  setLocalLlmRoleModel: () => Promise.resolve(),
}));
vi.mock("../../lib/routeSteps", () => ({ placeThisComputer: () => Promise.resolve() }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "slate", mode: "dark", accent: "mono", depth: "standard" }),
}));

import { OnboardingLocalConnect } from "./OnboardingLocalConnect";

const EXPOSED = "This server also answers on your network, not just this machine.";

const check = (exposed: boolean) => ({
  reachable: true,
  normalized_url: "http://127.0.0.1:11434",
  models: ["tiny:1b"],
  assignable: ["tiny:1b"],
  posture: "loopback",
  scheme_verdict: "ok",
  exposed_on_network: exposed,
  message: exposed ? EXPOSED : null,
});

async function connect() {
  const box = screen.getByPlaceholderText("http://localhost:11434");
  fireEvent.change(box, { target: { value: "http://127.0.0.1:11434" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(screen.getByRole("combobox")).toBeTruthy());
}

beforeEach(() => checkLocalLlmEndpoint.mockResolvedValue(check(true)));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("first-run Connect", () => {
  it("says when the server is open to the network, and drops it when the address changes", async () => {
    render(<OnboardingLocalConnect onConfigured={() => {}} />);
    await connect();
    expect(screen.getByText(EXPOSED)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("http://localhost:11434"), {
      target: { value: "http://127.0.0.1:1234" },
    });
    expect(screen.queryByText(EXPOSED)).toBeNull();
  });

  it("says nothing for a server only this computer can reach", async () => {
    checkLocalLlmEndpoint.mockResolvedValue(check(false));
    render(<OnboardingLocalConnect onConfigured={() => {}} />);
    await connect();
    expect(screen.queryByText(/answers on your network/)).toBeNull();
  });
});
