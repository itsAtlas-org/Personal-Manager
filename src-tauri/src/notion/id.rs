// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Notion calls a page: 32 hexadecimal digits, with or without dashes. In an export they stand behind the
//! page's title in the name of its file.

use uuid::Uuid;

/// The space PM's names for pages of Notion are made in. Never another one: it is how a page is known again.
const PAGES: Uuid = Uuid::from_u128(0x6f1c_2d0e_58a7_4b93_9c41_d27e_b06a_1728);

#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
pub struct PageId(String);

impl PageId {
    pub fn read(text: &str) -> Option<PageId> {
        let id: String = text
            .chars()
            .filter(|c| *c != '-')
            .collect::<String>()
            .to_ascii_lowercase();
        (id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())).then_some(PageId(id))
    }

    /// The id at the end of a file's or a folder's name, and the title in front of it: `Packing 0123….html`.
    pub fn in_name(name: &str) -> Option<(&str, PageId)> {
        let stem = ["html", "csv", "md"]
            .iter()
            .find_map(|end| name.strip_suffix(end)?.strip_suffix('.'))
            .unwrap_or(name);
        let stem = stem.strip_suffix("_all").unwrap_or(stem);
        let at = stem.len().checked_sub(32)?;
        if !stem.is_char_boundary(at) {
            return None;
        }
        let (title, id) = stem.split_at(at);
        let title = title.trim_end_matches([' ', '-', '_']);
        Some((title, PageId::read(id)?))
    }

    /// The page that one of Notion's own addresses names, with its title in front of the id or without.
    pub fn in_address(address: &str) -> Option<PageId> {
        let url = reqwest::Url::parse(address).ok()?;
        let host = url.host_str()?;
        let notions = ["notion.so", "notion.com", "notion.site"]
            .iter()
            .any(|own| host == *own || host.ends_with(&format!(".{own}")));
        if url.scheme() != "https" || !notions {
            return None;
        }
        let last = url.path().trim_end_matches('/').rsplit('/').next()?;
        PageId::read(last).or_else(|| PageId::read(last.rsplit('-').next()?))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The name of the document that a page is in PM, and of its further parts where it is too long for one. `page`
/// is its id, or its place in the export where it has none.
pub fn document_of(page: &str, part: usize) -> Uuid {
    let name = match part {
        0 | 1 => page.to_string(),
        part => format!("{page}#{part}"),
    };
    Uuid::new_v5(&PAGES, name.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn an_id_is_32_digits_and_nothing_else() {
        let dashed = "01234567-89AB-cdef-0123-456789abcdef";
        assert_eq!(PageId::read(dashed).unwrap().as_str(), ID);
        for no in [
            "",
            "me",
            &ID[1..],
            &format!("{ID}0"),
            &format!("{}/", &ID[1..]),
        ] {
            assert_eq!(PageId::read(no), None, "{no}");
        }
    }

    #[test]
    fn a_page_is_known_by_the_name_of_its_file() {
        let id = PageId::read(ID).unwrap();
        for (name, title) in [
            (format!("Packing list {ID}.html"), "Packing list"),
            (format!("Gear {ID}_all.csv"), "Gear"),
            (format!("Reisen für später {ID}"), "Reisen für später"),
            (format!("{ID}.html"), ""),
        ] {
            assert_eq!(PageId::in_name(&name), Some((title, id.clone())), "{name}");
        }
        for name in [
            "Packing list.html",
            "index.html",
            "a.png",
            "你好你好你好你好你好你好你好.html",
        ] {
            assert_eq!(PageId::in_name(name), None, "{name}");
        }
    }

    #[test]
    fn a_page_is_known_by_its_address() {
        let id = PageId::read(ID).unwrap();
        for address in [
            format!("https://www.notion.so/{ID}"),
            format!("https://www.notion.so/somewhere/Packing-list-{ID}?pvs=4"),
            format!("https://app.notion.com/p/{ID}"),
            format!("https://somewhere.notion.site/Packing-{ID}"),
        ] {
            assert_eq!(PageId::in_address(&address), Some(id.clone()), "{address}");
        }
        for address in [
            format!("https://example.com/{ID}"),
            format!("https://notion.so.example.com/{ID}"),
            format!("Packing {ID}.html"),
            "https://www.notion.so/help".to_string(),
        ] {
            assert_eq!(PageId::in_address(&address), None, "{address}");
        }
    }

    /// Documents are in people's vaults under these names: another one would bring every page a second time.
    #[test]
    fn a_page_has_the_same_document_for_ever() {
        assert_eq!(
            document_of(ID, 1).to_string(),
            "cc77c8dc-e839-55e7-bd93-ad19f417ed88"
        );
        assert_ne!(document_of(ID, 1), document_of(ID, 2));
    }
}
