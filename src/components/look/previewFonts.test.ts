// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPreviewFontsWhenQuiet } from "./previewFonts";

const load = vi.fn<(font: string, text: string) => Promise<unknown[]>>(() => Promise.resolve([]));

beforeEach(() => {
  vi.useFakeTimers();
  load.mockClear();
  Object.defineProperty(document, "fonts", { value: { load }, configurable: true });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, "fonts");
});

describe("the previews' fonts", () => {
  it("are read once PM is left alone, one face for each look", () => {
    readPreviewFontsWhenQuiet();
    vi.advanceTimersByTime(1500);
    window.dispatchEvent(new Event("pointermove"));
    vi.advanceTimersByTime(1500);
    expect(load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(load.mock.calls.map(([font]) => font.split(",")[0])).toEqual([
      "700 1em 'Familjen Grotesk'",
      "500 1em 'Newsreader'",
      "700 1em 'IBM Plex Sans Condensed'",
      "700 1em 'Hanken Grotesk'",
      "700 1em 'Instrument Sans'",
      "700 1em 'Archivo'",
      "700 1em 'Kalam'",
    ]);
    window.dispatchEvent(new Event("pointermove"));
    vi.advanceTimersByTime(5000);
    expect(load).toHaveBeenCalledTimes(7);
  });

  it("aren't read after it is called off", () => {
    readPreviewFontsWhenQuiet()();
    vi.advanceTimersByTime(5000);
    expect(load).not.toHaveBeenCalled();
  });
});
