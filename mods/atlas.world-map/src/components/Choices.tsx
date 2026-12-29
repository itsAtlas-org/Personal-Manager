// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The first thing a person sees over the outline: where the map may come from. One doesn't rule out the
// other, and the words and the third button say so. No button does more than open PM's own window, where they
// say yes; until then nothing is fetched.

import { useId } from "react";
import { Button, Collapsible } from "../../../../src/kit";

function Choice({ name, about, onPick }: { name: string; about: string; onPick: () => void }) {
  const id = useId();
  return (
    <div className="flex min-w-[min(100%,14rem)] flex-1 flex-col gap-3 wm-choice rounded-[var(--radius-sm)] border border-border2 bg-surface p-3">
      <p id={id} className="flex-1 text-sm leading-relaxed text-ink2">
        {about}
      </p>
      <Button onClick={onPick} aria-describedby={id}>
        {name}
      </Button>
    </div>
  );
}

export function Choices({
  onStream,
  onDownload,
  onBoth,
}: {
  onStream: () => void;
  onDownload: () => void;
  onBoth: () => void;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-help="world-map-choose"
      className="wm-panel pm-scrollbars pointer-events-auto max-h-full w-full max-w-xl overflow-y-auto rounded-[var(--radius)] border border-border2 bg-panel p-4"
    >
      <h2 id={id} className="pm-h2 font-head text-lg text-ink">
        Choose a map
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-ink2">
        This is only an outline of the world's land. Towns, roads and street names come from
        OpenFreeMap, a free map service, and PM asks it for nothing until you choose how.
      </p>
      <Collapsible title="Can I do both?" defaultOpen={false} className="mt-2">
        <p className="p-1 text-sm leading-relaxed text-ink2">
          You can stream and download together: PM uses an area you downloaded where there is one,
          and streaming fills in the rest.
        </p>
      </Collapsible>
      <div className="mt-3 flex flex-wrap gap-3">
        <Choice
          name="Stream the map"
          about="PM fetches each part as you look at it. The map service can see your internet address and which places you look at."
          onPick={onStream}
        />
        <Choice
          name="Download an area"
          about="Go close to a place, and PM keeps that area on your computer, so you can look at it without the internet. The map service can see your internet address and which area you download, but not where you look in it afterwards."
          onPick={onDownload}
        />
        <Choice
          name="Do both"
          about="Turn streaming on first and find your way around. Then go close to each place you also want without the internet, and download it."
          onPick={onBoth}
        />
      </div>
    </section>
  );
}
