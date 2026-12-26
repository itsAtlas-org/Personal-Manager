// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The surfaces that draw the rule of `lib/ollamaCloud.ts`: a model in Ollama's cloud is never "local"
// in the composer, and is marked in the Local AI tab before the server's list has been read.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/ipc", () => ({
  routeStatus: vi.fn().mockResolvedValue({ chat: { entries: [] }, background: { entries: [] } }),
  setLocalLlmRoleModel: vi.fn(),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal()),
  useTheme: () => ({ depth: "standard" }),
}));

import { PowerConsentAsk } from "./PowerConsentStrip";
import { LocalAiEndpoint } from "./localai/LocalAiEndpoint";
import { ProviderChip } from "./ProviderChip";
import { LocalAiRoles } from "./localai/LocalAiRoles";
import { INERT_POWER_VIEW } from "../lib/powerRoute";
import type { LocalLlmConfig, LocalLlmStatus } from "../lib/types";

const ID = "gpt-oss:120b-cloud";

const status: LocalLlmStatus = {
  configured: true,
  reachable: true,
  in_cooldown: false,
  cooldown_remaining_s: 0,
  background_cooldown_remaining_s: 0,
  probed_now: true,
  chat_local_model: ID,
  background_local_model: null,
  served_window: null,
  served_window_proven: false,
  window_source: null,
  chat_answering: false,
  background_answering: false,
  chat_loaded: null,
  background_loaded: null,
  chat_released: false,
  background_released: false,
  power: {
    ...INERT_POWER_VIEW,
    chat: { ...INERT_POWER_VIEW.chat, effective: "local_only" },
  },
};

afterEach(cleanup);

describe("a model in Ollama's cloud", () => {
  it("is not called local by the composer's chip", () => {
    const { container } = render(<ProviderChip status={status} />);
    expect(container.textContent).toBe("Ollama·connected");
  });

  it('is not kept "local" by the battery question\'s button', () => {
    const role = { ...INERT_POWER_VIEW.chat, route: "needs_consent" as const, local_model: ID };
    render(<PowerConsentAsk power={{ ...INERT_POWER_VIEW, chat: role }} />);
    expect(screen.getByRole("button", { name: "Don't move it" })).toBeTruthy();
    expect(document.body.textContent).toContain('"Don\'t move it" lasts until you quit PM');
    expect(document.body.textContent).not.toContain("Keep using local");
  });

  it("is an exception in the Local AI tab's privacy fold", () => {
    render(
      <LocalAiEndpoint
        config={{ base_url: "http://localhost:11434", chat_model: ID } as LocalLlmConfig}
        status={status}
        configured
        onReload={vi.fn()}
        onError={vi.fn()}
        onEndpointChanged={vi.fn()}
        detected={null}
        onDetect={vi.fn()}
        guideInStart={false}
        pickContext={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /What leaves your device/ }));
    expect(document.body.textContent).toContain(
      "There are two exceptions. A model that runs in Ollama's cloud sends what it reads to Ollama.",
    );
  });

  it("is marked in the Local AI tab before the server's list has been read", () => {
    render(
      <LocalAiRoles
        config={
          {
            base_url: "http://localhost:11434",
            chat_model: ID,
            chat_routing: "local",
            background_model: null,
            background_routing: "cloud",
          } as LocalLlmConfig
        }
        status={status}
        served={[]}
        servedLoaded={false}
        configured
        coResidency={null}
        anyLocalRoleWithModel
        roleTests={{ testing: null, tests: {}, runTest: vi.fn(), clearTest: vi.fn() }}
        measuring={false}
        onConfigPatch={vi.fn()}
        onError={vi.fn()}
      />,
    );
    expect(screen.getByText(`Runs on ${ID} (runs in Ollama's cloud).`)).toBeTruthy();
    expect(screen.getByRole("option", { name: `${ID} (runs in Ollama's cloud)` })).toBeTruthy();
    expect(screen.getByText("How your model in Ollama's cloud is used")).toBeTruthy();
  });
});
