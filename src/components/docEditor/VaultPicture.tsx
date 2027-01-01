// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One of PM's own pictures in a document that is being read.

import { missingPicture, type Picture, usePicture } from "../../lib/pictures";

export function VaultPicture({ name, alt, width }: Picture) {
  const url = usePicture(name);
  if (url === null) return <span className="pm-markdown-image">[{missingPicture(alt)}]</span>;
  // (Its room isn't known before it is there, unless the document says how wide it is.)
  return (
    <img
      src={url}
      alt={alt}
      title={alt || undefined}
      width={width ?? undefined}
      className="pm-doc-drawn"
    />
  );
}
