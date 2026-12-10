// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

fn main() {
    // A Windows program's main thread gets the stack its executable's header reserves, and the
    // linker's default is 1 MiB; Linux and macOS give the main thread 8 MiB. Tauri builds each
    // command's future on the main thread, and until 3.218.3 the command handler's frame alone was
    // over 1 MiB in an optimised build (#1207, `future_size_tests.rs`). The frames are small now and
    // that module keeps them small. This asks for the 8 MiB the other two systems have, so that a
    // frame which grows again is not a crash on Windows alone. It reserves address space only: the
    // stack's memory is committed as it grows. `main.rs` holds the test that reads the header.
    let cfg = |name: &str| std::env::var(name).unwrap_or_default();
    if cfg("CARGO_CFG_TARGET_OS") == "windows" && cfg("CARGO_CFG_TARGET_ENV") == "msvc" {
        println!("cargo:rustc-link-arg-bins=/STACK:8388608");
    }
    tauri_build::build()
}
