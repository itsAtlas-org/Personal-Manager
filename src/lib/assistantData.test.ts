// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where what the assistant reads goes, said from the list it uses. The page must never call a list local
// that has a cloud row in it, nor a model "on this computer" that runs somewhere else.

import { describe, expect, it } from "vitest";

import { assistantDataLine, backgroundStillSends } from "./roleRoute";
import { claudeRow, geminiRow, localRow, orRow, routeView } from "./routeFixture";

const line = (...rows: Parameters<typeof routeView>[0]) => assistantDataLine(routeView(rows));

describe("assistantDataLine", () => {
  it("names each company once, in the list's order", () => {
    expect(line(orRow("a/one"))).toBe("What the assistant reads goes to OpenRouter.");
    expect(line(claudeRow(), orRow("a/one"), orRow("b/two"), geminiRow())).toBe(
      "What the assistant reads goes to Anthropic, or to OpenRouter or Google when that can't answer.",
    );
  });

  it("says a list with only this computer stops there, and never uses the cloud", () => {
    const said = line(localRow());
    expect(said).toMatch(
      /stays on this computer\. If that model can't answer, the assistant stops/,
    );
    expect(said).toMatch(/never moves to a cloud model/);
  });

  it("never calls a server elsewhere, or Ollama's cloud, this computer", () => {
    expect(line(localRow({ local_elsewhere: true }))).toMatch(/goes to your Local AI server\./);
    const cloud = line(localRow({ model: "big-model:120b-cloud" }));
    expect(cloud).toMatch(/goes to Ollama's cloud\./);
    expect(cloud).not.toMatch(/this computer|never moves to a cloud/);
  });

  it("names the company behind a local model that comes first, and the one ahead of it", () => {
    expect(line(localRow(), claudeRow())).toBe(
      "What the assistant reads stays on this computer, or goes to Anthropic when that can't answer.",
    );
    expect(line(claudeRow(), localRow())).toMatch(
      /^What the assistant reads goes to Anthropic\. PM also asks the model on this computer/,
    );
  });
});

describe("backgroundStillSends", () => {
  it("warns only when the assistant is kept local and Background is not", () => {
    const local = routeView([localRow()]);
    const cloud = routeView([localRow(), orRow("a/one")]);
    expect(backgroundStillSends(local, cloud)).toMatch(/documents and chats to OpenRouter/);
    expect(backgroundStillSends(cloud, cloud)).toBeNull();
    expect(backgroundStillSends(local, local)).toBeNull();
    expect(backgroundStillSends(null, cloud)).toBeNull();
  });
});
