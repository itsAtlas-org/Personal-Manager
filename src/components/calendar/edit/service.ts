// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The service of the event an editor or a question is about (#1490), for the fields inside it: what
// they say, and which of them that service has. Google's unless a parent says otherwise.

import { createContext, useContext } from "react";
import { inOutlook, isOutlook, type Say } from "../../../lib/calendarEdit/serviceWords";

export interface Service {
  outlook: boolean;
  say: Say;
}

const GOOGLE: Service = { outlook: false, say: (sentence) => sentence };
const OUTLOOK: Service = { outlook: true, say: inOutlook };

/** The service of the event, calendar or account `id`. */
export const serviceOf = (id: string | null | undefined): Service =>
  isOutlook(id) ? OUTLOOK : GOOGLE;

export const ServiceContext = createContext<Service>(GOOGLE);

export const useService = (): Service => useContext(ServiceContext);
