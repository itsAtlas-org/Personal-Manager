// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The three steps to a model on this computer: what PM does by itself (find Ollama, use a model that is
// there or on its way), what it leaves to a press, and that looking writes nothing when setup is run again.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const w = vi.hoisted(() => ({
  url: null as string | null,
  model: "",
  served: [] as string[],
  /** The server doesn't answer. */
  down: false,
  found: [] as { url: string; label: string; models: string[] }[],
  recs: null as unknown,
  pull: null as null | { resolve: () => void; tag: string },
  writes: [] as string[],
  opened: [] as string[],
}));
vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLocalLlmConfig: async () => ({
    base_url: w.url,
    chat_model: w.model,
    background_model: w.model,
  }),
  listLocalLlmModels: async () => {
    if (w.down) throw new Error("no answer");
    return w.served.map((id) => ({
      id,
      embedding: id.startsWith("embed"),
      cloud: id.endsWith("cloud"),
    }));
  },
  localModelRecommendations: async () => {
    if (!w.recs) throw new Error("no scan");
    return w.recs;
  },
  probeLocalLlmPorts: async () => w.found,
  setLocalLlmEndpoint: async (url: string) => {
    w.writes.push(`server ${url}`);
    w.url = url;
    return url;
  },
  setLocalLlmRoleModel: async (role: string, model: string) => {
    w.writes.push(`${role} ${model}`);
    w.model = model;
  },
  pullLocalModel: (tag: string) =>
    new Promise<void>((resolve) => {
      w.writes.push(`pull ${tag}`);
      w.pull = { resolve, tag };
    }),
  cancelLocalPull: async () => {
    w.pull?.resolve();
    return true;
  },
  activeLocalPull: async () => null,
  activeLocalTest: async () => null,
  testLocalLlm: async () => ({
    model: w.model,
    ok: true,
    reply: "Hello from here.",
    elapsed_ms: 900,
    loaded_for_test: true,
    was_holding: [],
    message: null,
  }),
}));
vi.mock("../../lib/linkFailure", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openLink: (href: string) => w.opened.push(href),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));
const desktop = vi.hoisted(() => ({ is: "windows" }));
vi.mock("../../lib/setupGuide", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get PLATFORM() {
    return desktop.is;
  },
}));

import { LocalGuide } from "./LocalGuide";

const OLLAMA = { url: "http://127.0.0.1:11434", label: "Ollama", models: [] };
const STUDIO = { url: "http://127.0.0.1:1234", label: "LM Studio", models: [] };
const fit = { verdict: "comfortable", quant: "Q4_K_M", context: 32768, kv: "f16" };
const rec = (repo: string, name: string, open = true) => ({
  repo,
  display_name: name,
  ollama_pull: `hf.co/${repo}:Q4_K_M`,
  gpu_pull: null,
  fit,
  licence: { id: "l", name: "Its terms", url: "https://example.com", open, summary: "Be kind." },
});
const scan = (over = {}) => ({
  curated: [rec("lab/nine", "Nine 9B"), rec("lab/four", "Four 4B")],
  terms_accepted: [],
  disk_sources_present: [],
  disk_blocked: [],
  pick: {
    kind: "catalogue",
    repo: "lab/nine",
    display_name: "Nine 9B",
    tag: "hf.co/lab/nine:Q4_K_M",
    fit,
    download_gb: 5.27,
  },
  ...over,
});

beforeEach(() => {
  Object.assign(w, { url: null, model: "", served: [], down: false, found: [], pull: null });
  w.recs = scan();
  w.writes = [];
  w.opened = [];
  desktop.is = "windows";
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

const settle = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const onReady = vi.fn();
const open = async (again = false) => {
  onReady.mockClear();
  render(<LocalGuide again={again} onReady={onReady} />);
  await settle();
};
const ready = () => onReady.mock.lastCall?.[0];
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const steps = () => screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);

describe("a computer with nothing on it", () => {
  it("says what to get and how, and that PM notices by itself", async () => {
    await open();
    expect(steps()).toEqual(["Get Ollama", "Get a model", "Try it"]);
    expect(screen.getByText(/press Install\. PM notices by itself/)).toBeTruthy();
    await press("Download Ollama");
    expect(w.opened).toEqual(["https://ollama.com/download"]);
    expect(w.writes).toEqual([]);
    expect(ready()).toBe(false);
  });

  it("gives the line for a terminal on Linux", async () => {
    desktop.is = "linux";
    await open();
    expect(screen.getByText("curl -fsSL https://ollama.com/install.sh | sh")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download Ollama" })).toBeNull();
  });

  it("goes on by itself once Ollama runs, offers PM's pick, and can go on while it downloads", async () => {
    await open();
    w.found = [STUDIO, OLLAMA];
    await settle(5_000);
    expect(w.writes).toEqual(["server http://127.0.0.1:11434"]);
    expect(steps()).toEqual(["Ollama is running", "Get a model", "Try it"]);
    expect(screen.getByText("Nine 9B")).toBeTruthy();
    expect(ready()).toBe(false);

    await press("Download, 5.3 GB");
    expect(steps()[1]).toBe("Downloading Nine 9B");
    expect(ready()).toBe(true);
    const tag = "hf.co/lab/nine:Q4_K_M";
    expect(w.writes.slice(1)).toEqual([`pull ${tag}`, `chat ${tag}`, `background ${tag}`]);

    w.served = [tag];
    w.pull?.resolve();
    await settle();
    expect(steps()[1]).toBe("Nine 9B is here");
    await press("Ask it a question");
    expect(screen.getByText("Hello from here.")).toBeTruthy();
    expect(steps()[2]).toBe("It answers");
    expect(ready()).toBe(true);
  });

  it("a cancelled download leaves no job on a model that isn't there", async () => {
    w.found = [OLLAMA];
    await open();
    await settle();
    await press("Download, 5.3 GB");
    await press("Cancel");
    expect(w.model).toBe("");
    expect(ready()).toBe(false);
    expect(screen.getByRole("button", { name: "Download, 5.3 GB" })).toBeTruthy();
  });

  it("lets another model be chosen, and shows its terms first", async () => {
    w.found = [OLLAMA];
    w.recs = scan({ curated: [rec("lab/nine", "Nine 9B"), rec("lab/four", "Four 4B", false)] });
    await open();
    await settle();
    await press("Choose another");
    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), {
      target: { value: "hf.co/lab/four:Q4_K_M" },
    });
    await settle();
    expect(w.writes.some((x) => x.startsWith("pull"))).toBe(false);
    await press("Download");
    expect(screen.getByText("Be kind.")).toBeTruthy();
    expect(w.writes.some((x) => x.startsWith("pull"))).toBe(false);
  });
});

describe("a computer that has some of it", () => {
  it("uses a model that is already there, and never one in Ollama's cloud by itself", async () => {
    w.found = [OLLAMA];
    w.served = ["big:cloud", "embed-small", "own:7b"];
    await open();
    await settle();
    expect(w.writes).toEqual(["server http://127.0.0.1:11434", "chat own:7b", "background own:7b"]);
    expect(steps()[1]).toBe("own:7b is here");
    expect(ready()).toBe(true);
  });

  it("asks for Ollama to be opened where it is installed and not running", async () => {
    w.recs = scan({ disk_sources_present: ["ollama"] });
    await open();
    expect(screen.getByText(/It is on this computer already\. Open it/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download Ollama" })).toBeNull();
  });

  it("says when its server stops answering, and goes on when it is back", async () => {
    Object.assign(w, { url: OLLAMA.url, model: "own:7b", served: ["own:7b"], down: true });
    await open();
    expect(screen.getByText(/Ollama isn't answering/)).toBeTruthy();
    expect(ready()).toBe(false);
    w.down = false;
    await settle(5_000);
    expect(steps()[1]).toBe("own:7b is here");
    expect(ready()).toBe(true);
    expect(w.writes).toEqual([]);
  });

  it("sends somebody with another program to its address, and back", async () => {
    await open();
    await press("I already use LM Studio or another program");
    expect(screen.getByLabelText("Server address")).toBeTruthy();
    await press("Back to the three steps");
    expect(steps()).toHaveLength(3);
  });
});

describe("run again", () => {
  it("writes nothing by looking, and connects by a press", async () => {
    w.found = [OLLAMA];
    w.served = ["own:7b"];
    await open(true);
    await settle(10_000);
    expect(w.writes).toEqual([]);
    await press("Use Ollama");
    expect(w.writes).toEqual(["server http://127.0.0.1:11434", "chat own:7b", "background own:7b"]);
  });

  it("offers a model that is there without taking it", async () => {
    Object.assign(w, { url: OLLAMA.url, served: ["own:7b"] });
    await open(true);
    expect(w.writes).toEqual([]);
    await press("Use own:7b");
    expect(w.writes).toEqual(["chat own:7b", "background own:7b"]);
    expect(ready()).toBe(true);
  });
});
