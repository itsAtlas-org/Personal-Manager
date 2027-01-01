// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The two Python engines [`crate::sidecar::SidecarManager`] can run, and what differs between them.
//! Everything else (the venv, the hash-checked install, the sandbox, the protocol) is the same code.
//!
//! They are two processes with two venvs, never one. Speech has to keep up with somebody talking
//! while a folder is being read, it holds about 1 GB while a model is loaded and gives it back by
//! being stopped, and it is only there once the user has asked for it.

use std::time::Duration;

/// What a manager runs and where it keeps it.
pub struct Engine {
    /// The worker's script in the shipped `sidecar/` folder.
    pub script: &'static str,
    /// The hash-pinned lock its venv is installed from, in the same folder.
    pub lock: &'static str,
    /// What it is called in a message: "PM's {name} needs Python 3.12".
    pub name: &'static str,
    /// The start of its log's name in the data folder, `{log}.log`, where a failed setup is written.
    pub log: &'static str,
    /// What a request gets while the venv is being changed.
    pub updating: &'static str,
    /// What a request gets before there is a venv.
    pub missing: &'static str,
    /// Its venv is `runtime/<folder>/venv` rather than `runtime/venv`. What it keeps beside the venv
    /// (its models, the sandbox's staging folder) follows. The interpreter PM downloads or copies
    /// stays one for both, in `runtime/`.
    pub nested: bool,
    /// The document engine, with the optional components and the clean-ups of what older versions
    /// installed. Neither has anything to do with another engine's venv.
    pub documents: bool,
    /// The name of its AppContainer on Windows. **Never rename one**: the folder grants are kept
    /// under it, and a machine that has the old one would carry it for good.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub container: &'static str,
    /// How long a request may take before the worker is taken for dead and ended.
    pub timeout: fn(&str) -> Duration,
}

/// Reads files, embeds text, reads photos: `sidecar/pm_sidecar.py`.
pub static DOCUMENTS: Engine = Engine {
    script: "pm_sidecar.py",
    lock: "requirements.lock",
    name: "document engine",
    log: "document-engine",
    updating: crate::sidecar::ENGINE_UPDATING,
    missing: "document engine is not installed yet — run setup first",
    nested: false,
    documents: true,
    container: "org.itsatlas.pm.sidecar.worker",
    timeout: documents_timeout,
};

/// Turns speech into words: `sidecar/pm_voice.py`.
pub static SPEECH: Engine = Engine {
    script: "pm_voice.py",
    lock: "requirements-voice.lock",
    name: "speech engine",
    log: "speech-engine",
    updating: "The speech engine is being updated. Try again in a moment.",
    missing: "The speech engine isn't set up on this computer.",
    nested: true,
    documents: false,
    container: "org.itsatlas.pm.speech.worker",
    timeout: speech_timeout,
};

fn documents_timeout(method: &str) -> Duration {
    match method {
        // First use of any of these can download a model; keep the grace long.
        "embed" | "rerank" | "analyze_image" | "read_page" => Duration::from_secs(30 * 60),
        // CPU-bound conversion / parse of a possibly-large or pathological input.
        "convert" | "analyze_spreadsheet" => Duration::from_secs(10 * 60),
        // Pure tokeniser pass — fast once the tokeniser is loaded.
        "count_tokens" => Duration::from_secs(5 * 60),
        // A zip directory entry or a PDF trailer: milliseconds on any real file, and generous even
        // for a damaged PDF whose cross-reference table has to be reconstructed by scanning. Kept
        // well under the default so a stall on one file's properties can't hold a sync for ten
        // minutes over a fact the document was free not to state in the first place.
        "file_properties" => Duration::from_secs(2 * 60),
        // Somebody is looking at the reader. A file that takes longer than this shows as its text.
        "view" => Duration::from_secs(3 * 60),
        "view_pages" => Duration::from_secs(60),
        // Any other (or future) method: a safe, generous default.
        _ => Duration::from_secs(10 * 60),
    }
}

/// Somebody is waiting for the words, so nothing here is given minutes for long: a model is read from
/// the disk in seconds, and a piece of sound takes a fraction of its own length.
fn speech_timeout(method: &str) -> Duration {
    match method {
        "load" | "start" => Duration::from_secs(3 * 60),
        _ => Duration::from_secs(60),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engines_share_nothing_they_keep() {
        for part in [
            |e: &Engine| e.script,
            |e: &Engine| e.lock,
            |e: &Engine| e.log,
            |e: &Engine| e.container,
        ] {
            assert_ne!(part(&DOCUMENTS), part(&SPEECH));
        }
        // Renaming one leaves the old one on every Windows machine that ran it.
        assert_eq!(DOCUMENTS.container, "org.itsatlas.pm.sidecar.worker");
        assert_eq!(SPEECH.container, "org.itsatlas.pm.speech.worker");
    }

    /// Each system's own config is merged into this one, so what is here is in every installer.
    #[test]
    fn both_engines_are_in_the_installers() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let text = std::fs::read_to_string(root.join("tauri.conf.json")).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        let carried = &json["bundle"]["resources"];
        for file in [&DOCUMENTS, &SPEECH]
            .iter()
            .flat_map(|e| [e.script, e.lock])
        {
            let to = format!("sidecar/{file}");
            assert_eq!(carried[format!("../{to}")], to, "{file}");
            assert!(root.join("..").join(&to).is_file(), "{to}");
        }
    }

    #[test]
    fn request_timeouts_are_generous_for_download_bearing_methods() {
        // Methods that can trigger a first-use model download get the longest grace so a slow
        // but real download is never mistaken for a hang; a plain tokeniser pass gets less; an
        // unknown method still gets a safe non-zero default.
        let secs = |m| documents_timeout(m).as_secs();
        assert_eq!(secs("embed"), 30 * 60);
        assert_eq!(secs("analyze_image"), 30 * 60);
        assert!(secs("count_tokens") < secs("embed"));
        assert!(secs("count_tokens") > 0);
        assert!(
            secs("something_new") > 0,
            "unknown methods get a safe default"
        );
    }

    #[test]
    fn a_piece_of_speech_is_not_waited_for_as_long_as_a_model() {
        assert!(speech_timeout("feed") < speech_timeout("start"));
        assert!(speech_timeout("start") < documents_timeout("embed"));
    }
}
