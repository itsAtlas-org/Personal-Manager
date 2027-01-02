// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading a few small files out of a zip that can be 50 GB: only its list of contents, at the end, and the
// parts that are asked for are read from the disk. The pictures in it are never touched.
//
// The format is PKWARE's APPNOTE 6.3.10; the section each number is from stands beside it.

/** The file is damaged, or not all of it is there. Whoever reads it says so in their own words. */
export class ZipError extends Error {}

export interface ZipEntry {
  name: string;
  /** Bytes in the zip, and unpacked. */
  packed: number;
  size: number;
  /** 0 is stored as it is, 8 is deflated. */
  method: number;
  /** Where its own header starts. */
  at: number;
}

const END = 0x06054b50; // 4.3.16
const END_64 = 0x06064b50; // 4.3.14
const END_64_PLACE = 0x07064b50; // 4.3.15
const LISTED = 0x02014b50; // 4.3.12
const LOCAL = 0x04034b50; // 4.3.7
const END_LENGTH = 22;
const COMMENT_MOST = 0xffff;
const MOVED = 0xffffffff;
/** A list of a million files is about 100 MB. */
const LIST_MOST = 512 * 1024 * 1024;

const view = async (file: Blob, from: number, to: number): Promise<DataView> => {
  if (from < 0 || to > file.size || to < from) throw new ZipError("damaged");
  return new DataView(await file.slice(from, to).arrayBuffer());
};

/** A number of 8 bytes. A file has fewer than 2^53 of them. */
const long = (at: DataView, offset: number): number =>
  at.getUint32(offset, true) + at.getUint32(offset + 4, true) * 2 ** 32;

async function listPlace(file: Blob): Promise<{ from: number; length: number }> {
  const start = Math.max(0, file.size - END_LENGTH - COMMENT_MOST - 20);
  const tail = await view(file, start, file.size);
  let end = tail.byteLength - END_LENGTH;
  while (end >= 0 && tail.getUint32(end, true) !== END) end -= 1;
  if (end < 0) throw new ZipError("damaged");
  const [length, from] = [tail.getUint32(end + 12, true), tail.getUint32(end + 16, true)];
  const full = tail.getUint16(end + 10, true) === 0xffff;
  if (length !== MOVED && from !== MOVED && !full) return { from, length };
  const place = end - 20;
  if (place < 0 || tail.getUint32(place, true) !== END_64_PLACE) return { from, length };
  const at = long(tail, place + 8);
  const wide = await view(file, at, at + 56);
  if (wide.getUint32(0, true) !== END_64) throw new ZipError("damaged");
  return { from: long(wide, 48), length: long(wide, 40) };
}

/** What is in the zip, of what `wanted` says yes to. */
export async function zipEntries(
  file: Blob,
  wanted: (name: string) => boolean,
): Promise<ZipEntry[]> {
  const { from, length } = await listPlace(file);
  if (length > LIST_MOST) throw new ZipError("damaged");
  const list = await view(file, from, from + length);
  const words = new TextDecoder();
  const found: ZipEntry[] = [];
  let at = 0;
  while (at + 46 <= list.byteLength && list.getUint32(at, true) === LISTED) {
    const named = list.getUint16(at + 28, true);
    const extra = list.getUint16(at + 30, true);
    const next = at + 46 + named + extra + list.getUint16(at + 32, true);
    if (next > list.byteLength) throw new ZipError("damaged");
    const name = words.decode(new Uint8Array(list.buffer, at + 46, named));
    // Bit 0 (4.4.4) is a password, which Google never sets.
    if (wanted(name) && (list.getUint16(at + 8, true) & 1) === 0) {
      let packed = list.getUint32(at + 20, true);
      let size = list.getUint32(at + 24, true);
      let start = list.getUint32(at + 42, true);
      // What doesn't fit in 4 bytes is in the extra field 1 (4.5.3), in this order, and only that.
      const stop = at + 46 + named + extra;
      for (let e = at + 46 + named; e + 4 <= stop; e += 4 + list.getUint16(e + 2, true)) {
        if (list.getUint16(e, true) !== 1) continue;
        let n = e + 4;
        const wide = (value: number): number => {
          if (value !== MOVED || n + 8 > stop) return value;
          n += 8;
          return long(list, n - 8);
        };
        size = wide(size);
        packed = wide(packed);
        start = wide(start);
        break;
      }
      found.push({ name, packed, size, method: list.getUint16(at + 10, true), at: start });
    }
    at = next;
  }
  return found;
}

/** Longer than the name and the extra field of any file Google puts in. */
const HEADER_GUESS = 30 + 1024;

/** The bytes of one file as the zip holds them, or null when it is longer than `most` bytes or isn't there. */
async function packedPart(
  file: Blob,
  entry: ZipEntry,
  most: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (entry.size > most || entry.packed > most + 1024) return null;
  const until = Math.min(file.size, entry.at + HEADER_GUESS + entry.packed);
  let part = await view(file, entry.at, until);
  if (part.byteLength < 30 || part.getUint32(0, true) !== LOCAL) return null;
  const begin = 30 + part.getUint16(26, true) + part.getUint16(28, true);
  if (begin + entry.packed > part.byteLength) {
    if (entry.at + begin + entry.packed > file.size) return null;
    part = await view(file, entry.at, entry.at + begin + entry.packed);
  }
  return new Uint8Array(part.buffer as ArrayBuffer, begin, entry.packed);
}

/** The words of one file in the zip, or null when it is longer than `most` bytes or can't be read. */
export async function zipText(file: Blob, entry: ZipEntry, most: number): Promise<string | null> {
  const packed = await packedPart(file, entry, most);
  if (packed === null) return null;
  if (entry.method === 0) return new TextDecoder().decode(packed);
  if (entry.method !== 8) return null;
  const words = new TextDecoder();
  let text = "";
  const isWhole = await unpack(packed, most, (part) => {
    text += words.decode(part, { stream: true });
  });
  return isWhole ? text + words.decode() : null;
}

/** The same for a file that isn't words. */
export async function zipBytes(
  file: Blob,
  entry: ZipEntry,
  most: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const packed = await packedPart(file, entry, most);
  if (packed === null || entry.method === 0) return packed;
  if (entry.method !== 8) return null;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  if (!(await unpack(packed, most, (part) => void parts.push(part)))) return null;
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/** Deflated bytes, handed on piece by piece. False when they are damaged, or as soon as there are more than `most`,
 *  whatever the zip said. */
async function unpack(
  packed: BufferSource,
  most: number,
  take: (part: Uint8Array<ArrayBuffer>) => void,
): Promise<boolean> {
  // Not a Blob's stream, which goes through the browser's own process: that takes longer than the unpacking.
  const source = new ReadableStream<BufferSource>({
    start(to) {
      to.enqueue(packed);
      to.close();
    },
  });
  const reader = source.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      size += value.byteLength;
      if (size > most) {
        await reader.cancel();
        return false;
      }
      take(value);
    }
  } catch {
    return false;
  }
}
