// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page asks of the drawing library, and nothing of the library itself: the page and its tests
// need this file alone. mapLibre.ts is the real thing.

import type { Bounds } from "../lib/pm";
import type { Scene } from "./style";
import type { TileDesk } from "./tiles";
import type { View } from "./view";

export interface EngineEvents {
  /** The map came to rest somewhere, and that is as far away as this window lets it go or not. */
  moved(view: View, isFurthest: boolean): void;
  /** Everything in view is drawn, or a part of it has just failed: time to see what the desk says about it.
   *  `zoom` is the map's own, not rounded as a `View` is. */
  settled(zoom: number): void;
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
  /** The map is as far away as this window lets it go. */
  isFurthest(): boolean;
  /** What is in view, a little more than that when the map is turned. */
  bounds(): Bounds;
  /** One step closer (1) or further away (-1). */
  zoom(step: 1 | -1): void;
  faceNorth(): void;
  /** Put the keyboard on the map. */
  focus(): void;
  /** Ask the desk for everything in view again, once nothing is on its way any more. */
  reload(): void;
  destroy(): void;
}

/** Start drawing in `container`. Throws where the computer can't draw this kind of map. */
export type StartEngine = (options: EngineOptions) => MapEngine;
