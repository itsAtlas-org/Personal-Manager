// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "Already downloaded" list (#449) only ever contains models NO endpoint is serving — local_ai.rs
// filters with `!already_served`. That makes "you can't pick these yet" a GATING hint rather than
// prose, so the settings doctrine keeps it unfolded and visible. These pin that it is actually
// rendered, that it says the right half depending on whether an endpoint exists, and that it stays
// out of the way when there is nothing on disk to explain.
//
// The last suite covers what that framing MISSED: the list being empty is not the same as having
// nothing downloaded, and a folder PM cannot read is not a folder that is absent.

import { cleanup, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LocalOnDiskModel, LocalRecommendations } from "../../lib/types";
import { DownloadedModels, LocalAiDownloaded } from "./LocalAiDownloaded";
import { sectionLabel } from "./sections";

// `useTheme` is stubbed so the section's <Button>s don't need the full ThemeProvider, matching
// ConnectorItemRow.test.tsx.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

const MODEL: LocalOnDiskModel = {
  name: "gemma-3-4b-it-Q4_K_M",
  source: "lm_studio",
  path: "/models/gemma-3-4b-it-Q4_K_M.gguf",
  size_gb: 2.5,
  sidecar_gb: 0,
  quant: "Q4_K_M",
  shards: 1,
  matched_repo: "google/gemma-3-4b-it",
  fit: {
    verdict: "comfortable",
    quant: "Q4_K_M",
    context: 8192,
    kv: "f16",
    est_memory_gb: 3.4,
    est_tokens_per_sec: 40,
    speed_basis: "system",
    notes: [],
  },
};

function recs(over: Partial<LocalRecommendations> = {}): LocalRecommendations {
  return {
    hardware: {
      platform: "windows",
      total_ram_gb: 32,
      available_ram_gb: 20,
      cpu_brand: null,
      cpu_cores: null,
      cpu_threads: null,
      disk_free_gb: null,
      gpu_name: null,
      gpu_vendor: null,
      vram_gb: null,
      vram_source: null,
      gpu_bandwidth_gbps: null,
      unified_memory: false,
      is_wsl: false,
      notes: [],
    },
    reserve_gb: 2,
    gpu_reserve_gb: 1,
    chat_speed: { floor_tps: 30, reply_tokens: 300, reply_secs: 10 },
    catalog_version: 1,
    catalog_generated_at: "2026-07-26",
    endpoint_configured: true,
    cadence: "monthly",
    rescan_due: false,
    curated: [],
    installed: [],
    on_disk: [MODEL],
    disk_sources_present: ["lm_studio"],
    disk_blocked: [],
    endpoint_inventory: null,
    co_residency: null,
    disk_found: 1,
    disk_truncated: false,
    scan_dir: null,
    terms_accepted: [],
    live_available_ram_gb: 20,
    speed_measurements: [],
    ...over,
  };
}

const noop = () => {};

describe("DownloadedModels — the unserved gating hint", () => {
  it("says a downloaded model isn't assignable until its server serves it", () => {
    const { container } = render(
      <DownloadedModels recs={recs()} configured onPickFolder={noop} onClearFolder={noop} />,
    );
    expect(container.textContent).toContain("None of these can be assigned yet");
    expect(container.textContent).toContain("Local model for each job");
    // The model itself still renders — the hint explains the list, it doesn't replace it.
    expect(container.textContent).toContain("gemma-3-4b-it-Q4_K_M");
  });

  it("points at connecting an endpoint first when there isn't one", () => {
    const { container } = render(
      <DownloadedModels
        recs={recs()}
        configured={false}
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );
    expect(container.textContent).toContain(
      `Connect your server under ${sectionLabel("sec-localai-endpoint")}`,
    );
    expect(container.textContent).not.toContain("None of these can be assigned yet");
  });

  it("stays silent when nothing was found on disk", () => {
    const { container } = render(
      <DownloadedModels
        recs={recs({ on_disk: [] })}
        configured
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );
    expect(container.textContent).not.toContain("can be assigned");
    expect(container.textContent).not.toContain("Connect your server under");
  });
});

describe("a runner that is installed but empty", () => {
  // #790's sibling. `on_disk` has already had everything the endpoint serves removed from it, so an
  // empty list cannot tell "no runner on this machine" from "a runner with nothing in it" — and the
  // second is exactly what a user sees the moment they remove their last model, or the first time
  // they install Ollama. It used to be told, wrongly, that everything it had was already served.
  const render3 = (over: Partial<LocalRecommendations>) =>
    render(
      <DownloadedModels
        recs={recs({ on_disk: [], ...over })}
        configured
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );

  it("says the folder is empty rather than claiming everything is already served", () => {
    const { container } = render3({ disk_sources_present: ["lm_studio"], disk_found: 0 });
    expect(container.textContent).toContain("but nothing downloaded into it yet");
    expect(container.textContent).not.toContain("already being served");
  });

  it("still says 'already being served' when the crawl did find something", () => {
    const { container } = render3({ disk_sources_present: ["lm_studio"], disk_found: 3 });
    expect(container.textContent).toContain("already being served");
    expect(container.textContent).not.toContain("but nothing downloaded into it yet");
  });

  it("still says no folder at all when no runner is present", () => {
    const { container } = render3({ disk_sources_present: [], disk_found: 0 });
    expect(container.textContent).toContain("No model folder found");
  });
});

describe("a model in Ollama's cloud", () => {
  const row = (id: string) => ({ id }) as LocalRecommendations["installed"][number];
  const draw = (ids: string[]) =>
    render(
      <DownloadedModels
        recs={recs({
          on_disk: [],
          disk_sources_present: ["ollama"],
          disk_found: 0,
          installed: ids.map(row),
          endpoint_inventory: ids.length,
        })}
        configured
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );

  it("is not counted among what the server has downloaded", () => {
    const { container } = draw(["qwen2.5:7b", "gpt-oss:120b-cloud"]);
    expect(container.textContent).toContain("Your server has 1 model downloaded");
  });

  it("alone, leaves the section saying nothing is downloaded", () => {
    const { container } = draw(["gpt-oss:120b-cloud"]);
    expect(container.textContent).toContain("but nothing downloaded into it yet");
  });

  it("is not in the heading's count", () => {
    const section = (ids: string[]) =>
      render(
        <LocalAiDownloaded
          recs={recs({ on_disk: [], installed: ids.map(row), endpoint_inventory: ids.length })}
          loading={false}
          configured
          onPickFolder={noop}
          onClearFolder={noop}
        />,
      ).container;
    expect(section(["qwen2.5:7b", "gpt-oss:120b-cloud"]).textContent).toContain("1 downloaded");
    cleanup();
    expect(section(["gpt-oss:120b-cloud"]).textContent).not.toMatch(/\d downloaded/);
  });
});

describe("a store PM is not allowed to read", () => {
  // The defect Bobby hit. A packaged Linux Ollama runs as its own user with home /usr/share/ollama
  // at mode 0700, so the crawl gets EACCES — and `Path::is_dir()`, which every root probe used to
  // be, reports that identically to "not there". The panel then told a machine that was serving two
  // models out of that very store that it had no model folder for Ollama at all.
  const render4 = (over: Partial<LocalRecommendations>) =>
    render(
      <DownloadedModels
        recs={recs({ on_disk: [], disk_sources_present: [], disk_found: 0, ...over })}
        configured
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );

  it("names the store and its path instead of reporting an absence", () => {
    const { container } = render4({
      disk_blocked: [{ source: "ollama", path: "/usr/share/ollama/.ollama/models" }],
    });
    expect(container.textContent).toContain("/usr/share/ollama/.ollama/models");
    expect(container.textContent).not.toContain("No model folder found");
  });

  it("never tells anyone to loosen a service account's permissions", () => {
    // Suggesting a chmod on a system service's home to make a settings panel count files would be a
    // bad trade, and connecting the server gets the same answer for free.
    const { container } = render4({
      disk_blocked: [{ source: "ollama", path: "/usr/share/ollama/.ollama/models" }],
    });
    expect(container.textContent).not.toMatch(/chmod|chown|sudo|permissions to/i);
  });

  it("says what the endpoint holds rather than counting what nothing serves", () => {
    // With an Ollama endpoint, `/v1/models` lists what has been PULLED, so everything downloaded is
    // also served and the unserved list is structurally empty forever. Reading that as "you have
    // nothing downloaded" is the same lie by a different route.
    const { container } = render4({ endpoint_inventory: 2 });
    expect(container.textContent).toContain("Your server has 2 models");
    expect(container.textContent).not.toContain("No model folder found");
  });

  it("tells a first-time installer their server is simply empty", () => {
    const { container } = render4({ endpoint_inventory: 0 });
    expect(container.textContent).toContain("nothing has been downloaded into it yet");
    expect(container.textContent).not.toContain("No model folder found");
  });
});

describe("each model says how to get it served", () => {
  // The hint above the list promises "each one says how to get it served"; this is that promise.
  it("gives a single file the llama-server line that serves it as PM sized it", () => {
    const { container } = render(
      <DownloadedModels
        recs={recs({ on_disk: [{ ...MODEL, source: "hugging_face" }] })}
        configured
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );
    expect(container.textContent).toContain(
      "To use it here: It's a file on this computer. llama-server can serve it as it is:",
    );
    expect(container.querySelector("code")?.textContent).toBe(
      'llama-server -m "/models/gemma-3-4b-it-Q4_K_M.gguf" --ctx-size 8192 -np 1 --reasoning-budget 0',
    );
  });

  it("words each file for the server PM is really connected to, not just for being connected", () => {
    // The list holds every runner's unserved files whatever is connected — only PM's pick is limited
    // to the connected runner's. So "the Ollama PM is connected to isn't serving it" is said only
    // while that is this computer's Ollama, and "PM sees it" of an LM Studio file only while LM
    // Studio is the server; a file another runner holds says what PM is connected to instead.
    const OLLAMA_FILE: LocalOnDiskModel = {
      ...MODEL,
      name: "llama3.2:3b",
      source: "ollama",
      path: "/home/u/.ollama/models/manifests/registry.ollama.ai/library/llama3.2/3b",
    };
    const say = (model: LocalOnDiskModel, baseUrl: string, answered = true) => {
      const { container } = render(
        <DownloadedModels
          recs={recs({
            on_disk: [model],
            disk_sources_present: [model.source],
            // The connected server answered, serving one other model.
            endpoint_inventory: answered ? 1 : null,
          })}
          configured
          baseUrl={baseUrl}
          onPickFolder={noop}
          onClearFolder={noop}
        />,
      );
      const text = container.textContent ?? "";
      cleanup();
      return text;
    };

    // Connected to LM Studio, with an Ollama download LM Studio doesn't serve.
    const onLms = say(OLLAMA_FILE, "http://127.0.0.1:1234");
    expect(onLms).toContain(
      "To use it here: It's in Ollama's folder on this computer, but PM is connected to LM Studio — once this computer's Ollama is connected instead, it shows up by itself.",
    );
    expect(onLms).not.toContain("the Ollama PM is connected to");
    // Connected to this computer's Ollama: it is that server that isn't serving it.
    expect(say(OLLAMA_FILE, "http://127.0.0.1:11434")).toContain(
      "To use it here: It's in an Ollama folder on this computer, but the Ollama PM is connected to isn't serving it — it probably keeps its models somewhere else.",
    );

    // Connected to Ollama, with an LM Studio download: PM won't see it there, so it says what to do.
    const onOllama = say(MODEL, "http://127.0.0.1:11434");
    expect(onOllama).toContain(
      "To use it here: It's in LM Studio, but PM is connected to Ollama. To use it, load it in LM Studio, switch LM Studio's server on and connect PM to that instead.",
    );
    expect(onOllama).not.toContain("Load it there — PM sees it");
    // Connected to LM Studio itself: load it, and PM sees it.
    expect(say(MODEL, "http://127.0.0.1:1234")).toContain(
      "To use it here: It's in LM Studio. Load it there — PM sees it within about half a minute.",
    );

    // The file's own server is connected but didn't answer: every file of its runner is listed then,
    // so PM says what it knows — it isn't answering — rather than that it isn't serving this one.
    const down = say(OLLAMA_FILE, "http://127.0.0.1:11434", false);
    expect(down).toContain(
      "To use it here: It's in Ollama's folder on this computer, and the Ollama PM is connected to isn't answering — once it's running, this shows up by itself.",
    );
    expect(down).not.toContain("isn't serving it");
    expect(say(MODEL, "http://127.0.0.1:1234", false)).toContain(
      "switch LM Studio's server on — PM sees it within about half a minute.",
    );
  });

  it("says where a model runs from what its speed was worked out from", () => {
    // On every basis, and the same once a measurement corrected the speed: it changes how fast, never
    // where.
    const places = ["On your graphics card", "In shared memory", "In system memory"];
    for (const [speed_basis, where] of [
      ["gpu_published", places[0]],
      ["gpu_typical", places[0]],
      ["shared", places[1]],
      ["system", places[2]],
    ] as const)
      for (const corrected of [{}, { speed_correction: { factor: 1.2, own: true } }]) {
        const model = { ...MODEL, fit: { ...MODEL.fit, speed_basis, ...corrected } };
        const { container, unmount } = render(
          <DownloadedModels
            recs={recs({ on_disk: [model] })}
            configured
            onPickFolder={noop}
            onClearFolder={noop}
          />,
        );
        for (const place of places)
          expect(container.textContent?.includes(place), `${speed_basis} ${place}`).toBe(
            place === where,
          );
        unmount();
      }
  });

  it("shows four, and folds the rest rather than scrolling them", () => {
    const many = Array.from({ length: 6 }, (_, k) => ({
      ...MODEL,
      name: `model-${k}`,
      path: `/m/${k}.gguf`,
    }));
    const { container, getByRole } = render(
      <DownloadedModels
        recs={recs({ on_disk: many })}
        configured
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );
    const fold = getByRole("button", { name: "Show the other 2" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".overflow-y-auto")).toBeNull();
    expect(container.textContent).toContain("model-5");
  });

  it("points an empty server at the start card's pick", () => {
    const { container } = render(
      <DownloadedModels
        recs={recs({ on_disk: [], disk_sources_present: [], disk_found: 0, endpoint_inventory: 0 })}
        configured
        onPickFolder={noop}
        onClearFolder={noop}
      />,
    );
    expect(container.textContent).toContain(
      `Your server is running, but nothing has been downloaded into it yet. ${sectionLabel("sec-localai-start")} suggests a model for this computer.`,
    );
  });
});
