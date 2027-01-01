// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tells PM's page that somebody is using a mod (src-tauri/src/autolock.rs). What is typed or pressed in a
// frame never reaches the page around it, so PM would lock itself on whoever writes on the Pinboard.
//
// It says only that there was input, a few times a minute at most: not what, where or which key. A mod
// could send the same word by itself. All it would get is that PM, with the mod on screen and its window in
// front, doesn't lock after a while; PM still locks when the computer does.
//
// It acts only in a frame whose origin is opaque or whose URL is a mod's, as webrtc_off.js does.
(function () {
  try {
    if (self === top) return;
    var mod =
      String(self.origin) === "null" ||
      location.protocol === "pmmod:" ||
      location.hostname === "pmmod.localhost";
    if (!mod) return;
    var EVERY_MS = 15000;
    var last = -EVERY_MS;
    var page = parent;
    var tell = page.postMessage.bind(page);
    var heard = function (event) {
      if (!event.isTrusted) return;
      var now = event.timeStamp;
      if (now - last < EVERY_MS) return;
      last = now;
      tell("pm:input", "*");
    };
    var how = { capture: true, passive: true };
    var kinds = ["pointerdown", "pointermove", "keydown", "wheel"];
    for (var i = 0; i < kinds.length; i++) self.addEventListener(kinds[i], heard, how);
  } catch {
    // Never let this script break a document.
  }
})();
