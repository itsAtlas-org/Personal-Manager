// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Makes a small zip the way Google's are made, for the tests. Ships nowhere: only tests import it.

export interface ZipOptions {
  /** Write the places and sizes the way a zip over 4 GB does. */
  wide?: boolean;
  /** Keep the files as they are. */
  stored?: boolean;
}

/** So many bytes, with these numbers in them: where, how long, what. */
function block(length: number, numbers: readonly [number, 2 | 4 | 8, number][]): Uint8Array {
  const view = new DataView(new ArrayBuffer(length));
  for (const [at, size, value] of numbers) {
    if (size === 2) view.setUint16(at, value, true);
    else if (size === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
  }
  return new Uint8Array(view.buffer);
}

const deflated = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const packed = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(packed).arrayBuffer());
};

export async function makeZip(
  files: Readonly<Record<string, string | Uint8Array>>,
  { wide = false, stored = false }: ZipOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const MOVED = 0xffffffff;
  const parts: Uint8Array[] = [];
  const listed: Uint8Array[] = [];
  let at = 0;
  const words = new TextEncoder();
  for (const [name, inside] of Object.entries(files)) {
    const title = words.encode(name);
    const bytes = typeof inside === "string" ? words.encode(inside) : inside;
    const { length: size } = bytes;
    const packed = stored ? bytes : await deflated(bytes);
    const method = stored ? 0 : 8;
    const local = block(30, [
      [0, 4, 0x04034b50],
      [8, 2, method],
      [18, 4, packed.length],
      [22, 4, size],
      [26, 2, title.length],
    ]);
    const extra = wide
      ? block(28, [
          [0, 2, 1],
          [2, 2, 24],
          [4, 8, size],
          [12, 8, packed.length],
          [20, 8, at],
        ])
      : new Uint8Array(0);
    const entry = block(46, [
      [0, 4, 0x02014b50],
      [10, 2, method],
      [20, 4, wide ? MOVED : packed.length],
      [24, 4, wide ? MOVED : size],
      [28, 2, title.length],
      [30, 2, extra.length],
      [42, 4, wide ? MOVED : at],
    ]);
    parts.push(local, title, packed);
    listed.push(entry, title, extra);
    at += local.length + title.length + packed.length;
  }
  const list = listed.reduce((sum, part) => sum + part.length, 0);
  const count = Object.keys(files).length;
  if (wide) {
    listed.push(
      block(56, [
        [0, 4, 0x06064b50],
        [4, 8, 44],
        [32, 8, count],
        [40, 8, list],
        [48, 8, at],
      ]),
      block(20, [
        [0, 4, 0x07064b50],
        [8, 8, at + list],
      ]),
    );
  }
  const end = block(22, [
    [0, 4, 0x06054b50],
    [10, 2, wide ? 0xffff : count],
    [12, 4, wide ? MOVED : list],
    [16, 4, wide ? MOVED : at],
  ]);
  return new Uint8Array(await new Blob([...parts, ...listed, end] as BlobPart[]).arrayBuffer());
}
