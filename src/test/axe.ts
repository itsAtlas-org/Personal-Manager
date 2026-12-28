// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// axe's accessibility rules over a test's rendered page (#1179). Test-only: nothing PM ships imports
// this.

import axe from "axe-core";

/** What axe finds wrong under `node`, as the rule and the elements it names; empty when nothing is. */
export async function violations(node: Element): Promise<{ id: string; targets: string[] }[]> {
  const result = await axe.run(node, {
    rules: {
      // jsdom draws nothing, so contrast can't be worked out here.
      "color-contrast": { enabled: false },
      // A test renders one piece of a page, which has no landmarks around it.
      region: { enabled: false },
    },
  });
  return result.violations.map((v) => ({
    id: v.id,
    targets: v.nodes.map((n) => n.target.join(" ")),
  }));
}
