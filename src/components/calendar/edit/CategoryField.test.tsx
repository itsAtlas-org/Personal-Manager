// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// An Outlook event's categories (#1490): one button for each of the account's, several at once; one the
// account's list doesn't hold can still be taken off, and taking off the last leaves none.

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ColourChoice } from "../../../lib/types";
import { CategoryField } from "./CategoryField";

afterEach(cleanup);

const OFFERED = [
  { name: "Travel", color: "#0078d4" },
  { name: "Study", color: null },
];

function harness(start: ColourChoice, offered = OFFERED, disabled = false) {
  const chosen: ColourChoice[] = [];
  function Host() {
    const [value, setValue] = useState(start);
    return (
      <CategoryField
        value={value}
        offered={offered}
        disabled={disabled}
        onChange={(next) => {
          chosen.push(next);
          setValue(next);
        }}
      />
    );
  }
  const { container } = render(<Host />);
  return { chosen, container };
}

const pill = (name: string) => screen.getByRole("button", { name });
const pressed = (name: string) => pill(name).getAttribute("aria-pressed") === "true";

describe("CategoryField", () => {
  it("takes several, keeps their order, and none is the calendar's colour", () => {
    const { chosen } = harness({ kind: "calendar" });
    expect(screen.getByRole("group", { name: "Categories" })).toBeTruthy();
    fireEvent.click(pill("Study"));
    fireEvent.click(pill("Travel"));
    expect(chosen[chosen.length - 1]).toEqual({ kind: "categories", names: ["Study", "Travel"] });
    expect(pressed("Travel") && pressed("Study")).toBe(true);
    fireEvent.click(pill("Study"));
    expect(chosen[chosen.length - 1]).toEqual({ kind: "categories", names: ["Travel"] });
    fireEvent.click(pill("Travel"));
    expect(chosen[chosen.length - 1]).toEqual({ kind: "calendar" });
  });

  it("shows one the account's list doesn't hold, so it can be taken off", () => {
    const { chosen } = harness({ kind: "categories", names: ["Theirs", "Travel"] });
    expect(pressed("Theirs")).toBe(true);
    fireEvent.click(pill("Theirs"));
    expect(chosen).toEqual([{ kind: "categories", names: ["Travel"] }]);
    expect(screen.queryByRole("button", { name: "Theirs" })).toBeNull();
  });

  it("is not there without a category, and can't be changed where it is closed", () => {
    expect(harness({ kind: "calendar" }, []).container.textContent).toBe("");
    cleanup();
    const { chosen } = harness({ kind: "calendar" }, OFFERED, true);
    fireEvent.click(pill("Travel"));
    expect(chosen).toEqual([]);
  });
});
