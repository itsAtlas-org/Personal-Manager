// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// AI & Models' "On battery" on the Power page: the very same controls, with what they need read here.

import { useEffect, useState } from "react";

import { getLocalLlmConfig } from "../../lib/ipc";
import { anyLocalRole } from "../../lib/powerRoute";
import type { LocalLlmConfig } from "../../lib/types";
import { useLocalLlmStatus } from "../../lib/useLocalLlmStatus";
import { LocalAiPower } from "../localai/LocalAiPower";
import { LocateProvider } from "../localai/SectionLink";

export function ModelsOnBattery({ onOpen }: { onOpen: (place: string) => void }) {
  const status = useLocalLlmStatus(true);
  const [config, setConfig] = useState<LocalLlmConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    getLocalLlmConfig()
      .then((read) => here && setConfig(read))
      .catch((e: unknown) => here && setError(String(e)));
    return () => {
      here = false;
    };
  }, []);
  return (
    <LocateProvider locate={onOpen}>
      <LocalAiPower
        // Until the settings are read it is still loading, and not without a model.
        status={config && status}
        configured={config === null || !!config.base_url}
        anyLocalRoleWithModel={config === null || anyLocalRole(config)}
        elsewhere={config?.server_elsewhere}
        error={error}
        onError={setError}
        onPowerPage
      />
    </LocateProvider>
  );
}
