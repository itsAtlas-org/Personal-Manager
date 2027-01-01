// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where sharing a vault with another Windows account begins (#337). It is here and not in Settings because
// PM is made for one person, and hardly anybody has two accounts that should hold the same PM. Once a vault
// is shared, Settings > Data & Security manages it.

import { useCallback, useEffect, useState } from "react";
import { vaultStatus } from "../../lib/ipc";
import { PLATFORM } from "../../lib/setupGuide";
import type { VaultStatus } from "../../lib/types";
import { ShareVaultWizard } from "../ShareVaultWizard";
import { Button } from "../ui";
import { DevPanel } from "./DevPanel";

export function ShareVaultPanel() {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [open, setOpen] = useState(false);
  const read = useCallback(
    () =>
      vaultStatus()
        .then(setStatus)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    void read();
  }, [read]);

  return (
    <DevPanel
      title="Share the vault with another Windows account"
      helpId="settings-vault-share"
      subtitle="For one person with two accounts on this PC. Whoever opens the vault sees everything in it."
    >
      {PLATFORM !== "windows" ? (
        <p className="text-xs text-ink3">Only PM on Windows can share a vault.</p>
      ) : status?.mode === "passphrase" ? (
        <p className="text-xs text-ink3">
          This vault is shared. Manage it in Settings → Data &amp; Security → Your data.
        </p>
      ) : (
        <Button variant="secondary" disabled={!status} onClick={() => setOpen(true)}>
          Share with other accounts…
        </Button>
      )}
      <ShareVaultWizard
        open={open}
        onClose={() => setOpen(false)}
        status={status}
        onChanged={read}
      />
    </DevPanel>
  );
}
