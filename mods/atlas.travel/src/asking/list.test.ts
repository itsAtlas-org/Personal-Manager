// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { makeZip } from "../../../../src/kit/lib/testZip";
import { leftOver, linesOf, partsOf, textOf } from "./list";

const file = (name: string, text: string) => new File([text], name);

describe("the lines of a list", () => {
  it("know what stands over them, and leave out what says nothing", () => {
    const lines = linesOf("# Trips\n\n2019\n- Bergen in May\n---\n2020\n- Porto\n# Ideas\nIceland");
    expect(lines.map(({ n, text, over, isHead }) => [n, text, over.join(">"), isHead])).toEqual([
      [1, "# Trips", "", true],
      [2, "2019", "# Trips", true],
      [3, "- Bergen in May", "# Trips>2019", false],
      [4, "2020", "# Trips", true],
      [5, "- Porto", "# Trips>2020", false],
      [6, "# Ideas", "", true],
      [7, "Iceland", "# Ideas", false],
    ]);
  });

  it("of a table have the names of its columns, also when it was pasted from a spreadsheet", () => {
    const want = ["Where: Bergen; When: 2019-05-03", "Where: Porto; 7"];
    const texts = (list: string) =>
      linesOf(list)
        .filter(({ isHead }) => !isHead)
        .map(({ text }) => text);
    expect(texts("Where\tWhen\nBergen\t2019-05-03\nPorto\t\t7")).toEqual(want);
    expect(texts("| Where | When |\n|---|---|\n| Bergen | 2019-05-03 |\n| Porto | | 7 |")).toEqual(
      want,
    );
    // The first row is a trip and no heading.
    expect(texts("Bergen\t2019\nPorto\t2020")).toEqual(["Bergen | 2019", "Porto | 2020"]);
  });

  it("go in parts that lose none of them, each beginning with a heading where there is one", () => {
    const year = (n: number) => [`${n}`, ...Array.from({ length: 9 }, (_, i) => `Trip ${i}`)];
    const lines = linesOf([...year(2019), ...year(2020), ...year(2021)].join("\n"));
    const parts = partsOf(lines);
    expect(parts.flat()).toEqual(lines);
    expect(parts.map(([first]) => first.text)).toEqual(["2019", "2020", "2021"]);
    expect(
      partsOf(linesOf("x".repeat(7000)))
        .flat()
        .map(({ text }) => text)
        .join(""),
    ).toHaveLength(7000);
  });

  it("that no trip is from are all told, and a heading over others apart", () => {
    const lines = linesOf("2019\nBergen\nbuy socks\n2020");
    const { left, heads } = leftOver(lines, new Set([2]));
    expect(left.map(({ text }) => text)).toEqual(["buy socks", "2020"]);
    expect(heads.map(({ text }) => text)).toEqual(["2019"]);
  });
});

describe("the text of a file", () => {
  it("is as it is in notes, and has its rows in a table", async () => {
    expect(await textOf([file("a.md", "\uFEFF# Trips\r\nBergen")])).toBe("# Trips\nBergen");
    expect(await textOf([file("a.csv", 'Where;Note\nBergen;"Rain,\nmuch of it"')])).toBe(
      "Where | Note\nBergen | Rain, / much of it",
    );
  });

  it("is refused in words when Travel can't read it", async () => {
    await expect(textOf([file("a.xlsx", "PK")])).rejects.toThrow(/Save the table as .csv/);
    await expect(textOf([file("a.txt", "  ")])).rejects.toThrow(/no text/);
    await expect(textOf([file("a.txt", "x".repeat(200_001))])).rejects.toThrow(/in parts/);
    await expect(textOf([file("a.zip", "no zip")])).rejects.toThrow(/damaged/);
  });

  it("is of a Notion export once, with what is written on a row's page", async () => {
    const mark = "0123456789abcdef0123456789abcdef";
    const inner = await makeZip({
      [`Trips ${mark}.csv`]: "Name,When\nFjords,May 2019",
      [`Trips ${mark}_all.csv`]: "Name,When,With\nFjords,May 2019,Ola\nPorto,2020,",
      [`Trips/Fjords ${mark}.md`]: "# Fjords\n\nWhen: May 2019\nWith: Ola\n\nRain every day.",
      [`Trips/Porto ${mark}.md`]: "# Porto\n\nWhen: 2020\n",
      [`Packing ${mark}.md`]: "# Packing\n\nSocks",
    });
    const want =
      "Name | When | With\nFjords | May 2019 | Ola | Rain every day.\nPorto | 2020 |\n\n# Packing\n\nSocks";
    expect(await textOf([new File([inner], "Part-1.zip")])).toBe(want);
    for (const stored of [true, false]) {
      const outer = await makeZip({ "Part-1.zip": inner }, { stored });
      expect(await textOf([new File([outer], "Export.zip")])).toBe(want);
    }
  });
});
