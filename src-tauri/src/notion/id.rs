// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Notion calls a page, a database or a block: 32 hexadecimal digits, with or without dashes.
//!
//! An id comes out of somebody's page and goes into an address PM asks, so it is only ever this type: what
//! isn't 32 digits is no id, and can't lead a question anywhere else.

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

    /// The page that one of Notion's own addresses names: `/<id>` as it links inside a workspace, or the whole
    /// address of a page, with its title in front of the id.
    pub fn in_address(address: &str) -> Option<PageId> {
        let path = if address.starts_with('/') && !address.starts_with("//") {
            address.split(['?', '#']).next()?.to_string()
        } else {
            let url = reqwest::Url::parse(address).ok()?;
            let host = url.host_str()?;
            let notions = ["notion.so", "notion.com", "notion.site"]
                .iter()
                .any(|own| host == *own || host.ends_with(&format!(".{own}")));
            if url.scheme() != "https" || !notions {
                return None;
            }
            url.path().to_string()
        };
        let last = path.trim_end_matches('/').rsplit('/').next()?;
        PageId::read(last).or_else(|| PageId::read(last.rsplit('-').next()?))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The page at Notion, for a link to one that PM doesn't have.
    pub fn at_notion(&self) -> String {
        format!("https://www.notion.so/{}", self.0)
    }
}

impl std::fmt::Display for PageId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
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
            "../users",
            &ID[1..],
            &format!("{ID}0"),
            &format!("{}/", &ID[1..]),
        ] {
            assert_eq!(PageId::read(no), None, "{no}");
        }
    }

    #[test]
    fn a_page_is_known_by_its_address() {
        let id = PageId::read(ID).unwrap();
        for address in [
            format!("/{ID}"),
            format!("/{ID}?pvs=4#abc"),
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
            format!("//example.com/{ID}"),
            "https://www.notion.so/help".to_string(),
        ] {
            assert_eq!(PageId::in_address(&address), None, "{address}");
        }
    }
}
