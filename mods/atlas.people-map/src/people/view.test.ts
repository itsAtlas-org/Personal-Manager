// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { bringIn, drawnRadius, fit, moveBy, steppedZoom, wheelFactor, zoomAt } from "./view";

const SIZE = { width: 800, height: 600 };
const VIEW = { k: 1, x: 400, y: 300 };

it("shows everybody, in the middle, and doesn't blow a few people up", () => {
  const far = new Map([
    ["a", { x: -1000, y: 0 }],
    ["b", { x: 3000, y: 100 }],
  ]);
  const view = fit(far, SIZE);
  for (const { x } of far.values()) {
    expect(x * view.k + view.x).toBeGreaterThan(0);
    expect(x * view.k + view.x).toBeLessThan(SIZE.width);
  }
  expect(fit(new Map([["a", { x: 5, y: 5 }]]), SIZE).k).toBeLessThan(2);
  expect(fit(new Map(), SIZE)).toEqual(VIEW);
});

it("zooms about the pointer, and only so far", () => {
  const closer = zoomAt(VIEW, 2, 100, 100);
  expect([(100 - closer.x) / closer.k, (100 - closer.y) / closer.k]).toEqual([-300, -200]);
  expect(zoomAt(VIEW, 1e9, 0, 0).k).toBe(4);
  expect(zoomAt(VIEW, 1e-9, 0, 0).k).toBe(0.05);
  expect(wheelFactor(100) * wheelFactor(-100)).toBeCloseTo(1);
});

it("brings in somebody outside, and leaves the map alone for somebody inside", () => {
  expect(bringIn(VIEW, { x: 0, y: 0 }, SIZE)).toBe(VIEW);
  expect(bringIn(VIEW, { x: 5000, y: 0 }, SIZE)).toEqual({ k: 1, x: -4600, y: 300 });
  expect(moveBy(VIEW, 5, -5)).toEqual({ k: 1, x: 405, y: 295 });
});

it("draws a dot that can be seen from far away and doesn't cover the names from close by", () => {
  expect(drawnRadius(8, 0.05) * 0.05).toBeCloseTo(3.5);
  expect(drawnRadius(8, 4) * 4).toBe(16);
  expect(steppedZoom(1.03)).toBe(1);
});
