// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How much of a usual whole day there is so far, as a ring. It is no target: a full ring is a day like the others.

import type { ReactNode } from "react";
import { colourOf, washOf } from "../health/palette";

const R = 44;
const ROUND = 2 * Math.PI * R;

export function Ring({ share, children }: { share: number; children: ReactNode }) {
  const full = Math.min(1, Math.max(0, share));
  return (
    <div className="relative size-40 shrink-0">
      <svg aria-hidden viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <circle cx={50} cy={50} r={R} fill="none" stroke={washOf("movement", 18)} strokeWidth={8} />
        {full > 0 && (
          <circle
            data-ring={Math.round(full * 100)}
            cx={50}
            cy={50}
            r={R}
            fill="none"
            stroke={colourOf("movement")}
            strokeWidth={8}
            strokeLinecap="round"
            strokeDasharray={`${full * ROUND} ${ROUND}`}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center px-5 text-center">
        {children}
      </div>
    </div>
  );
}

/** The same as a straight line, for what stands beside the ring. */
export function Meter({ share }: { share: number }) {
  return (
    <div
      aria-hidden
      className="h-1.5 overflow-hidden rounded-full"
      style={{ background: washOf("movement", 18) }}
    >
      <div
        className="h-full rounded-full"
        style={{
          width: `${Math.min(1, Math.max(0, share)) * 100}%`,
          background: colourOf("movement"),
        }}
      />
    </div>
  );
}
