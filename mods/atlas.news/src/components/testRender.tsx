// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole page over a stand-in store, for the tests of what the person sees and does. Ships nowhere:
// only tests import it.

import { render, screen } from "@testing-library/react";
import { App } from "../frame/App";
import type { FakeStore } from "./fakeStore";

const NO_THEME = { get: async () => null, set: async () => {} };

export function renderNews(store: FakeStore): void {
  render(<App theme={NO_THEME} store={store} />);
}

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const headlines = () =>
  screen.queryAllByRole("heading", { level: 3 }).map((h) => h.textContent);
export const sections = () =>
  screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent);
