// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether this PM is an alpha or a beta, by the end of its version, for the titles of its windows. The page
//! has its own half (`src/lib/releaseStage.ts`). Nothing else says it by hand, so the first beta says "beta"
//! without anybody thinking of it.

/// The main window's title, which the taskbar and the window switcher show.
pub fn window_title() -> &'static str {
    title_of(env!("CARGO_PKG_VERSION"))
}

fn title_of(version: &str) -> &'static str {
    match version.split_once('-') {
        Some((_, end)) if end.starts_with("alpha") => "PM (Alpha)",
        Some((_, end)) if end.starts_with("beta") => "PM (Beta)",
        _ => "PM",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_title_says_the_stage_of_the_version() {
        assert_eq!(title_of("3.408.1-alpha"), "PM (Alpha)");
        assert_eq!(title_of("4.0.0-beta"), "PM (Beta)");
        assert_eq!(title_of("4.1.0-beta.2"), "PM (Beta)");
        assert_eq!(title_of("5.0.0"), "PM");
    }
}
