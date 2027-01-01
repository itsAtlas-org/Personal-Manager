// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The camera, while it looks for a code. Pictures are read here, a few each second, and never kept.

let now = null;

function stop() {
  if (!now) return;
  clearTimeout(now.timer);
  for (const t of now.stream?.getTracks() ?? []) t.stop();
  now = null;
}

/**
 * Called each time the page is drawn, with the `<video>` the camera belongs in, or nothing when that is gone.
 * `found` gets the words of a code and says whether they were the right ones. `fails` hears why there is no
 * picture.
 */
export function camera(video, found, fails) {
  if (!video || document.hidden) return stop();
  if (now) {
    if (now.stream && video.srcObject !== now.stream) show(video, now.stream);
    now.video = video;
    return;
  }
  const mine = (now = { video });
  start(mine, found).catch((e) => {
    if (now !== mine) return;
    // It stays `now`, so that the next drawing doesn't ask the person again.
    fails(e?.name === "NotAllowedError" ? "no" : "none");
  });
}
/** Ask for the camera anew. */
export const again = stop;

function show(video, stream) {
  video.srcObject = stream;
  video.play().catch(() => {});
}

async function start(mine, found) {
  const [stream, { default: read }] = await Promise.all([
    navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 960 } },
    }),
    import("jsqr"),
  ]);
  if (now !== mine) {
    for (const t of stream.getTracks()) t.stop();
    return;
  }
  mine.stream = stream;
  show(mine.video, stream);
  const paper = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const look = () => {
    if (now !== mine) return;
    const v = mine.video;
    // The middle of the picture, where the frame on the screen is.
    const side = Math.min(v.videoWidth, v.videoHeight);
    if (side) {
      const size = Math.min(side, 720);
      paper.canvas.width = paper.canvas.height = size;
      const [x, y] = [(v.videoWidth - side) / 2, (v.videoHeight - side) / 2];
      paper.drawImage(v, x, y, side, side, 0, 0, size, size);
      const got = read(paper.getImageData(0, 0, size, size).data, size, size, {
        inversionAttempts: "dontInvert",
      });
      if (got?.data && found(got.data)) return stop();
    }
    mine.timer = setTimeout(look, 150);
  };
  look();
}
