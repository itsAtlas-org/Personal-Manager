// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which labels in the People sidebar are folded, remembered on this computer like PM's other folds
// (`lib/foldPrefs`). A label is open until it is folded.

import { useCallback, useMemo, useState } from "react";
import { readFold, writeFold } from "../../lib/foldPrefs";
import type { PersonLabel } from "../../lib/types";

/** By `uid`, so a label deleted and put back is folded as it was. */
const keyOf = (label: PersonLabel) => `people.label.${label.uid}`;

export interface LabelFolds {
  closed: ReadonlySet<number>;
  /** Fold (`false`) or open some labels. */
  set: (labels: readonly PersonLabel[], open: boolean) => void;
}

export function useLabelFolds(labels: readonly PersonLabel[]): LabelFolds {
  // Moves on every write, so the set is read again: the store is the one place a fold is kept.
  const [writes, setWrites] = useState(0);
  const closed = useMemo(
    () => new Set(labels.filter((l) => readFold(keyOf(l)) === false).map((l) => l.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [labels, writes],
  );
  const set = useCallback((some: readonly PersonLabel[], open: boolean) => {
    for (const label of some) writeFold(keyOf(label), open);
    setWrites((n) => n + 1);
  }, []);
  return useMemo(() => ({ closed, set }), [closed, set]);
}
