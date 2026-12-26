// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Words in a status colour on a tint of it come from the badge recipe: the bare token is under 4.5:1
// there (theme/contrast.test.ts measures the recipe).

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", () => ({}));

import { tintedBadge } from "../../kit/ui/tone";
import type { EndpointCheck } from "../../lib/types";
import { TokenChip } from "./fitDisplay";
import { EndpointCheckResult } from "./LocalAiEndpoint";

afterEach(cleanup);

describe("Local AI's tinted words", () => {
  it("a chip", () => {
    render(<TokenChip token="--st-look">Tight fit</TokenChip>);
    const chip = screen.getByText("Tight fit");
    expect(chip.style.color).toBe(tintedBadge("--st-look").color);
    expect(chip.style.background).toBe(tintedBadge("--st-look").background);
  });

  it("an address check's verdict", () => {
    const check = {
      reachable: false,
      scheme_verdict: "ok",
      posture: "loopback",
      exposed_on_network: false,
      models: [],
    } as unknown as EndpointCheck;
    render(<EndpointCheckResult check={check} />);
    expect(screen.getByText("Not reachable").style.color).toBe(tintedBadge("--st-due").color);
  });
});
