// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

#[test]
fn a_file_is_shown_by_its_name_and_then_by_its_type() {
    assert_eq!(shown_ext("Plan.DOCX", "").as_deref(), Some("docx"));
    // A Drive file can be called anything.
    assert_eq!(shown_ext("Plan", "application/pdf").as_deref(), Some("pdf"));
    assert_eq!(
        shown_ext("v1.2 final", "application/pdf").as_deref(),
        Some("pdf")
    );
    assert_eq!(shown_ext("notes.txt", "text/plain"), None);
    assert_eq!(shown_ext("setup.exe", "application/octet-stream"), None);
}

#[test]
fn an_import_is_shown_only_while_its_file_is_the_one_that_was_added() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("Plan.pdf");
    std::fs::write(&file, b"twelve bytes").unwrap();
    let stored = file.to_string_lossy().to_string();
    assert!(imported_from(&stored, Some(12)).is_some());
    std::fs::write(&file, b"changed since then").unwrap();
    assert!(imported_from(&stored, Some(12)).is_none());
    assert!(imported_from(&stored, None).is_none());
    std::fs::remove_file(&file).unwrap();
    assert!(imported_from(&stored, Some(12)).is_none());
}

#[test]
fn a_kind_pm_does_not_show_is_never_read_from_disk() {
    let dir = tempfile::tempdir().unwrap();
    let secret = dir.path().join("id_rsa");
    std::fs::write(&secret, b"a key").unwrap();
    assert!(on_disk(&secret.to_string_lossy()).is_none());
    assert!(on_disk("relative.pdf").is_none());
    assert!(on_disk(&dir.path().to_string_lossy()).is_none());
    // A link in the place of a document leads to what it leads to.
    #[cfg(unix)]
    {
        let link = dir.path().join("Plan.pdf");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        assert!(on_disk(&link.to_string_lossy()).is_none());
    }
}

#[test]
fn the_pages_of_a_pdf_are_only_for_the_document_and_the_vault_it_was_opened_in() {
    let shown = ShownPdf::default();
    let pdf = |doc_id| OnScreen {
        doc_id,
        epoch: 1,
        file: Original::Fetched(b"%PDF".to_vec(), "pdf".into()),
    };
    let turn = shown.forget();
    shown.set(turn, pdf(7));
    assert!(shown.get(7, 1).is_some());
    assert!(shown.get(8, 1).is_none());
    assert!(shown.get(7, 2).is_none());
    let next = shown.forget();
    assert!(shown.get(7, 1).is_none());
    // One that arrives after the reader went on.
    shown.set(next, pdf(8));
    shown.set(turn, pdf(7));
    assert!(shown.get(8, 1).is_some());
}

#[test]
fn a_fetched_file_is_gone_from_the_disk_once_it_is_read() {
    let file = Original::Fetched(b"a,b".to_vec(), "csv".into());
    let mut seen = PathBuf::new();
    with_path(&file, |path, ext| {
        assert_eq!(ext, "csv");
        assert_eq!(std::fs::read(path).unwrap(), b"a,b");
        seen = path.to_path_buf();
        Ok(())
    })
    .unwrap();
    assert!(!seen.exists());
    // Also when reading it fails.
    let failed: Result<()> = with_path(&file, |path, _| {
        seen = path.to_path_buf();
        Err(Error::Other("no".into()))
    });
    assert!(failed.is_err());
    assert!(!seen.exists());
}
