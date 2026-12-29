// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// First-run Connect checks the server before saving it, and that check asks whether the server also
// answers on the network. The answer used to be thrown away here (#1214).

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const checkLocalLlmEndpoint = vi.hoisted(() => vi.fn());
const listLocalLlmModels = vi.hoisted(() => vi.fn());
const setLocalLlmRoleModel = vi.hoisted(() => vi.fn());
vi.mock("../../lib/ipc", () => ({
  listLocalLlmModels: () => listLocalLlmModels(),
  checkLocalLlmEndpoint: () => checkLocalLlmEndpoint(),
  probeLocalLlmPorts: () => Promise.resolve([]),
  setLocalLlmEndpoint: (url: string) => Promise.resolve(url),
  setLocalLlmRoleModel: (...a: unknown[]) => setLocalLlmRoleModel(...a),
}));
vi.mock("../../lib/routeSteps", () => ({ placeThisComputer: () => Promise.resolve() }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { rememberServed } from "../../lib/ollamaCloud";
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

beforeEach(() => {
  checkLocalLlmEndpoint.mockResolvedValue(check(true));
  listLocalLlmModels.mockResolvedValue([]);
  setLocalLlmRoleModel.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  rememberServed([]);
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

  it("lists the models once the address is saved, so a copy under another name is known", async () => {
    listLocalLlmModels.mockResolvedValue([{ id: "tiny:1b", embedding: false, cloud: true }]);
    render(<OnboardingLocalConnect onConfigured={() => {}} />);
    await connect();
    expect(listLocalLlmModels).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("option", { name: "tiny:1b (runs in Ollama's cloud)" })).toBeTruthy();
    expect(screen.getByText(/run in Ollama's cloud, so what they read leaves/)).toBeTruthy();
    expect(screen.queryByText(/nothing leaves it/)).toBeNull();
  });

  it("picks a model on this computer ahead of one in Ollama's cloud", async () => {
    checkLocalLlmEndpoint.mockResolvedValue({
      ...check(false),
      assignable: ["big:cloud", "tiny:1b"],
    });
    const onConfigured = vi.fn();
    render(<OnboardingLocalConnect onConfigured={onConfigured} />);
    await connect();
    await waitFor(() => expect(onConfigured).toHaveBeenLastCalledWith(true));
    expect(setLocalLlmRoleModel.mock.calls).toEqual([
      ["chat", "tiny:1b"],
      ["background", "tiny:1b"],
    ]);
    expect(screen.queryByRole("option", { name: "Choose a model" })).toBeNull();
  });

  it("writes nothing for a cloud model until the person says yes", async () => {
    checkLocalLlmEndpoint.mockResolvedValue({ ...check(false), assignable: ["big:cloud"] });
    const onConfigured = vi.fn();
    render(<OnboardingLocalConnect onConfigured={onConfigured} />);
    await connect();
    const select = () => screen.getByRole("combobox") as HTMLSelectElement;
    expect(select().value).toBe("");
    expect(screen.getByRole("option", { name: "Choose a model" })).toBeTruthy();
    const pick = () => fireEvent.change(select(), { target: { value: "big:cloud" } });
    pick();
    expect(screen.getByRole("dialog").textContent).toContain(
      "what chat and background work read is sent there.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(setLocalLlmRoleModel).not.toHaveBeenCalled();
    expect(onConfigured).not.toHaveBeenCalledWith(true);
    expect(select().value).toBe("");
    pick();
    fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
    await waitFor(() => expect(onConfigured).toHaveBeenLastCalledWith(true));
    expect(setLocalLlmRoleModel.mock.calls).toEqual([
      ["chat", "big:cloud"],
      ["background", "big:cloud"],
    ]);
  });

  it("says nothing for a server only this computer can reach", async () => {
    checkLocalLlmEndpoint.mockResolvedValue(check(false));
    render(<OnboardingLocalConnect onConfigured={() => {}} />);
    await connect();
    expect(screen.queryByText(/answers on your network/)).toBeNull();
  });
});

describe("Connect when setup is run again", () => {
  it("picks no model by itself, so the one in use is never replaced", async () => {
    render(<OnboardingLocalConnect onConfigured={() => {}} askFirst />);
    await connect();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("");
    expect(setLocalLlmRoleModel).not.toHaveBeenCalled();
  });
});
