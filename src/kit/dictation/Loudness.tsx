// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Three bars that rise with the user's voice, while PM listens. */
export function Loudness({ level }: { level: number }) {
  // Speech at a normal distance is far below the loudest there is.
  const height = (share: number) => `${3 + Math.min(1, level * 3) * share * 11}px`;
  return (
    <span aria-hidden="true" className="flex h-3.5 items-center gap-0.5 text-accent-text">
      {[0.55, 1, 0.75].map((share, i) => (
        <span
          key={i}
          className="w-[3px] rounded-full bg-current transition-[height] duration-100 motion-reduce:transition-none"
          style={{ height: height(share) }}
        />
      ))}
    </span>
  );
}
