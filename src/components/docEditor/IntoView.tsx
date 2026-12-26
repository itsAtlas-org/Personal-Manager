// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM has to say about a save, brought into view as it is said (#1135). In a small window it stands
// below the text in a part that scrolls, and a Save that was refused would seem to do nothing.

import { type ReactNode, useEffect, useRef } from "react";

export function IntoView({
  when,
  children,
}: {
  /** Another value brings it into view again. */
  when?: unknown;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // "nearest": anything else scrolls the whole app along.
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [when]);
  // The margin matches the padding of the part that scrolls, or "nearest" stops flush against its edge.
  return (
    <div ref={ref} className="scroll-my-3">
      {children}
    </div>
  );
}
