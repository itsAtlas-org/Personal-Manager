// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page asks of the drawing library, and nothing of the library itself: the page and its tests
// need this file alone. mapLibre.ts is the real thing.

import type { Bounds } from "../lib/pm";
import type { Scene } from "./style";
import type { TileDesk } from "./tiles";
import type { View } from "./view";

export interface EngineEvents {
  /** The map came to rest somewhere. */
  moved(view: View): void;
  /** Everything in view is drawn, or has failed: what the desk says about it is final for now. */
  settled(): void;
  /** The computer took its graphics away and didn't give them back. */
  lost(): void;
  /** They came back after all. */
  back(): void;
}

export interface EngineOptions {
  container: HTMLElement;
  view: View;
  scene: Scene;
  /** Jump instead of glide. */
  calm: boolean;
  desk: TileDesk;
  events: EngineEvents;
}

export interface MapEngine {
  /** Draw this from now on. */
  show(scene: Scene): void;
  /** What is in view, a little more than that when the map is turned. */
  bounds(): Bounds;
  view(): View;
  /** One step closer (1) or further away (-1). */
  zoom(step: 1 | -1): void;
  faceNorth(): void;
  /** Ask the desk for everything in view again. */
  reload(): void;
  destroy(): void;
}

/** Start drawing in `container`. Throws where the computer can't draw this kind of map. */
export type StartEngine = (options: EngineOptions) => MapEngine;
