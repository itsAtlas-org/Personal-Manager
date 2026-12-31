// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A picture of the year, or of all of them: how it looks, whether the flights are on it, and PM's own window to
// save it with.

import { useEffect, useRef, useState } from "react";
import { Button, Callout, Dialog } from "../../../../src/kit";
import { savePicture } from "../lib/pm";
import { reasonOf } from "../lib/shelf";
import { drawPicture, PICTURE, type Colours, type Letters } from "../picture/draw";
import { countryName } from "../places/world";
import type { Been } from "../trips/been";
import { Choice } from "./Choice";
import { say, sayCommas } from "../../../../src/kit/lib/words";

/** The colours and letters the page has now, as a canvas can take them. */
function worn(on: HTMLElement): { colours: Colours; letters: Letters } {
  const probe = document.createElement("span");
  on.append(probe);
  const styled = (name: "color" | "font-family", value: string): string => {
    probe.style.setProperty(name, `var(${value})`);
    return getComputedStyle(probe).getPropertyValue(name);
  };
  const colour = (value: string) => styled("color", value);
  const font = (value: string) => styled("font-family", value) || "sans-serif";
  const found = {
    colours: {
      back: colour("--bg"),
      ink: colour("--ink"),
      quiet: colour("--ink3"),
      land: colour("--border2"),
      seen: colour("--accent"),
      way: colour("--ink2"),
    },
    letters: { head: font("--head"), text: font("--ui"), number: font("--num") },
  };
  probe.remove();
  return found;
}

export function PictureDialog({
  year,
  been,
  numbers,
  onClose,
}: {
  /** Null is every year. */
  year: number | null;
  been: Been;
  numbers: readonly (readonly [string, string])[];
  onClose: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ways, setWays] = useState(been.ways.length > 0);
  const [stage, setStage] = useState<"ready" | "saving" | "saved">("ready");
  const [problem, setProblem] = useState<string | null>(null);
  const title = year === null ? say("Where I've been") : say("Where I've been in {year}", { year });
  const names = been.countries.map(countryName);

  useEffect(() => {
    const element = canvas.current;
    const pen = element?.getContext("2d");
    if (!element || !pen) return;
    let gone = false;
    const draw = () => {
      if (gone) return;
      const { colours, letters } = worn(element.parentElement ?? document.body);
      drawPicture(pen, { title, numbers, names, been, ways }, colours, letters);
    };
    draw();
    // Once more with the page's own letters, if those were still being read.
    void document.fonts?.ready.then(draw);
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `title`, `numbers` and `names` come of these.
  }, [been, ways, year]);

  const save = async () => {
    const element = canvas.current;
    if (!element) return;
    setStage("saving");
    setProblem(null);
    try {
      const png = element.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
      setStage((await savePicture(title, png)) ? "saved" : "ready");
    } catch (error) {
      setProblem(reasonOf(error));
      setStage("ready");
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        year === null ? say("A picture of all your years") : say("A picture of {year}", { year })
      }
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Close")}
          </Button>
          <Button variant="primary" disabled={stage === "saving"} onClick={() => void save()}>
            {say("Save the picture")}
          </Button>
        </>
      }
    >
      <div data-help="travel-picture" className="mt-4 space-y-4 text-sm text-ink2">
        {problem !== null && (
          <Callout tone="warning" size="md">
            {problem}
          </Callout>
        )}
        <canvas
          ref={canvas}
          width={PICTURE.width}
          height={PICTURE.height}
          role="img"
          aria-label={`${title}: ${sayCommas(numbers.map(([name, value]) => `${name} ${value}`))}`}
          className="mx-auto h-auto max-h-[55vh] w-auto max-w-full rounded border border-rule"
        />
        {been.ways.length > 0 && (
          <Choice
            kind="checkbox"
            checked={ways}
            onChange={() => setWays(!ways)}
            title={say("Show my flights")}
            about={say("The lines also show which airports you fly from.")}
          />
        )}
        {stage === "saved" && <p role="status">{say("The picture is saved.")}</p>}
      </div>
    </Dialog>
  );
}
