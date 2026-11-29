// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// This computer's zone, kept current while PM runs (#1172 D3): a trip or a clock set by hand changes
// it under the open window, and the calendar keys its body on this hook. Node re-reads its zone when
// `TZ` is set (`vi.stubEnv`), which stands in for the OS change.

import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDeviceZone, useSameDateAcrossZones } from "./useDeviceZone";

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/London");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("useDeviceZone", () => {
  it("reads the zone at mount", () => {
    const { result } = renderHook(() => useDeviceZone());
    expect(result.current).toBe("Europe/London");
  });

  it("follows a change when the window regains focus", () => {
    const { result } = renderHook(() => useDeviceZone());
    vi.stubEnv("TZ", "Europe/Paris");
    expect(result.current).toBe("Europe/London"); // nothing has asked yet
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe("Europe/Paris");
  });

  it("follows a change when the window becomes visible again", () => {
    const { result } = renderHook(() => useDeviceZone());
    vi.stubEnv("TZ", "America/New_York");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    // jsdom's document is always visible.
    expect(result.current).toBe("America/New_York");
  });

  it("follows a change on the minute tick, with no focus at all", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useDeviceZone());
    vi.stubEnv("TZ", "Asia/Tokyo");
    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(result.current).toBe("Europe/London");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).toBe("Asia/Tokyo");
  });
});

describe("useSameDateAcrossZones", () => {
  it("moves the day in the same commit as the zone, before anything can paint (verify N1)", () => {
    // Outside act(), so React schedules as it does in PM: an update from a layout effect lands in
    // the commit that ran it, one from a passive effect only later, after a frame with the old day.
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnv = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.createElement("div");
    const root = createRoot(host);
    let moveTo: (zone: string) => void = () => {};
    function Day() {
      const [zone, setZone] = useState("Europe/Paris");
      moveTo = setZone;
      // Midnight on 15 January in Paris, the day on screen.
      const [day, setDay] = useState(() => new Date("2026-01-14T23:00:00Z"));
      useSameDateAcrossZones(zone, setDay);
      return (
        <p>
          {zone} {day.toISOString()}
        </p>
      );
    }
    try {
      flushSync(() => root.render(<Day />));
      expect(host.textContent).toBe("Europe/Paris 2026-01-14T23:00:00.000Z");
      // The computer is in London now (`TZ`): the same date, at London's midnight.
      flushSync(() => moveTo("Europe/London"));
      expect(host.textContent).toBe("Europe/London 2026-01-15T00:00:00.000Z");
    } finally {
      root.unmount();
      g.IS_REACT_ACT_ENVIRONMENT = actEnv;
    }
  });
});
