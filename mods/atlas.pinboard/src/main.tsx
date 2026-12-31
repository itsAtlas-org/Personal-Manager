// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Pinboard's page: the one line that makes the real connection and starts it. What starts is
// frame/boot.tsx, which a test drives with stand-ins; this file has no logic to test.
// PM's looks, what the four mods add to them, then this mod's own.
import "../../../src/kit/looks.css";
import "../../look.css";
import "./style.css";
// PM's language first: a text at the top of a module is made when the module is loaded.
import "./locales";
import { connectHost } from "../../../src/kit/host";
import { pointerFeedback } from "../../../src/kit/lib/pointerFeedback";
import { boot } from "./frame/boot";

void boot({ doc: document, win: window, connect: connectHost });
pointerFeedback(window);
