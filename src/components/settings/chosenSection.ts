// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, useContext } from "react";

/** The one section on screen, when Settings shows a section beside its list; null when a page shows all of
 *  them, and outside Settings. */
export const ChosenSection = createContext<string | null>(null);

/** Whether a section has the pane to itself. One that folds shows itself open then: the list beside it is
 *  what opens and closes it. */
export const useAlone = (id: string | undefined): boolean => {
  const chosen = useContext(ChosenSection);
  return id !== undefined && chosen === id;
};
