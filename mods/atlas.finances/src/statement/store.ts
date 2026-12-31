// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page keeps of bank statements: the payments, how each bank's file is laid out, and what the person
// said to each suggestion. The files themselves are never kept. Both keys begin with `private-`, which PM's
// assistant doesn't read (`mod_data.rs`): an AI model may see what the assistant reads.

import { shelf, type Queue } from "../lib/shelf";
import type { Read } from "../money/stored";
import { readLayout, type Layout } from "./layout";
import {
  fitting,
  merge,
  PAYMENTS_MOST,
  readPayments,
  writePayments,
  type Payment,
} from "./payments";
import { formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";

export interface Statements {
  /** The newest first. */
  payments: readonly Payment[];
  layouts: readonly Layout[];
  /** The keys of the suggestions that were added or left out. */
  answered: readonly string[];
  /** One of the two can't be read, so both are left alone. */
  locked: boolean;
}

export const NO_STATEMENTS: Statements = {
  payments: [],
  layouts: [],
  answered: [],
  locked: false,
};

export interface StatementStore {
  open(): Promise<void>;
  /** Add what is new in a file, and remember its layout. What to tell the person. */
  add(layout: Layout, payments: readonly Payment[]): string;
  /** Delete every payment of one account. */
  forget(account: string): void;
  /** The person said yes or no to a suggestion. */
  answer(key: string): void;
}

const LAYOUTS_MOST = 50;
const ANSWERED_MOST = 500;
const KEY_MOST = 400;

type Asked = Pick<Statements, "layouts" | "answered">;

export function readAsked(raw: unknown): Read<Asked> {
  if (raw === null) return { kind: "none" };
  const bad = { kind: "unreadable" } as const;
  if (typeof raw !== "object" || Array.isArray(raw)) return bad;
  const { v, layouts, answered } = raw as Record<string, unknown>;
  if (v !== 1 || !Array.isArray(layouts) || !Array.isArray(answered)) return bad;
  const read = layouts.map(readLayout);
  if (read.includes(null)) return bad;
  if (!answered.every((k) => typeof k === "string" && k.length <= KEY_MOST)) return bad;
  return { kind: "ok", value: { layouts: read as Layout[], answered: answered as string[] } };
}

export function statementStore(options: {
  queue: Queue;
  show(statements: Statements, problem: string | null): void;
}): StatementStore {
  const { queue } = options;
  let state = NO_STATEMENTS;
  const locks = { payments: false, asked: false };
  const show = (patch: Partial<Statements>, problem: string | null) => {
    state = { ...state, ...patch, locked: locks.payments || locks.asked };
    options.show(state, problem);
  };

  const payments = shelf<readonly Payment[]>({
    key: "private-payments",
    empty: [],
    read: readPayments,
    write: writePayments,
    show: (value, problem) => {
      locks.payments = value === null;
      show({ payments: value ?? [] }, problem);
    },
    queue,
  });
  const asked = shelf<Asked>({
    key: "private-statements",
    empty: { layouts: [], answered: [] },
    read: readAsked,
    write: ({ layouts, answered }) => ({ v: 1, layouts, answered }),
    show: (value, problem) => {
      locks.asked = value === null;
      show(value ?? { layouts: [], answered: [] }, problem);
    },
    queue,
  });

  return {
    async open() {
      await payments.open();
      await asked.open();
    },
    add(layout, file) {
      const mine = file.map((p) => ({ ...p, account: layout.account }));
      const { payments: all, fresh, here } = merge(state.payments, mine);
      const room = fitting(all).length === all.length;
      payments.change((kept) => fitting(merge(kept, mine).payments));
      asked.change(({ layouts, answered }) => ({
        layouts: [layout, ...layouts.filter((l) => l.mark !== layout.mark)].slice(0, LAYOUTS_MOST),
        answered,
      }));
      const said = [
        sayCount(fresh, "{n} payment came in.", "{n} payments came in.", {
          n: formatNumber(fresh),
        }),
      ];
      if (here > 0) {
        said.push(
          sayCount(
            here,
            "{n} was here already and isn't counted again.",
            "{n} were here already and aren't counted again.",
            { n: formatNumber(here) },
          ),
        );
      }
      if (!room) {
        said.push(
          say("Finances has room for the newest {paymentsmost} at most, so the oldest went.", {
            paymentsmost: formatNumber(PAYMENTS_MOST),
          }),
        );
      }
      return said.join(" ");
    },
    forget(account) {
      payments.change((kept) => kept.filter((p) => p.account !== account));
    },
    answer(key) {
      asked.change(({ layouts, answered }) => ({
        layouts,
        answered: [...answered.filter((k) => k !== key), key.slice(0, KEY_MOST)].slice(
          -ANSWERED_MOST,
        ),
      }));
    },
  };
}
