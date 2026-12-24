// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Hrefs, and the one rule for where an Apple password may go.
//!
//! A server names things by href: an absolute URL, a path, or (rarely) a scheme-relative form, and
//! iCloud mixes them: the address-book home is named on one host while its cards are served from
//! another (`pNN-` hosts). Two rules keep that from becoming a way to send the password elsewhere:
//!
//! - **Credentials go only to https on port 443 at `icloud.com` or a subdomain of it** ([`credentials_allowed`]),
//!   checked on every request and every redirect hop. A host outside the rule is refused outright,
//!   not followed without credentials: there is nothing there PM wants.
//! - **An item's href is reduced to a path on the host that listed it** ([`path_on`]), so a listing
//!   can't steer a read to some other host, whatever it says.

use reqwest::Url;

/// Whether the account's credentials may be sent to `url`: https, port 443, no user info in the
/// URL, and a host that is `icloud.com` or ends in `.icloud.com` (so `icloud.com.example.org` and
/// `evilicloud.com` are out).
pub fn credentials_allowed(url: &Url) -> bool {
    if url.scheme() != "https" || url.port_or_known_default() != Some(443) {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    // `Url` lowercases a domain host and strips a trailing dot never; a dotted trailing root is
    // refused by the suffix test below, which is the safe side.
    host == "icloud.com" || host.ends_with(".icloud.com")
}

/// The URL an href names, resolved against `issuer`, if credentials may go there. Used for the few
/// hrefs whose host matters (the principal and the address-book home, which iCloud serves from a
/// host of its own); an item's href goes through [`path_on`] instead.
pub fn resolve(issuer: &Url, href: &str) -> Option<Url> {
    let mut url = issuer.join(href.trim()).ok()?;
    url.set_fragment(None);
    credentials_allowed(&url).then_some(url)
}

/// An href reduced to its absolute path, refusing one whose host is outside the rule. The path is
/// what a request to the host that issued the href should use; the href's own host is dropped.
pub fn path_on(issuer: &Url, href: &str) -> Option<String> {
    let url = resolve(issuer, href)?;
    Some(url.path().to_string())
}

/// `issuer`'s host with `path` as the path (and nothing else): the URL for a request to an item.
/// `None` for a path that doesn't start with `/` or that carries a query or fragment.
pub fn url_on(issuer: &Url, path: &str) -> Option<Url> {
    if !path.starts_with('/') || path.contains(['?', '#']) {
        return None;
    }
    let mut url = issuer.clone();
    url.set_query(None);
    url.set_fragment(None);
    url.set_path(path);
    Some(url)
}

/// The same path with every `%40` written `@`, or `None` when it has none. iCloud names some cards
/// by an address (`name@example.org.vcf`) and may list one form and serve the other, so a request that
/// fails on one is tried once on the other (Evolution does the same).
pub fn at_sign_form(path: &str) -> Option<String> {
    let lower = path.to_ascii_lowercase();
    lower.contains("%40").then(|| {
        // Replace on the original, so the rest of the path keeps its case.
        let mut out = String::with_capacity(path.len());
        let mut i = 0;
        while i < path.len() {
            if lower[i..].starts_with("%40") {
                out.push('@');
                i += 3;
            } else {
                let c = path[i..].chars().next().unwrap_or_default();
                out.push(c);
                i += c.len_utf8().max(1);
            }
        }
        out
    })
}

/// A path as items are compared: the `%40` and `@` forms alike, no trailing `/`. Two paths for one
/// item compare equal; nothing else does.
pub fn comparable(path: &str) -> String {
    let at = at_sign_form(path).unwrap_or_else(|| path.to_string());
    at.trim_end_matches('/').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn credentials_go_only_to_icloud_over_https_443() {
        for ok in [
            "https://contacts.icloud.com/",
            "https://p12-contacts.icloud.com:443/1/carddavhome/",
            "https://icloud.com/",
            "https://P12-CONTACTS.ICLOUD.COM/",
        ] {
            assert!(credentials_allowed(&url(ok)), "{ok}");
        }
        for refused in [
            "http://contacts.icloud.com/",
            "https://contacts.icloud.com:8443/",
            "https://icloud.com.example.org/",
            "https://evilicloud.com/",
            "https://xicloud.com/",
            "https://example.org/contacts.icloud.com",
            "https://me@contacts.icloud.com/",
            "https://me:pw@contacts.icloud.com/",
            "https://icloud.com.cn/",
            "https://127.0.0.1/",
            "ftp://contacts.icloud.com/",
        ] {
            assert!(!credentials_allowed(&url(refused)), "{refused}");
        }
    }

    #[test]
    fn an_href_becomes_a_path_on_the_host_that_issued_it() {
        let issuer = url("https://p12-contacts.icloud.com:443/1/carddavhome/card/");
        for (href, want) in [
            ("/1/carddavhome/card/a.vcf", "/1/carddavhome/card/a.vcf"),
            ("a.vcf", "/1/carddavhome/card/a.vcf"),
            (
                "https://p99-contacts.icloud.com:443/1/carddavhome/card/b.vcf",
                "/1/carddavhome/card/b.vcf",
            ),
            (" /1/carddavhome/card/c.vcf ", "/1/carddavhome/card/c.vcf"),
            ("//contacts.icloud.com/1/x", "/1/x"),
            (
                "/1/carddavhome/card/d%40example.org.vcf",
                "/1/carddavhome/card/d%40example.org.vcf",
            ),
        ] {
            assert_eq!(path_on(&issuer, href).as_deref(), Some(want), "{href}");
        }
    }

    #[test]
    fn an_href_to_another_host_or_a_plain_one_is_refused() {
        let issuer = url("https://contacts.icloud.com/");
        for href in [
            "https://example.org/1/card/a.vcf",
            "http://contacts.icloud.com/1/card/a.vcf",
            "//example.org/x",
            "https://contacts.icloud.com:8443/x",
        ] {
            assert_eq!(path_on(&issuer, href), None, "{href}");
            assert!(resolve(&issuer, href).is_none(), "{href}");
        }
    }

    #[test]
    fn a_path_is_put_on_a_host_and_nothing_else_comes_with_it() {
        let issuer = url("https://p1-contacts.icloud.com/1/carddavhome/card/?a=b#c");
        let at = url_on(&issuer, "/1/carddavhome/card/x.vcf").unwrap();
        assert_eq!(
            at.as_str(),
            "https://p1-contacts.icloud.com/1/carddavhome/card/x.vcf"
        );
        assert!(url_on(&issuer, "relative").is_none());
        assert!(url_on(&issuer, "/x?y=1").is_none());
    }

    #[test]
    fn the_at_sign_form_swaps_only_the_encoded_at() {
        assert_eq!(
            at_sign_form("/1/card/A%40Example.org.vcf").as_deref(),
            Some("/1/card/A@Example.org.vcf")
        );
        assert_eq!(
            at_sign_form("/1/card/a%40b%40c.vcf").as_deref(),
            Some("/1/card/a@b@c.vcf")
        );
        assert_eq!(at_sign_form("/1/card/plain.vcf"), None);
        assert_eq!(at_sign_form("/1/card/a@b.vcf"), None);
        // Other escapes and a multi-byte name survive as they were.
        assert_eq!(
            at_sign_form("/1/card/%C3%A9%40x.vcf").as_deref(),
            Some("/1/card/%C3%A9@x.vcf")
        );
        assert_eq!(at_sign_form("/é/%40").as_deref(), Some("/é/@"));
    }

    #[test]
    fn the_two_forms_of_a_path_compare_equal() {
        assert_eq!(
            comparable("/1/card/a%40b.vcf"),
            comparable("/1/card/a@b.vcf")
        );
        assert_eq!(comparable("/1/card/"), comparable("/1/card"));
        assert_ne!(comparable("/1/card/a.vcf"), comparable("/1/card/b.vcf"));
    }
}
