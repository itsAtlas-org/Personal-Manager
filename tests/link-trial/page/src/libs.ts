// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The three libraries that can keep one document the same on two computers, behind one small face. Each
// is used through its own ProseMirror binding, because that is how PM's editor would use it.

import type { Node, Schema } from "prosemirror-model";
import type { Plugin } from "prosemirror-state";

export type LibId = "yjs" | "loro" | "automerge";

/** One document, held by one library. */
export interface SharedDoc {
  schema: Schema;
  plugins: Plugin[];
  /** What the editor begins with, where the binding doesn't fill it in itself. */
  first?(): Node;
  /** What changed here, ready to send. It is called after each edit in the editor. */
  onChange(tell: (change: Uint8Array) => void): void;
  /** Takes in what the other side sent: a change, what was missed, or a whole document. */
  apply(change: Uint8Array): void;
  /** Which edits this side has, in the library's own short form. */
  version(): Uint8Array;
  /** What somebody with that version is missing. Null if nothing. */
  since(version: Uint8Array): Uint8Array | null;
  /** The whole document with its history, as it would be stored. */
  whole(): Uint8Array;
  destroy(): void;
}

export interface Lib {
  id: LibId;
  name: string;
  /** `start`: a document made elsewhere. Both sides must begin with the same one. */
  create(start?: Uint8Array): SharedDoc;
}

async function yjs(): Promise<Lib> {
  const [Y, { ySyncPlugin, yUndoPlugin }, { schema }] = await Promise.all([
    import("yjs"),
    import("y-prosemirror"),
    import("./schema"),
  ]);
  return {
    id: "yjs",
    name: "Yjs",
    create(start) {
      const doc = new Y.Doc();
      if (start) Y.applyUpdate(doc, start, "remote");
      const fragment = doc.getXmlFragment("doc");
      return {
        schema,
        plugins: [ySyncPlugin(fragment), yUndoPlugin()],
        onChange(tell) {
          doc.on("update", (update: Uint8Array, origin: unknown) => {
            if (origin !== "remote") tell(update);
          });
        },
        apply: (change) => Y.applyUpdate(doc, change, "remote"),
        version: () => Y.encodeStateVector(doc),
        since(version) {
          const missing = Y.encodeStateAsUpdate(doc, version);
          // No edits and no deletions: two zeros.
          return missing.length > 2 ? missing : null;
        },
        whole: () => Y.encodeStateAsUpdate(doc),
        destroy: () => doc.destroy(),
      };
    },
  };
}

async function loro(): Promise<Lib> {
  // In a page this is Loro's build that is started by hand (vite.config.ts); under Node it starts itself.
  const core = await import("loro-crdt");
  if (import.meta.env.MODE !== "test") {
    const { default: url } = await import("loro-crdt/web/loro_wasm_bg.wasm?url");
    const { default: init } = (await import("loro-crdt/web")) as unknown as {
      default: (with_: { module_or_path: Uint8Array }) => Promise<unknown>;
    };
    await init({ module_or_path: await fetched(url) });
  }
  const { LoroDoc, VersionVector } = core;
  const [{ LoroSyncPlugin, LoroUndoPlugin }, { schema }] = await Promise.all([
    import("loro-prosemirror"),
    import("./schema"),
  ]);
  return {
    id: "loro",
    name: "Loro",
    create(start) {
      const doc = new LoroDoc();
      if (start) doc.import(start);
      // The binding has a type of its own for a document of the shape it makes.
      const shaped = doc as unknown as Parameters<typeof LoroSyncPlugin>[0]["doc"];
      return {
        schema,
        plugins: [LoroSyncPlugin({ doc: shaped }), LoroUndoPlugin({ doc: shaped })],
        onChange(tell) {
          doc.subscribeLocalUpdates(tell);
        },
        apply: (change) => void doc.import(change),
        version: () => doc.oplogVersion().encode(),
        since(version) {
          const from = VersionVector.decode(version);
          const order = doc.oplogVersion().compare(from);
          return order === 0 || order === -1 ? null : doc.export({ mode: "update", from });
        },
        whole: () => doc.export({ mode: "snapshot" }),
        destroy: () => doc.free(),
      };
    },
  };
}

async function automerge(): Promise<Lib> {
  const [A, { init, basicSchemaAdapter }] = await Promise.all([
    import("@automerge/automerge/slim"),
    import("@automerge/prosemirror"),
  ]);
  if (!A.isWasmInitialized()) {
    const { default: url } = await import("@automerge/automerge/automerge.wasm?url");
    await A.initializeWasm(await wasm(url));
  }
  type Text = { text: string };
  type Payload = {
    handle: Handle;
    doc: import("@automerge/automerge/slim").Doc<Text> | undefined;
    patches: import("@automerge/automerge/slim").Patch[];
    patchInfo: import("@automerge/automerge/slim").PatchInfo<Text>;
  };
  class Handle {
    private readonly listeners = new Set<(p: Payload) => void>();
    tell: (change: Uint8Array) => void = () => {};
    /** Where this side has been, the newest last. */
    private readonly been: string[][] = [];
    constructor(private now: import("@automerge/automerge/slim").Doc<Text>) {}
    doc = () => this.now;
    on = (_: "change", listener: (p: Payload) => void) => void this.listeners.add(listener);
    off = (_: "change", listener: (p: Payload) => void) => void this.listeners.delete(listener);
    private readonly options = {
      patchCallback: (patches: Payload["patches"], patchInfo: Payload["patchInfo"]): void => {
        for (const listener of this.listeners)
          listener({ handle: this, doc: patchInfo.after, patches, patchInfo });
      },
    };
    change = (edit: (doc: Text) => void) => {
      const before = A.getHeads(this.now);
      this.been.push(before);
      this.now = A.change(this.now, this.options, edit);
      const bytes = A.saveSince(this.now, before);
      if (bytes.length) this.tell(bytes);
    };
    take(change: Uint8Array) {
      this.been.push(A.getHeads(this.now));
      this.now = A.loadIncremental(this.now, change, this.options);
    }
    /** Now, and further and further back, as git does it: among these is a place that the other side knows,
     *  not much older than the last one both had. */
    places(): string[][] {
      const out = [A.getHeads(this.now)];
      for (let back = 1; back <= this.been.length; back *= 2)
        out.push(this.been[this.been.length - back]);
      return out;
    }
    free = () => A.free(this.now);
  }
  const text = new TextEncoder();
  const plain = new TextDecoder();
  return {
    id: "automerge",
    name: "Automerge",
    create(start) {
      const handle = new Handle(start ? A.load<Text>(start) : A.from<Text>({ text: "" }));
      const { schema, pmDoc, plugin } = init(handle as never, ["text"], {
        schemaAdapter: basicSchemaAdapter,
      });
      return {
        schema,
        plugins: [plugin],
        first: () => pmDoc,
        onChange: (tell) => void (handle.tell = tell),
        apply: (change) => handle.take(change),
        version: () => text.encode(JSON.stringify(handle.places())),
        since(version) {
          const missing = A.saveSince(handle.doc(), known(plain.decode(version)));
          return missing.length ? missing : null;
        },
        whole: () => A.save(handle.doc()),
        destroy: () => handle.free(),
      };
      /** The newest of the other side's places that this side knows. Without one, everything is sent. */
      function known(json: string): string[] {
        const places = JSON.parse(json) as string[][];
        return places.find((heads) => A.hasHeads(handle.doc(), heads)) ?? [];
      }
    },
  };
}

/** The WebAssembly file, from the page's own folder, or from disk in a test. */
async function wasm(url: string): Promise<Uint8Array> {
  if (import.meta.env.MODE === "test") {
    const { readFile } = await import("node:fs/promises");
    return readFile("node_modules/@automerge/automerge/dist/automerge.wasm");
  }
  return fetched(url);
}

const fetched = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());

/** Loaded one at a time and only when asked for, so that a build shows what each one weighs. */
export const LIBS: Record<LibId, () => Promise<Lib>> = { yjs, loro, automerge };
export const LIB_IDS: LibId[] = ["yjs", "loro", "automerge"];
