// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The circle beside somebody's name: their photo, or the first letters of their name. It only decorates
// (the name is always beside it), so it is hidden from a screen reader.

import { personCircleBackground, personInitials } from "../../lib/people";
import { usePhoto, type PhotoShelf } from "../../lib/personPhotos";

export function PersonCircle({
  id,
  ident,
  name,
  photo,
  load,
  className,
}: {
  id: number;
  /** What the colour goes by: their `uid`. */
  ident: string;
  name: string;
  /** The number of their photo, if they have one. */
  photo: string | null | undefined;
  load: PhotoShelf;
  /** Its size and the size of the letters. */
  className: string;
}) {
  const src = usePhoto(id, photo, load);
  return (
    <span
      aria-hidden
      style={{ background: personCircleBackground(ident) }}
      className={`relative grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold text-ink ${className}`}
    >
      {personInitials(name)}
      {src && (
        <img
          src={src}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </span>
  );
}
