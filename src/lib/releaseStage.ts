// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether this PM is an alpha or a beta, by the end of its version. Rust has its own half, for the titles of
// the windows (`release_stage.rs`).

import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

/** The running version, such as "3.88.0-alpha". Null until it is read. It can't change while PM is open. */
export function useAppVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    getVersion()
      .then((v) => !gone && setVersion(v))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  return version;
}

export type ReleaseStage = "alpha" | "beta";

/** Null for a version with no such end, and before it is known. */
export function releaseStage(version: string | null): ReleaseStage | null {
  const end = /^[\d.]+-(alpha|beta)\b/.exec(version ?? "");
  return end ? (end[1] as ReleaseStage) : null;
}
