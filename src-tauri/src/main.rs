// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `PM --mcp` is the pipe a connected app's MCP client talks through (Mods spec 1.16). It must be
    // answered here, BEFORE `run()`: the single-instance plugin would hand the flag to the running PM
    // and exit, and `run()` sets the WebKit environment and builds a window, which a protocol pipe
    // must never do.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mcp")) {
        std::process::exit(pm_lib::run_mcp_shim());
    }
    pm_lib::run()
}

#[cfg(test)]
mod tests {
    /// The stack a Windows executable's header reserves for its main thread (`SizeOfStackReserve`
    /// in a PE32+ optional header), or `None` when the bytes are not such a file.
    fn pe_stack_reserve(exe: &[u8]) -> Option<u64> {
        let at =
            |from: usize, len: usize| -> Option<&[u8]> { exe.get(from..from.checked_add(len)?) };
        let pe = u32::from_le_bytes(at(0x3C, 4)?.try_into().ok()?) as usize;
        if at(pe, 4)? != b"PE\0\0" {
            return None;
        }
        let optional = pe.checked_add(24)?;
        if u16::from_le_bytes(at(optional, 2)?.try_into().ok()?) != 0x20B {
            return None;
        }
        Some(u64::from_le_bytes(
            at(optional.checked_add(72)?, 8)?.try_into().ok()?,
        ))
    }

    #[test]
    fn reads_the_stack_reserve_from_a_pe_header() {
        let mut exe = vec![0u8; 0x200];
        exe[0x3C..0x40].copy_from_slice(&0x80u32.to_le_bytes());
        exe[0x80..0x84].copy_from_slice(b"PE\0\0");
        exe[0x98..0x9A].copy_from_slice(&0x20Bu16.to_le_bytes());
        exe[0xE0..0xE8].copy_from_slice(&(8u64 * 1024 * 1024).to_le_bytes());
        assert_eq!(pe_stack_reserve(&exe), Some(8 * 1024 * 1024));
        assert_eq!(pe_stack_reserve(&exe[..0xE4]), None, "a header cut short");
        assert_eq!(pe_stack_reserve(b"not an executable"), None);
    }

    /// `build.rs` asks the linker for an 8 MiB main-thread stack on Windows. This test executable is
    /// the same binary target as PM itself, linked with the same arguments, so its own header shows
    /// whether the request took effect.
    #[cfg(windows)]
    #[test]
    fn the_windows_executable_reserves_an_8_mib_main_thread_stack() {
        let exe = std::env::current_exe().expect("the test executable's own path");
        let bytes = std::fs::read(exe).expect("read the test executable");
        assert_eq!(pe_stack_reserve(&bytes), Some(8 * 1024 * 1024));
    }
}
