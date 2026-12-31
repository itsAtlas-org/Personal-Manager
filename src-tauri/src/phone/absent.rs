// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What only a computer's windows and dialogs can do, answered on a phone. Each trait has the name and the
//! shape of what Tauri offers on a computer, so the code that calls it is the same on both.

use tauri::{AppHandle, PhysicalPosition, WebviewWindow, WebviewWindowBuilder, Window, Wry};
use tauri_plugin_dialog::{FileDialogBuilder, FilePath};

/// Android's own picker gives PM no folder it could keep, so none is ever picked.
pub trait PickFolder {
    fn blocking_pick_folder(self) -> Option<FilePath>;
}

impl PickFolder for FileDialogBuilder<Wry> {
    fn blocking_pick_folder(self) -> Option<FilePath> {
        None
    }
}

/// A window that fills the screen is neither minimised nor under a pointer.
pub trait Computer {
    fn unminimize(&self) -> tauri::Result<()> {
        Ok(())
    }
    fn minimize(&self) -> tauri::Result<()> {
        Ok(())
    }
    fn cursor_position(&self) -> tauri::Result<PhysicalPosition<f64>> {
        Err(tauri::Error::WindowNotFound)
    }
}

impl Computer for WebviewWindow {}
impl Computer for Window {}

pub trait ComputerBuilder: Sized {
    fn decorations(self, _on: bool) -> Self {
        self
    }
    fn always_on_top(self, _on: bool) -> Self {
        self
    }
    fn skip_taskbar(self, _on: bool) -> Self {
        self
    }
    fn shadow(self, _on: bool) -> Self {
        self
    }
    fn transparent(self, _on: bool) -> Self {
        self
    }
    fn visible_on_all_workspaces(self, _on: bool) -> Self {
        self
    }
    fn focused(self, _on: bool) -> Self {
        self
    }
    fn focusable(self, _on: bool) -> Self {
        self
    }
    fn accept_first_mouse(self, _on: bool) -> Self {
        self
    }
}

impl ComputerBuilder for WebviewWindowBuilder<'_, Wry, AppHandle> {}
