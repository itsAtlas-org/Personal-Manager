// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// World Map's page: the lines that make the real connection and the real drawing and start the page.
// What starts is frame/boot.tsx, which a test drives with stand-ins; this file has no logic to test.
// PM's looks, what the four mods add to them, then this mod's own.
import "../../../src/kit/looks.css";
import "../../look.css";
import "./style.css";
// PM's language first: a text at the top of a module is made when the module is loaded.
import "./locales";
import workerCode from "inline-worker:maplibre-gl/dist/maplibre-gl-worker.mjs";
import { connectHost } from "../../../src/kit/host";
import { pointerFeedback } from "../../../src/kit/lib/pointerFeedback";
import { boot } from "./frame/boot";
import { startMapLibre, setMapWorker } from "./map/mapLibre";

setMapWorker(workerCode);
void boot({ doc: document, win: window, connect: connectHost, startEngine: startMapLibre });
pointerFeedback(window);
