// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PersonCircle } from "../components/people/PersonCircle";
import * as ipc from "./ipc";
import { photoShelf } from "./personPhotos";

vi.mock("./ipc", () => ({ peoplePhotos: vi.fn() }));
const asked = vi.mocked(ipc.peoplePhotos);
const src = (id: number) => `data:image/jpeg;base64,${id}`;

beforeEach(() => {
  asked.mockReset();
  asked.mockImplementation(async (ids) =>
    ids.filter((id) => id !== 3).map((id) => [id, src(id)] as [number, string]),
  );
});

describe("the photos of a list", () => {
  it("asks for those of one moment together, and for each once", async () => {
    const shelf = photoShelf();
    const first = await Promise.all([shelf(1, "1@a"), shelf(2, "2@a"), shelf(3, "3@a")]);
    expect(first).toEqual([src(1), src(2), null]);
    expect(await shelf(1, "1@a")).toBe(src(1));
    expect(asked.mock.calls).toEqual([[[1, 2, 3]]]);
    // A photo that changed has another number.
    await shelf(1, "1@b");
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("asks for no more than 200 at once", async () => {
    const shelf = photoShelf();
    await Promise.all(Array.from({ length: 450 }, (_, i) => shelf(i + 10, `${i}@a`)));
    expect(asked.mock.calls.map(([ids]) => ids.length)).toEqual([200, 200, 50]);
  });

  it("asks again after a failure", async () => {
    const shelf = photoShelf();
    asked.mockRejectedValueOnce(new Error("no"));
    expect(await shelf(1, "1@a")).toBeNull();
    expect(await shelf(1, "1@a")).toBe(src(1));
  });
});

describe("the circle beside a name", () => {
  const circle = (id: number, photo: string | null, load: () => Promise<string | null>) => (
    <PersonCircle id={id} ident="u" name="Ada Example" photo={photo} load={load} className="" />
  );

  it("shows the letters until the photo is here, and nobody else's photo", async () => {
    const load = vi.fn(async () => src(1));
    const { container, rerender } = render(circle(1, "1@a", load));
    expect(container.textContent).toBe("AE");
    expect(container.querySelector("img")).toBeNull();
    await act(async () => {});
    expect(container.querySelector("img")?.getAttribute("src")).toBe(src(1));
    // Another person in the same place, whose photo never comes.
    rerender(circle(2, "2@a", () => new Promise(() => {})));
    expect(container.querySelector("img")).toBeNull();
    rerender(circle(2, null, load));
    expect(container.querySelector("img")).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
