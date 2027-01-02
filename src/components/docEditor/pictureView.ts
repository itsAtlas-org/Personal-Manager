// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One of PM's own pictures on the document editor's page, with a corner to drag its size by. What can be
// done with the keyboard, and its description, are in the panel a selected one opens (PicturePanel.tsx).

import type { Node as PMNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";

import { changePicture } from "../../lib/docEditor/editing";
import { holdPicture, missingPicture, NARROWEST, type Picture, WIDEST } from "../../lib/pictures";

export class PictureView implements NodeView {
  dom: HTMLElement;
  private img = document.createElement("img");
  private corner = document.createElement("span");
  private letGo: (() => void) | null = null;
  private of: string | null = null;

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
  ) {
    this.dom = document.createElement("span");
    this.dom.className = "pm-doc-picture";
    // The whole of it is dragged, as the page's own, and not the file in it.
    this.img.draggable = false;
    this.img.addEventListener("load", () => this.size());
    this.corner.className = "pm-doc-picture-corner";
    this.corner.setAttribute("aria-hidden", "true");
    this.corner.addEventListener("pointerdown", (e) => this.drag(e));
    this.dom.append(this.img, this.corner);
    this.draw();
  }

  private get picture(): Picture {
    return this.node.attrs as Picture;
  }

  private draw(): void {
    const { name, alt } = this.picture;
    this.img.alt = this.node.textContent;
    this.img.title = alt;
    this.size();
    if (this.of === name) {
      if (this.dom.dataset.missing) this.dom.dataset.missing = missingPicture(alt);
      return;
    }
    this.of = name;
    this.letGo?.();
    this.letGo = holdPicture(name, (url) => {
      if (url) {
        delete this.dom.dataset.missing;
        this.img.src = url;
      } else {
        this.img.removeAttribute("src");
        this.dom.dataset.missing = missingPicture(this.picture.alt);
      }
    });
  }

  /** As wide as it says, or its own size, both larger or smaller with the page. */
  private size(px = this.picture.width ?? this.img.naturalWidth): void {
    // index.css makes the width from it, at the size the page is shown at.
    if (px) this.img.style.setProperty("--picture-width", `${px}px`);
    else this.img.style.removeProperty("--picture-width");
  }

  private drag(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const { corner } = this;
    const from = this.img.getBoundingClientRect().width;
    const zoom =
      Number.parseFloat(getComputedStyle(this.dom).getPropertyValue("--pm-zoom") || "1") || 1;
    const room = this.dom.parentElement!.getBoundingClientRect().width;
    const startX = e.clientX;
    let px: number | null = null;
    const move = (to: PointerEvent) => {
      const width = Math.min(from + to.clientX - startX, room);
      px = Math.round(Math.min(WIDEST, Math.max(NARROWEST, width / zoom)));
      this.size(px);
    };
    const end = (to: PointerEvent) => {
      corner.removeEventListener("pointermove", move);
      corner.removeEventListener("pointerup", end);
      corner.removeEventListener("pointercancel", end);
      const pos = this.getPos();
      if (to.type === "pointercancel" || px == null || pos == null) return this.size();
      const { state } = this.view;
      if (state.selection.from !== pos || !(state.selection instanceof NodeSelection)) {
        this.view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
      }
      changePicture({ width: px })(this.view.state, this.view.dispatch);
      this.view.focus();
    };
    corner.setPointerCapture(e.pointerId);
    corner.addEventListener("pointermove", move);
    corner.addEventListener("pointerup", end);
    corner.addEventListener("pointercancel", end);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }

  stopEvent(e: Event): boolean {
    return e.target === this.corner;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.letGo?.();
  }
}
