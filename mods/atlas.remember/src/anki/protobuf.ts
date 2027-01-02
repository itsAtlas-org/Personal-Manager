// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The little of protobuf that Anki's files need: the fields of a message with their numbers, as they come. What they
// mean is the caller's to know (https://protobuf.dev/programming-guides/encoding).

export type Part =
  { n: number; number: number; bytes: null } | { n: number; number: 0; bytes: Uint8Array };

/** The fields in their order. It stops at the first one that doesn't fit, as a damaged file has. */
export function* partsOf(message: Uint8Array): Generator<Part> {
  let at = 0;
  const varint = (): number => {
    let value = 0;
    for (let n = 0; n < 10 && at < message.length; n += 1) {
      const byte = message[at];
      at += 1;
      value += (byte & 0x7f) * 2 ** (7 * n);
      if ((byte & 0x80) === 0) return value;
    }
    return NaN;
  };
  while (at < message.length) {
    const key = varint();
    const n = Math.floor(key / 8);
    const kind = key % 8;
    if (kind === 0) yield { n, number: varint(), bytes: null };
    else if (kind === 1) at += 8;
    else if (kind === 5) at += 4;
    else if (kind === 2) {
      const length = varint();
      if (!(at + length <= message.length)) return;
      yield { n, number: 0, bytes: message.subarray(at, at + length) };
      at += length;
    } else return;
  }
}

export const numberIn = (message: Uint8Array, n: number): number | null => {
  for (const part of partsOf(message)) if (part.n === n && part.bytes === null) return part.number;
  return null;
};

export const textIn = (message: Uint8Array, n: number): string => {
  for (const part of partsOf(message)) {
    if (part.n === n && part.bytes !== null) return new TextDecoder().decode(part.bytes);
  }
  return "";
};
