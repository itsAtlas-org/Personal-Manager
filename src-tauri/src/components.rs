// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! On-device storage inventory + a reference-counted, guarded teardown of the large, regenerable
//! components PM downloads: the optional photo-OCR stack (`rapidocr`+`pi-heif`, and the
//! OpenCV/`shapely`/`pyclipper` older versions of PM installed with it), and a **read-only** view of the active embedder.
//!
//! The photo-OCR stack is also **installable** from this inventory (the one place it's enabled or
//! disabled): when absent it shows an Install action, when present it's removable with its cascade.
//!
//! The teardown is a cascade: a heavy shared library can only be removed once nothing still needs it
//! (the OCR image libs after `rapidocr`). Installing or removing photo OCR takes the image libraries
//! along, so their rows only show where neither has run since an update. `numpy` is shared with the embedder and is never offered or removed. The dependency guard is enforced
//! **server-side** here, not just in the UI, and a final backstop in
//! [`crate::sidecar::SidecarManager::pip_uninstall`] refuses `numpy` outright. No database is involved
//! — this is pure filesystem inventory + `pip uninstall`.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::registry::ModelEntry;
use crate::{db, paths, AppState};

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Status {
    /// Can't be removed (the base venv).
    Required,
    /// Active and required, but managed elsewhere (the embedder) — read-only here.
    InUse,
    /// Removable now.
    Removable,
    /// Removable only after a dependent is removed first (carries `blockers`).
    Blocked,
    /// An optional component that isn't installed yet — offers an Install action (photo OCR). The
    /// `size_bytes` on such a row is an estimate of what installing it will use, not on-disk usage.
    Installable,
    /// An optional component that is on disk but not working (photo OCR whose marker a moved lock
    /// left stale) — offers Install, to repair it, AND Remove, so the space can be had back without
    /// first downloading it all again. `size_bytes` is real on-disk usage.
    Stale,
}

/// Rough on-disk footprint of the optional photo-OCR stack once installed: measured at 39 MiB with
/// rapidocr 3.10.1, of which 31 are the models in its package (204 while it came with OpenCV). Shown
/// on the not-yet-installed row so the cost is visible before choosing to install; never added to the
/// on-disk total (nothing is on disk yet). The model for Hindi, which a picture may need later, is
/// another 8 in `runtime/models/rapidocr`, which the installed row counts and removing it deletes.
const OCR_INSTALL_ESTIMATE_BYTES: u64 = 40 * 1024 * 1024;

/// The size of the photo-OCR models in `runtime/models/rapidocr` (beside `venv`), or 0. A real
/// folder only, as the removal requires: through a link they are somewhere PM doesn't own, and
/// neither counted nor removed.
fn ocr_weights_size(venv: &Path) -> u64 {
    let Some(models) = venv.parent().map(|runtime| runtime.join("models")) else {
        return 0;
    };
    let weights = models.join(crate::sidecar::OCR_WEIGHTS_DIR);
    let real = |p: &Path| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir());
    if real(&models) && real(&weights) {
        dir_size(&weights)
    } else {
        0
    }
}

/// A dependent that must be removed first; `anchor` is the component id to scroll to in this tab.
#[derive(Serialize)]
struct Blocker {
    label: String,
    anchor: &'static str,
}

/// A "manage elsewhere" link (a pill that switches Settings tab) for components not removed here.
#[derive(Serialize)]
struct Manage {
    label: String,
    tab: &'static str,
}

#[derive(Serialize)]
struct Component {
    id: &'static str,
    label: String,
    detail: String,
    size_bytes: u64,
    /// The size is an estimate, not a real on-disk measurement (the embedder's shared cache).
    approximate: bool,
    /// Indented under the component above it (the image libraries under photo OCR).
    child: bool,
    status: Status,
    blockers: Vec<Blocker>,
    manage: Option<Manage>,
    note: Option<String>,
}

#[derive(Serialize)]
pub struct StorageReport {
    /// The on-device components' total, the map's included. The mods' own footprint is in `mods`, kept
    /// apart because the Storage tab lists them in their own section (spec §1.14) and removes them
    /// through the mod runtime, not through `remove_storage_component`.
    total_bytes: u64,
    components: Vec<Component>,
    mods: Vec<ModStorage>,
    map: Option<MapStorage>,
    /// PM's copies of files that live in a cloud account (`file_copies`), part of the total.
    copies_bytes: u64,
}

/// What PM keeps of the map on this computer (`map_data`), beside the mods because only a mod draws it.
/// `None` for whoever has no use for a row about it: nothing kept or downloaded, nothing streamed, no such
/// mod, and no list PM couldn't read (which the row's window tells of).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct MapStorage {
    /// All of it, the areas included.
    size_bytes: u64,
    /// How many areas the person downloaded, one on a drive that isn't there now included, and what they
    /// take up here, in folders of their own too.
    areas: usize,
    area_bytes: u64,
    /// What the lists of postcodes and towns take up.
    list_bytes: u64,
    streaming: bool,
    /// Whether an installed mod draws it.
    drawn: bool,
}

impl MapStorage {
    fn of(
        kept_bytes: u64,
        (areas, area_bytes): (usize, u64),
        list_bytes: u64,
        streaming: bool,
        drawn: bool,
        list_unread: bool,
    ) -> Option<Self> {
        let size_bytes = kept_bytes + area_bytes + list_bytes;
        (size_bytes > 0 || areas > 0 || streaming || drawn || list_unread).then_some(Self {
            size_bytes,
            areas,
            area_bytes,
            list_bytes,
            streaming,
            drawn,
        })
    }
}

/// One installed mod's footprint, for the Storage tab's Mods section (spec §1.14).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct ModStorage {
    id: String,
    name: String,
    version: String,
    /// Real bytes under `data/mods/<vault_id>/<store_id>/<id>` (every version folder it holds).
    /// Zero for a mod with no folder there: a developer's test folder, or files that aren't here.
    folder_bytes: u64,
    /// Approximate: the bytes of the values it stored in the database (`mod_kv` and
    /// `mod_doc_data`). Row and index overhead isn't counted, so this is what the mod put in, not
    /// what the database file grew by.
    data_bytes: u64,
}

/// Every installed mod's database share (the folder size is measured separately, off the DB lock).
fn read_mod_footprints(conn: &rusqlite::Connection) -> Result<Vec<ModStorage>> {
    let mut stmt = conn.prepare(
        "SELECT m.id, m.name, m.version, \
                COALESCE((SELECT sum(length(CAST(value AS BLOB))) FROM mod_kv \
                           WHERE mod_id = m.id), 0) \
              + COALESCE((SELECT sum(length(CAST(value AS BLOB))) FROM mod_doc_data \
                           WHERE mod_id = m.id), 0) \
         FROM mods m ORDER BY m.id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(ModStorage {
            id: r.get(0)?,
            name: r.get(1)?,
            version: r.get(2)?,
            folder_bytes: 0,
            data_bytes: r.get::<_, i64>(3)?.max(0) as u64,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Fill in each mod's folder size under `layout`. File work: never under the DB lock.
fn measure_mod_folders(mods: &mut [ModStorage], layout: &crate::mods::disk::Layout) {
    for m in mods {
        // An id that isn't the grammar's has no folder PM could have made.
        if let Ok(id) = crate::mods::ids::ModId::parse(&m.id) {
            m.folder_bytes = dir_size(&layout.mod_dir(&id));
        }
    }
}

// ---- the dependency cascade (pure, unit-tested) ---------------------------

/// Which component (if any) must be removed before `id` can be. `None` = removable now. Used both to
/// label the UI and to guard the actual removal, so the two can never disagree.
fn blocker_for(id: &str, ocr_present: bool) -> Option<&'static str> {
    match id {
        "opencv-python" if ocr_present => Some("ocr"),
        "shapely" if ocr_present => Some("ocr"),
        "pyclipper" if ocr_present => Some("ocr"),
        _ => None,
    }
}

fn blocker_label(anchor: &str) -> String {
    match anchor {
        "ocr" => "Remove photo text recognition first".into(),
        other => format!("Remove {other} first"),
    }
}

// ---- filesystem inventory -------------------------------------------------

/// Recursively sum the sizes of the regular files under `path` (symlinks skipped). Best-effort: an
/// unreadable entry contributes 0 rather than failing the whole scan.
pub(crate) fn dir_size(path: &Path) -> u64 {
    let mut total = 0;
    let Ok(rd) = std::fs::read_dir(path) else {
        return 0;
    };
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            total += dir_size(&entry.path());
        } else if ft.is_file() {
            total += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    total
}

/// The venv's `site-packages` (per-OS layout), if it exists.
fn site_packages_dir(venv: &Path) -> Option<PathBuf> {
    if cfg!(windows) {
        let p = venv.join("Lib").join("site-packages");
        return p.is_dir().then_some(p);
    }
    let rd = std::fs::read_dir(venv.join("lib")).ok()?;
    for e in rd.flatten() {
        if e.file_name().to_string_lossy().starts_with("python") {
            let sp = e.path().join("site-packages");
            if sp.is_dir() {
                return Some(sp);
            }
        }
    }
    None
}

fn match_pat(name: &str, pat: &str) -> bool {
    match pat.strip_suffix('*') {
        Some(prefix) => name.starts_with(prefix),
        None => name == pat,
    }
}

/// `(present, size)` for a package: present iff its primary import dir exists; size sums every
/// site-packages entry matching `patterns` (the import dir, its `*.dist-info`, any `*.libs`, and
/// bundled siblings removed alongside it).
fn pkg(site: Option<&PathBuf>, primary: &str, patterns: &[&str]) -> (bool, u64) {
    let Some(site) = site else {
        return (false, 0);
    };
    let present = site.join(primary).is_dir();
    let mut size = 0;
    if let Ok(rd) = std::fs::read_dir(site) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if patterns.iter().any(|p| match_pat(&name, p)) {
                let path = e.path();
                size += if path.is_dir() {
                    dir_size(&path)
                } else {
                    e.metadata().map(|m| m.len()).unwrap_or(0)
                };
            }
        }
    }
    (present, size)
}

/// Like [`pkg`], but presence is detected from a `*.dist-info` directory rather than an import dir —
/// for single-file extension modules (e.g. `pyclipper`, which installs `pyclipper.<abi>.pyd`/`.so`
/// with no package directory). `dist_prefix` is the normalised distribution name (`"pyclipper-"`).
fn pkg_dist(site: Option<&PathBuf>, dist_prefix: &str, patterns: &[&str]) -> (bool, u64) {
    let Some(site) = site else {
        return (false, 0);
    };
    let mut present = false;
    let mut size = 0;
    if let Ok(rd) = std::fs::read_dir(site) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with(dist_prefix) && name.ends_with(".dist-info") {
                present = true;
            }
            if patterns.iter().any(|p| match_pat(&name, p)) {
                let path = e.path();
                size += if path.is_dir() {
                    dir_size(&path)
                } else {
                    e.metadata().map(|m| m.len()).unwrap_or(0)
                };
            }
        }
    }
    (present, size)
}

/// Approximate on-disk size of an embedder's weights. They live in `runtime/models` inside the data
/// dir (since #286), so they go with `runtime/` and download again on next use; but that folder
/// also holds the reranker, the hf and xet caches and the photo-OCR weights, so the active
/// embedder's share is estimated rather than scanned.
fn embedder_estimate_bytes(id: &str) -> u64 {
    let mb: u64 = match id {
        "BAAI/bge-small-en-v1.5" => 90,
        "intfloat/multilingual-e5-large" => 1100,
        _ => 0,
    };
    mb * 1024 * 1024
}

/// The photo-OCR row. The feature is a first-class row whether or not it's installed: when working
/// it's Removable (the image libraries cascade-remove under it), and otherwise it offers an Install
/// action right here, so the whole feature is enabled/disabled in one place, like the others.
///
/// "Working" is the sidecar's marker (`ocr_ready`, what ingest reads), not the packages being on
/// disk. They part ways when a lock moves and the reinstall at the next launch fails (offline, a
/// dropped download): the old packages stay, every photo is indexed without its text, and a row
/// keyed on presence alone went on showing OCR installed with nothing to press. Installing over
/// the stale copy is what repairs it; Remove stays on offer beside it (`Status::Stale`), because
/// the image libraries under it stay cascade-blocked while it is on disk, and an offline user who
/// wants the space back must not have to download it all first.
fn ocr_row(present: bool, ready: bool, size: u64) -> Component {
    let label = "Photo text recognition (rapidocr)".into();
    match (present, ready) {
        (true, true) => Component {
            id: "ocr",
            label,
            detail: "Reads text out of dropped photos and screenshots (OCR), on-device.".into(),
            size_bytes: size,
            approximate: false,
            child: false,
            status: Status::Removable,
            blockers: Vec::new(),
            manage: None,
            note: Some(
                "Removing it indexes new photos by date and location only, with no text. \
                 You can reinstall it any time."
                    .into(),
            ),
        },
        (true, false) => Component {
            id: "ocr",
            label,
            detail: "Reads text out of dropped photos and screenshots (OCR), on-device. It is on \
                     this computer but needs installing again after an update before it works."
                .into(),
            size_bytes: size,
            approximate: false,
            child: false,
            status: Status::Stale,
            blockers: Vec::new(),
            manage: None,
            note: Some("Until then, photos are indexed by their date and location only.".into()),
        },
        (false, _) => Component {
            id: "ocr",
            label,
            detail: "Reads text out of dropped photos and screenshots (OCR) so it's searchable — \
                     all on-device. Optional, a one-time download."
                .into(),
            size_bytes: OCR_INSTALL_ESTIMATE_BYTES,
            approximate: true,
            child: false,
            status: Status::Installable,
            blockers: Vec::new(),
            manage: None,
            note: Some("Without it, photos are indexed by their date and location only.".into()),
        },
    }
}

/// The speech engine and its models (`runtime/voice`, and beside it `runtime/models/speakers` for a meeting's
/// voices and `runtime/models/own-voice` for the user's), once any of it is here. It is downloaded and managed in Settings → Voice, a tab that is there while its mod
/// runs (`tab`), and can also be removed here: this is where somebody looks for room.
fn speech_row(size_bytes: u64, tab: bool) -> Option<Component> {
    (size_bytes > 0).then(|| Component {
        id: "voice",
        label: "Speech engine and models".into(),
        detail: "Turn what you say into words, tell the voices of a meeting apart, know yours, and give PM its own voice, on this computer.".into(),
        size_bytes,
        approximate: false,
        child: false,
        status: Status::Removable,
        blockers: Vec::new(),
        manage: tab.then(|| Manage {
            label: "Manage under Voice".into(),
            tab: "voice",
        }),
        note: None,
    })
}

/// The model that describes photos, once it is here. It is downloaded in Settings, Search.
fn describer_row(size_bytes: u64) -> Option<Component> {
    (size_bytes > 0).then(|| Component {
        id: "describer",
        label: "Model that describes photos".into(),
        detail: "Says in a few words what a photo shows, on this computer.".into(),
        size_bytes,
        approximate: false,
        child: false,
        status: Status::Removable,
        blockers: Vec::new(),
        manage: Some(Manage {
            label: "Manage under Search".into(),
            tab: "search",
        }),
        note: None,
    })
}

fn build_report(venv: &Path, embedder: &ModelEntry, ocr_ready: bool) -> StorageReport {
    let site = site_packages_dir(venv);
    // Optional photo-OCR stack. The top-level component bundles rapidocr + pi-heif (the two pins
    // `uninstall_optional_ocr` removes) plus the small packages it used to bring; the heavy image
    // libraries of older versions (OpenCV / shapely / pyclipper) are separate children. numpy is shared
    // with the embedder and never listed. pyclipper installs no import dir, so it needs `pkg_dist`.
    let (ocr_present, ocr_size) = pkg(
        site.as_ref(),
        "rapidocr",
        &[
            "rapidocr",
            "rapidocr-*",
            "rapidocr_*",
            "pi_heif",
            "pi_heif-*",
            "pi_heif.libs",
            // pillow_heif is what the component installed before the pi-heif swap. Its globs stay so
            // an existing install is still MEASURED (and so the cascade still reclaims it) — a
            // package that stops being listed here does not stop taking up disk, it just stops being
            // counted, and the Storage tab quietly under-reports by ~28 MB.
            "pillow_heif",
            "pillow_heif-*",
            "pillow_heif.libs",
            "_pi_heif*",
            "_pillow_heif*",
            "omegaconf",
            "omegaconf-*",
            "colorlog",
            "colorlog-*",
            // Retired with omegaconf 2.4, which vendors ANTLR; an upgraded venv keeps the old copy
            // until photo OCR is removed, which takes it.
            "antlr4",
            "antlr4_python3_runtime*",
        ],
    );
    // Leftovers of a removed OCR component (the old removal kept omegaconf and colorlog) stay in
    // the Document engine row rather than in no row at all.
    let ocr_size = if ocr_present { ocr_size } else { 0 };
    // The OCR model PM fetches itself (Hindi), and older versions' copies of rapidocr's, live beside
    // the search model in `runtime/models`, outside the venv. Removing photo OCR deletes them
    // (`SidecarManager::uninstall_optional`), so its row counts them; models an older removal left
    // behind go to the Document engine row, like the packages above.
    let ocr_weights = ocr_weights_size(venv);
    let (ocr_row_weights, leftover_weights) = if ocr_present {
        (ocr_weights, 0)
    } else {
        (0, ocr_weights)
    };
    let (cv2_present, cv2_size) = pkg(site.as_ref(), "cv2", &["cv2", "opencv*", "opencv_python*"]);
    let (shapely_present, shapely_size) = pkg(
        site.as_ref(),
        "shapely",
        &["shapely", "shapely*", "Shapely*"],
    );
    let (pyclipper_present, pyclipper_size) =
        pkg_dist(site.as_ref(), "pyclipper-", &["pyclipper*"]);

    let venv_total = dir_size(venv);
    // The base engine is the venv minus every optional library (each listed separately below), so the
    // total never double-counts them.
    let optional_size = ocr_size + cv2_size + shapely_size + pyclipper_size;
    let base = venv_total.saturating_sub(optional_size) + leftover_weights;

    let embedder_size = embedder_estimate_bytes(embedder.id);

    let mut components = Vec::new();

    components.push(Component {
        id: "venv",
        label: "Document engine (Python)".into(),
        detail: "Converts and indexes your files. Always needed.".into(),
        size_bytes: base,
        approximate: false,
        child: false,
        status: Status::Required,
        blockers: Vec::new(),
        manage: None,
        note: None,
    });

    // A cascade-removable child library row (indented under its parent feature). A free fn rather than
    // a closure so it never holds a long-lived mutable borrow of `components` across the pushes below.
    let lib = |components: &mut Vec<Component>,
               id: &'static str,
               label: &str,
               detail: &str,
               size: u64| {
        let blk = blocker_for(id, ocr_present);
        components.push(Component {
            id,
            label: label.into(),
            detail: detail.into(),
            size_bytes: size,
            approximate: false,
            child: true,
            status: if blk.is_some() {
                Status::Blocked
            } else {
                Status::Removable
            },
            blockers: blk
                .map(|a| {
                    vec![Blocker {
                        label: blocker_label(a),
                        anchor: a,
                    }]
                })
                .unwrap_or_default(),
            manage: None,
            note: None,
        });
    };
    components.push(ocr_row(ocr_present, ocr_ready, ocr_size + ocr_row_weights));
    if cv2_present {
        lib(
            &mut components,
            "opencv-python",
            "OpenCV (opencv-python-headless)",
            "Image processing used by photo text recognition.",
            cv2_size,
        );
    }
    if shapely_present {
        lib(
            &mut components,
            "shapely",
            "shapely",
            "Geometry used by photo text recognition.",
            shapely_size,
        );
    }
    if pyclipper_present {
        lib(
            &mut components,
            "pyclipper",
            "pyclipper",
            "Polygon clipping used by photo text recognition.",
            pyclipper_size,
        );
    }

    components.push(Component {
        id: "embedder",
        label: format!("Search model ({})", embedder.label),
        detail: "Powers search and indexing. Always needed.".into(),
        size_bytes: embedder_size,
        approximate: true,
        child: false,
        status: Status::InUse,
        blockers: Vec::new(),
        manage: Some(Manage {
            label: "Change under Search → Language".into(),
            tab: "search",
        }),
        note: Some("Stored in a shared model cache; can't be removed here.".into()),
    });

    let total = base + optional_size + ocr_row_weights + embedder_size;
    StorageReport {
        total_bytes: total,
        components,
        // The mods are the store's, not the venv's: `list_storage_components` fills them in, and the map.
        mods: Vec::new(),
        map: None,
        copies_bytes: 0,
    }
}

// ---- removal --------------------------------------------------------------

fn do_remove(app: &AppHandle, id: &str, venv: &Path) -> Result<()> {
    let site = site_packages_dir(venv);
    let present = |p: &str| site.as_ref().map(|s| s.join(p).is_dir()).unwrap_or(false);
    let ocr = present("rapidocr");

    // Re-check the cascade server-side (defence in depth — the UI greys blocked buttons, but never
    // trust the webview for a destructive uninstall).
    if let Some(anchor) = blocker_for(id, ocr) {
        return Err(Error::Other(blocker_label(anchor)));
    }

    let state = app.state::<AppState>();
    let sidecar = &state.sidecar;
    match id {
        "ocr" => sidecar.uninstall_optional_ocr()?,
        "describer" => sidecar.remove_describer()?,
        "voice" => app
            .state::<crate::speech::Speech>()
            .remove_all()
            .map_err(|e| Error::Other(e.to_string()))?,
        // A venv that had OCR before may hold OpenCV under either name. Both own the same `cv2/` folder, so removing only one leaves either
        // nothing reclaimed (a new install) or a dist-info pointing at deleted files (an old one).
        // `pip uninstall -y` skips whichever is absent.
        "opencv-python" => sidecar.pip_uninstall(&["opencv-python-headless", "opencv-python"])?,
        "shapely" => sidecar.pip_uninstall(&["shapely"])?,
        "pyclipper" => sidecar.pip_uninstall(&["pyclipper"])?,
        other => {
            return Err(Error::Other(format!("'{other}' can't be removed here.")));
        }
    }
    Ok(())
}

// ---- commands -------------------------------------------------------------

/// Inventory the large on-device components with their sizes and the dependency cascade. The
/// directory walk runs off the async runtime.
#[tauri::command]
pub async fn list_storage_components(app: AppHandle) -> Result<StorageReport> {
    // One short DB read for everything the store holds (the guard is dropped before any file is
    // touched): the embedder, each mod's database share, and the store id that names its folder.
    let (embedder, mut mods, store_id, draws_map, voice) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // A report that can't list its mods is still a report: the Mods section shows none.
        let mods = read_mod_footprints(&conn).unwrap_or_else(|e| {
            eprintln!("storage: the mods' sizes couldn't be read ({e})");
            Vec::new()
        });
        let store_id = crate::mods::ledger::read_store_id(&conn).ok().flatten();
        let draws_map = crate::mods::tab::listing::installed_asking_for(&conn, "map.tiles")
            .is_ok_and(|mods| !mods.is_empty());
        let voice = {
            use crate::mods::voice::{is_on, Switch};
            [Switch::TextBoxes, Switch::Meetings]
                .into_iter()
                .any(|switch| is_on(&conn, switch).unwrap_or(false))
        };
        (
            db::selected_embedder(&conn)?,
            mods,
            store_id,
            draws_map,
            voice,
        )
    };
    let vault_id = app.state::<AppState>().active_vault_id();
    let data_dir = paths::data_dir(&app)?;
    let venv = paths::venv_dir(&app)?;
    // A marker read and a hash of the small OCR lock: cheap enough to take before the walk.
    let ocr_ready = app.state::<AppState>().sidecar.optional_ocr_ready();
    tauri::async_runtime::spawn_blocking(move || {
        // No store id means no mods folder was ever made for this store: every folder is zero.
        if let Some(layout) = vault_id
            .zip(store_id)
            .and_then(|(v, s)| crate::mods::disk::Layout::new(&data_dir, &v, &s).ok())
        {
            measure_mod_folders(&mut mods, &layout);
        }
        let copies_bytes = crate::file_copies::bytes(&data_dir);
        let mut report = build_report(&venv, &embedder, ocr_ready);
        report.mods = mods;
        let map = app.state::<crate::map_data::Map>();
        report.map = MapStorage::of(
            map.kept_bytes(),
            (map.area_count(), map.area_bytes()),
            map.list_bytes(),
            map.streaming(),
            draws_map,
            map.list_unread(),
        );
        report.total_bytes += report.map.as_ref().map_or(0, |map| map.size_bytes);
        let speech = app.state::<crate::speech::Speech>();
        let models = dir_size(&speech.speakers_dir()) + dir_size(&speech.own_voice_dir());
        let size = dir_size(&speech.dir()) + models;
        let speech = speech_row(size, voice);
        report.total_bytes += speech.as_ref().map_or(0, |row| row.size_bytes);
        report.components.extend(speech);
        let describer = describer_row(app.state::<AppState>().sidecar.describer_size());
        report.total_bytes += describer.as_ref().map_or(0, |row| row.size_bytes);
        report.components.extend(describer);
        report.copies_bytes = copies_bytes;
        report.total_bytes += copies_bytes;
        report
    })
    .await
    .map_err(|e| Error::Other(format!("storage scan task panicked: {e}")))
}

/// Remove a component, enforcing the dependency cascade. Rejects anything not on the allow-list
/// (numpy / venv / embedder).
#[tauri::command]
pub async fn remove_storage_component(app: AppHandle, id: String) -> Result<()> {
    let venv = paths::venv_dir(&app)?;
    let app2 = app.clone();
    let id2 = id.clone();
    tauri::async_runtime::spawn_blocking(move || do_remove(&app2, &id2, &venv))
        .await
        .map_err(|e| Error::Other(format!("storage remove task panicked: {e}")))??;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ocr_cascade_blocks_then_unblocks() {
        // The OCR image libraries wait on rapidocr while it's present...
        assert_eq!(blocker_for("opencv-python", true), Some("ocr"));
        assert_eq!(blocker_for("shapely", true), Some("ocr"));
        assert_eq!(blocker_for("pyclipper", true), Some("ocr"));
        // ...and free up once rapidocr is gone.
        assert_eq!(blocker_for("opencv-python", false), None);
        assert_eq!(blocker_for("shapely", false), None);
        // rapidocr itself is never blocked, and the retired t-SNE rows are no ids here at all.
        assert_eq!(blocker_for("ocr", true), None);
        assert_eq!(blocker_for("scipy", true), None);
    }

    #[test]
    fn the_speech_engine_has_a_row_only_while_it_takes_room() {
        assert!(speech_row(0, true).is_none());
        // Its tab in Settings is hidden while the mod is off, and the row is then the way to remove it.
        assert!(speech_row(7, false).unwrap().manage.is_none());
        let row = speech_row(7, true).unwrap();
        assert!(row.manage.is_some());
        assert!(matches!(row.status, Status::Removable));
        assert_eq!(
            (row.id, row.size_bytes, row.approximate),
            ("voice", 7, false)
        );
    }

    #[test]
    fn ocr_on_disk_but_not_working_offers_install() {
        let row = |present, ready| ocr_row(present, ready, 7);
        assert!(matches!(row(true, true).status, Status::Removable));
        // The stale copy a failed reinstall leaves: Install AND Remove, sized as what is really on
        // disk. Not plain Installable, which would leave it (and the libraries it blocks) with no
        // way off the disk short of downloading it all again.
        let stale = row(true, false);
        assert!(matches!(stale.status, Status::Stale));
        assert_eq!((stale.size_bytes, stale.approximate), (7, false));
        let absent = row(false, false);
        assert!(matches!(absent.status, Status::Installable));
        assert_eq!(
            (absent.size_bytes, absent.approximate),
            (OCR_INSTALL_ESTIMATE_BYTES, true)
        );
    }

    /// The whole report on a venv holding every optional library: each row measures its own
    /// packages, the document engine is what is left of the venv, the cascade blocks each library
    /// under the feature that needs it, and the total counts the venv once plus the embedder's
    /// estimate.
    #[test]
    fn the_report_measures_each_component_once() {
        let dir = tempfile::tempdir().unwrap();
        let venv = dir.path().join("runtime").join("venv");
        let site = if cfg!(windows) {
            venv.join("Lib").join("site-packages")
        } else {
            venv.join("lib").join("python3.12").join("site-packages")
        };
        let put = |path: PathBuf, bytes: usize| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, vec![0u8; bytes]).unwrap();
        };
        put(venv.join("pyvenv.cfg"), 5);
        put(site.join("fastembed").join("__init__.py"), 1000);
        put(site.join("rapidocr").join("__init__.py"), 80);
        put(site.join("cv2").join("__init__.py"), 160);
        put(site.join("shapely").join("__init__.py"), 320);
        // pyclipper installs a single extension module and no import dir, so its dist-info is
        // what says it is there.
        put(site.join("pyclipper-1.3.0.dist-info").join("RECORD"), 640);
        // The OCR models, outside the venv, beside the search model's (which the estimate covers).
        let models = dir.path().join("runtime").join("models");
        put(
            models.join("rapidocr").join("PP-OCRv6_det_small.onnx"),
            1280,
        );
        put(models.join("fastembed").join("model.onnx"), 2560);

        let embedder = crate::registry::active_embedder();
        let estimate = embedder_estimate_bytes(embedder.id);
        assert!(estimate > 0, "the default embedder has an estimate");
        let report = build_report(&venv, &embedder, true);

        let ids: Vec<&str> = report.components.iter().map(|c| c.id).collect();
        assert_eq!(
            ids,
            [
                "venv",
                "ocr",
                "opencv-python",
                "shapely",
                "pyclipper",
                "embedder"
            ]
        );
        let row = |id: &str| report.components.iter().find(|c| c.id == id).unwrap();
        let blocked_by = |id: &str| {
            let c = row(id);
            assert!(matches!(c.status, Status::Blocked), "{id} is not blocked");
            c.blockers.iter().map(|b| b.anchor).collect::<Vec<_>>()
        };

        assert_eq!(
            row("venv").size_bytes,
            1005,
            "the base alone: pyvenv.cfg and fastembed"
        );
        assert!(matches!(row("venv").status, Status::Required));
        assert_eq!(
            row("ocr").size_bytes,
            80 + 1280,
            "its packages and the models its removal deletes"
        );
        assert!(matches!(row("ocr").status, Status::Removable));
        assert_eq!(row("opencv-python").size_bytes, 160);
        assert_eq!(blocked_by("opencv-python"), ["ocr"]);
        assert_eq!(row("shapely").size_bytes, 320);
        assert_eq!(blocked_by("shapely"), ["ocr"]);
        assert_eq!(row("pyclipper").size_bytes, 640);
        assert_eq!(blocked_by("pyclipper"), ["ocr"]);
        let model = row("embedder");
        assert_eq!((model.size_bytes, model.approximate), (estimate, true));
        assert!(matches!(model.status, Status::InUse));

        // The rows split the venv between them, so the total is the venv once, the OCR models
        // once, and the embedder's estimate once.
        assert_eq!(dir_size(&venv), 1005 + 80 + 160 + 320 + 640);
        assert_eq!(report.total_bytes, dir_size(&venv) + 1280 + estimate);
    }

    /// The enhanced layout's libraries (openTSNE, scikit-learn, scipy) have no Storage rows any more.
    /// On a computer that still holds them (until the next launch's clean-up, `retire_tsne`) they
    /// are counted on the Document engine row, so the total still tells the truth about the disk.
    #[test]
    fn the_retired_tsne_libraries_have_no_row_and_count_as_the_document_engine() {
        let dir = tempfile::tempdir().unwrap();
        let venv = dir.path().join("runtime").join("venv");
        let site = if cfg!(windows) {
            venv.join("Lib").join("site-packages")
        } else {
            venv.join("lib").join("python3.12").join("site-packages")
        };
        let put = |path: PathBuf, bytes: usize| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, vec![0u8; bytes]).unwrap();
        };
        put(venv.join("pyvenv.cfg"), 5);
        put(site.join("openTSNE").join("__init__.py"), 10);
        put(site.join("sklearn").join("__init__.py"), 20);
        put(site.join("scipy").join("__init__.py"), 40);
        let embedder = crate::registry::active_embedder();
        let report = build_report(&venv, &embedder, false);
        let ids: Vec<&str> = report.components.iter().map(|c| c.id).collect();
        assert_eq!(ids, ["venv", "ocr", "embedder"]);
        assert_eq!(report.components[0].size_bytes, 5 + 10 + 20 + 40);
    }

    /// OCR models an older removal left behind (no rapidocr in the venv) are counted on the
    /// Document engine row rather than on none; a link in their place is not counted at all.
    #[cfg(unix)]
    #[test]
    fn leftover_ocr_models_stay_counted_and_a_linked_folder_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let venv = dir.path().join("runtime").join("venv");
        let put = |path: PathBuf, bytes: usize| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, vec![0u8; bytes]).unwrap();
        };
        put(venv.join("pyvenv.cfg"), 5);
        let models = dir.path().join("runtime").join("models");
        put(
            models.join("rapidocr").join("PP-OCRv6_det_small.onnx"),
            1280,
        );
        let embedder = crate::registry::active_embedder();
        let estimate = embedder_estimate_bytes(embedder.id);

        let report = build_report(&venv, &embedder, false);
        let row = |report: &StorageReport, id: &str| {
            report
                .components
                .iter()
                .find(|c| c.id == id)
                .map(|c| c.size_bytes)
                .unwrap()
        };
        assert_eq!(row(&report, "venv"), 5 + 1280);
        assert_eq!(row(&report, "ocr"), OCR_INSTALL_ESTIMATE_BYTES);
        assert_eq!(report.total_bytes, 5 + 1280 + estimate);

        let elsewhere = dir.path().join("elsewhere");
        put(elsewhere.join("PP-OCRv6_det_small.onnx"), 1280);
        std::fs::remove_dir_all(models.join("rapidocr")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, models.join("rapidocr")).unwrap();
        let report = build_report(&venv, &embedder, false);
        assert_eq!(row(&report, "venv"), 5);
        assert_eq!(report.total_bytes, 5 + estimate);
    }

    /// A store with mods that stored values, and the folders under the real layout they would have.
    #[test]
    fn the_report_lists_each_mods_folder_and_database_share() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap();
        let sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        for (id, from) in [
            ("atlas.board", "catalogue"),
            ("friend.tool", "file"),
            ("dev.sandbox", "folder"),
        ] {
            conn.execute(
                "INSERT INTO mods(id, name, version, tier, author, source_repo, source_commit, \
                                  signed, install_id, installed_from, package_sha256, manifest, files) \
                 VALUES (?1, ?2, '1.2.3', 'first', 'a', 'r', 'c', 1, '0123456789abcdef', ?3, ?4, \
                         '{}', '[]')",
                rusqlite::params![
                    id,
                    format!("{id} name"),
                    from,
                    (from != "folder").then_some(sha)
                ],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash) VALUES ('d.md', 'h')",
            [],
        )
        .unwrap();
        let doc = conn.last_insert_rowid();
        // 5 + 4 bytes in kv ("é" is two bytes: bytes are counted, not characters), 7 in doc data.
        for (key, value, class) in [("a", "12345", "content"), ("b", "ab\u{e9}", "cache")] {
            conn.execute(
                "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.board', ?1, ?3, ?2)",
                rusqlite::params![key, value, class],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO mod_doc_data(mod_id, document_id, key, value) \
             VALUES ('atlas.board', ?1, 'k', '1234567')",
            [doc],
        )
        .unwrap();

        let mut mods = read_mod_footprints(&conn).unwrap();
        let shares: Vec<(&str, u64)> = mods.iter().map(|m| (m.id.as_str(), m.data_bytes)).collect();
        assert_eq!(
            shares,
            [
                ("atlas.board", 5 + 4 + 7),
                ("dev.sandbox", 0),
                ("friend.tool", 0)
            ]
        );

        // The folders: two versions of one mod under <data>/mods/<vault>/<store>/<id>, another
        // store's folder of the same mod (not this store's), and a mod with no folder at all.
        let layout =
            crate::mods::disk::Layout::new(dir.path(), "vault-one", "0123456789abcdef").unwrap();
        let board = layout.mod_dir(&crate::mods::ids::ModId::parse("atlas.board").unwrap());
        for (v, bytes) in [("1.0.0", 100usize), ("1.2.3", 250)] {
            std::fs::create_dir_all(board.join(v).join("app")).unwrap();
            std::fs::write(board.join(v).join("app").join("main.js"), vec![0u8; bytes]).unwrap();
        }
        std::fs::write(board.join("1.2.3").join("manifest.json"), vec![0u8; 50]).unwrap();
        let other = dir
            .path()
            .join("mods")
            .join("vault-one")
            .join("fedcba9876543210");
        std::fs::create_dir_all(other.join("atlas.board")).unwrap();
        std::fs::write(other.join("atlas.board").join("x"), vec![0u8; 9999]).unwrap();
        let tool = layout.mod_dir(&crate::mods::ids::ModId::parse("friend.tool").unwrap());
        std::fs::create_dir_all(&tool).unwrap();
        std::fs::write(tool.join("f"), vec![0u8; 7]).unwrap();

        measure_mod_folders(&mut mods, &layout);
        let folders: Vec<(&str, u64)> = mods
            .iter()
            .map(|m| (m.id.as_str(), m.folder_bytes))
            .collect();
        assert_eq!(
            folders,
            [("atlas.board", 400), ("dev.sandbox", 0), ("friend.tool", 7)],
            "this store's folders only; a folder-installed test mod has none"
        );
        // The wire shape the TS type mirrors.
        let json = serde_json::to_value(&mods[0]).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"id": "atlas.board", "name": "atlas.board name", "version": "1.2.3",
                               "folder_bytes": 400, "data_bytes": 16})
        );
    }

    #[test]
    fn the_map_has_a_row_only_for_whoever_has_to_do_with_it() {
        assert_eq!(MapStorage::of(0, (0, 0), 0, false, false, false), None);
        assert!(MapStorage::of(0, (0, 0), 0, false, false, true).is_some());
        for (kept, areas, lists, streaming, drawn) in [
            (1, (0, 0), 0, false, false),
            (2, (3, 40), 500, false, false),
            (0, (0, 0), 500, false, false),
            // An area on a drive that isn't there: it takes up nothing, and there is something to say.
            (0, (1, 0), 0, false, false),
            // What is left of areas that no list has any more.
            (0, (0, 40), 0, false, false),
            (0, (0, 0), 0, true, false),
            (0, (0, 0), 0, false, true),
        ] {
            let row = MapStorage::of(kept, areas, lists, streaming, drawn, false).unwrap();
            // The wire shape the TS type mirrors.
            assert_eq!(
                serde_json::to_value(row).unwrap(),
                serde_json::json!({
                    "size_bytes": kept + areas.1 + lists,
                    "areas": areas.0,
                    "area_bytes": areas.1,
                    "list_bytes": lists,
                    "streaming": streaming,
                    "drawn": drawn,
                })
            );
        }
    }

    #[test]
    fn a_store_with_no_mods_reports_none() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), &"cd".repeat(32)).unwrap();
        assert!(read_mod_footprints(&conn).unwrap().is_empty());
    }

    #[test]
    fn match_pat_handles_globs_and_exact() {
        assert!(match_pat("pi_heif.libs", "pi_heif*"));
        assert!(match_pat("shapely", "shapely"));
        assert!(!match_pat("shapelyx", "shapely"));
        assert!(match_pat("pyclipper-1.3.0.dist-info", "pyclipper*"));
        assert!(match_pat(
            "opencv_python-4.10.0.84.dist-info",
            "opencv_python*"
        ));
    }
}
