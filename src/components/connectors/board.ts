// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a connector's blocks (Calendar, Contacts, Drive, Mail) and its page agree on what to draw. Each
// block looks after one service for every account, and the page shows one card per account: the block
// says which accounts it has and how they stand, and draws into the card that is open.

import { createContext, useContext } from "react";
import type { SyncItem } from "../../lib/syncQueue";
import type { TileTone } from "./AccountCard";

/** What the page knows of one service of one account. */
export interface PartState {
  account: string;
  status: string;
  tone: TileTone;
  /** Its "Sync now", where it can be synced as it stands. */
  sync?: SyncItem;
}

export interface Board {
  /** A block's accounts; null until it has read them. */
  report: (service: string, parts: PartState[] | null) => void;
  /** The settings on screen: which service, of which account (null: an account still to be added). */
  open: { service: string; account: string | null } | null;
  /** Where they are drawn. */
  slot: HTMLElement | null;
}

/** Null outside a board: a block then draws everything it has, one account under another. */
export const BoardContext = createContext<Board | null>(null);

export const useOnBoard = () => useContext(BoardContext) !== null;

/** The same address, however it was typed. */
export const sameAccount = (a: string, b: string | null) =>
  b !== null && a.toLowerCase() === b.toLowerCase();
