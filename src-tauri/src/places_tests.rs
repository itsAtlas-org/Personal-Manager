// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The address search, offline: the parser over canned replies, the request's rules over a scripted
//! network edge, and the service address's rules. The two canned replies are what Photon returned
//! for two public landmarks, trimmed.

use super::*;
use crate::mods::netfetch::fake::{reply, ScriptedHops};

/// "10 Downing Street London": one match (a building).
const DOWNING: &str = r#"{"features":[{"type":"Feature","properties":{"osm_type":"R","osm_id":1879842,
"osm_key":"office","osm_value":"government","type":"house","housenumber":"10","name":"10 Downing Street",
"street":"Downing Street","locality":"Westminster","district":"Covent Garden","city":"London",
"state":"England","country":"United Kingdom","postcode":"SW1A 2AA","countrycode":"GB",
"extent":[-0.1277991,51.5036913,-0.1273088,51.5033074]},
"geometry":{"type":"Point","coordinates":[-0.1276965,51.5034878]}}],"type":"FeatureCollection"}"#;

/// "Unter den Linden 77 Berlin": a hotel and two restaurants at one number.
const LINDEN: &str = r#"{"features":[
{"type":"Feature","properties":{"osm_type":"R","osm_key":"tourism","osm_value":"hotel","type":"house",
"housenumber":"77","name":"Adlon Kempinski","street":"Unter den Linden","locality":"Friedrich-Wilhelm-Stadt",
"district":"Mitte","city":"Berlin","country":"Germany","postcode":"10117","countrycode":"DE"},
"geometry":{"type":"Point","coordinates":[13.3800699,52.5155757]}},
{"type":"Feature","properties":{"osm_type":"N","osm_key":"amenity","osm_value":"restaurant","type":"house",
"housenumber":"77","name":"Lorenz Adlon Esszimer","street":"Unter den Linden","city":"Berlin",
"country":"Germany","postcode":"10117","countrycode":"DE"},
"geometry":{"type":"Point","coordinates":[13.3799024,52.5159555]}}]}"#;

const WEB: &str = "93.184.216.34";

fn net() -> ScriptedHops {
    let net = ScriptedHops::new();
    net.dns("photon.komoot.io", &[WEB]);
    net
}

#[test]
fn a_real_reply_parses_into_matches_with_their_position_and_precision() {
    let found = parse(DOWNING.as_bytes()).unwrap();
    assert_eq!(found.len(), 1);
    let p = &found[0];
    assert_eq!(p.name, "10 Downing Street");
    assert_eq!(
        (p.street.as_str(), p.housenumber.as_str()),
        ("Downing Street", "10")
    );
    assert_eq!(
        (p.city.as_str(), p.postcode.as_str()),
        ("London", "SW1A 2AA")
    );
    assert_eq!(p.countrycode, "GB");
    // GeoJSON is [lon, lat].
    assert_eq!((p.lon, p.lat), (-0.1276965, 51.5034878));
    assert_eq!(precision_of(p), "building");
    let berlin = parse(LINDEN.as_bytes()).unwrap();
    assert_eq!(berlin.len(), 2);
    assert_eq!(berlin[0].name, "Adlon Kempinski");
}

#[test]
fn the_dropdown_line_is_the_name_and_street_and_the_second_is_town_region_country() {
    let p = &parse(LINDEN.as_bytes()).unwrap()[0];
    let title = title_of(p, "Unter den Linden 77");
    assert_eq!(title, "Adlon Kempinski, Unter den Linden 77");
    assert_eq!(subtitle_of(p, &title), "Berlin, Germany");
    // A name that is the address itself isn't said twice.
    let d = &parse(DOWNING.as_bytes()).unwrap()[0];
    let title = title_of(d, "10 Downing Street");
    assert_eq!(title, "10 Downing Street");
    assert_eq!(subtitle_of(d, &title), "London, England, United Kingdom");
    // A street result is named by its street alone.
    let mut road = d.clone();
    road.name = "Downing Street".into();
    assert_eq!(title_of(&road, "10 Downing Street"), "10 Downing Street");
}

fn feature(props: &str, lon: &str, lat: &str) -> String {
    format!(
        r#"{{"type":"Feature","properties":{props},"geometry":{{"type":"Point","coordinates":[{lon},{lat}]}}}}"#
    )
}

fn collection(features: &[String]) -> Vec<u8> {
    format!(r#"{{"features":[{}]}}"#, features.join(",")).into_bytes()
}

#[test]
fn a_city_and_a_county_of_the_same_name_say_which_is_which() {
    let body = collection(&[
        feature(
            r#"{"type":"city","name":"Lisbon","state":"Lisbon","country":"Portugal","countrycode":"PT"}"#,
            "-9.1",
            "38.7",
        ),
        feature(
            r#"{"type":"county","name":"Lisbon","state":"Lisbon","country":"Portugal","countrycode":"PT"}"#,
            "-9.2",
            "38.8",
        ),
    ]);
    let found = parse(&body).unwrap();
    assert_eq!(precision_of(&found[0]), "city");
    assert_eq!(precision_of(&found[1]), "region");
    assert_eq!(
        subtitle_of(&found[0], &title_of(&found[0], "")),
        "Town · Portugal"
    );
    assert_eq!(
        subtitle_of(&found[1], &title_of(&found[1], "")),
        "Region · Portugal"
    );
    // A garden or a square is as exact as a town on the map, and isn't called one.
    let body = collection(&[feature(
        r#"{"type":"locality","name":"Example Garden","city":"London","countrycode":"GB"}"#,
        "-0.1",
        "51.5",
    )]);
    let garden = &parse(&body).unwrap()[0];
    assert_eq!(precision_of(garden), "city");
    assert_eq!(subtitle_of(garden, "Example Garden"), "London");
}

#[test]
fn precision_follows_photons_type_and_for_other_what_the_match_carries() {
    let of = |kind: &str, extra: &str| {
        let body = collection(&[feature(
            &format!(r#"{{"type":"{kind}","name":"X","countrycode":"GB"{extra}}}"#),
            "0",
            "0",
        )]);
        precision_of(&parse(&body).unwrap()[0])
    };
    assert_eq!(of("house", ""), "building");
    assert_eq!(of("street", ""), "street");
    assert_eq!(of("city", ""), "city");
    assert_eq!(of("district", ""), "city");
    assert_eq!(of("locality", ""), "city");
    assert_eq!(of("county", ""), "region");
    assert_eq!(of("state", ""), "region");
    assert_eq!(of("country", ""), "country");
    assert_eq!(of("other", r#","osm_value":"postcode""#), "postcode");
    assert_eq!(of("other", r#","housenumber":"4""#), "building");
    assert_eq!(of("other", r#","street":"High Street""#), "street");
    assert_eq!(of("other", r#","city":"Leeds""#), "city");
    assert_eq!(of("other", r#","state":"England""#), "region");
    assert_eq!(of("other", ""), "country");
    // A type PM doesn't know is read as other.
    assert_eq!(of("galaxy", r#","street":"High Street""#), "street");
}

#[test]
fn at_most_six_matches_and_a_feature_with_no_usable_position_or_nothing_to_show_is_skipped() {
    let ok = |n: usize| {
        feature(
            &format!(r#"{{"type":"city","name":"Town {n}","countrycode":"GB"}}"#),
            "1",
            "2",
        )
    };
    let mut features: Vec<String> = (0..9).map(ok).collect();
    features.insert(
        0,
        feature(r#"{"type":"city","name":"Off the planet"}"#, "0", "95"),
    );
    features.insert(
        0,
        feature(r#"{"type":"city","name":"No such place"}"#, "181", "0"),
    );
    features.insert(
        0,
        r#"{"type":"Feature","properties":{"name":"No geometry"}}"#.to_string(),
    );
    features.insert(0, feature(r#"{"type":"city"}"#, "1", "2"));
    features.insert(0, "42".to_string());
    let found = parse(&collection(&features)).unwrap();
    assert_eq!(found.len(), MAX_MATCHES);
    assert_eq!(found[0].name, "Town 0");
}

#[test]
fn what_isnt_a_feature_collection_is_unreadable_and_an_empty_one_is_no_matches() {
    for body in [
        &b""[..],
        b"not json",
        b"[]",
        b"{}",
        br#"{"features":"nope"}"#,
        br#"{"error":"busy"}"#,
    ] {
        assert_eq!(parse(body), Err(SearchError::Unreadable), "{body:?}");
    }
    assert_eq!(parse(br#"{"features":[]}"#), Ok(Vec::new()));
}

#[test]
fn every_string_is_clipped_and_cleaned_and_a_country_code_is_two_capitals_or_nothing() {
    let long = "x".repeat(500);
    let body = collection(&[
        feature(
            &format!(r#"{{"type":"city","name":"{long}","state":"A\u0007B","countrycode":"gb"}}"#),
            "1",
            "2",
        ),
        feature(
            r#"{"type":"city","name":"Town","countrycode":"GBR"}"#,
            "1",
            "2",
        ),
        feature(
            r#"{"type":"city","name":"Town","housenumber":12,"countrycode":"G1"}"#,
            "1",
            "2",
        ),
    ]);
    let found = parse(&body).unwrap();
    assert_eq!(found[0].name.chars().count(), CLIP);
    assert_eq!(found[0].state, "AB");
    assert_eq!(found[0].countrycode, "GB");
    assert_eq!(found[1].countrycode, "");
    assert_eq!(found[2].countrycode, "");
    assert_eq!(found[2].housenumber, "12");
}

#[test]
fn the_typed_text_goes_as_one_line_with_its_line_breaks_as_commas_and_never_too_long() {
    assert_eq!(
        clean_query("1 Example Road\n  Leeds \r\n\nLS1 1AA\n").as_deref(),
        Some("1 Example Road, Leeds, LS1 1AA")
    );
    assert_eq!(clean_query("a\u{0007}b\tc").as_deref(), Some("ab c"));
    for blank in ["", "  \n \t ", "\u{0007}"] {
        assert_eq!(clean_query(blank), None, "{blank:?}");
    }
    assert_eq!(
        clean_query(&"y".repeat(1000)).unwrap().chars().count(),
        QUERY_MAX
    );
}

#[test]
fn the_language_is_a_short_lowercase_code_else_english() {
    assert_eq!(clean_lang(Some("en-GB")), "en");
    assert_eq!(clean_lang(Some("DE")), "de");
    for odd in [
        None,
        Some(""),
        Some("e"),
        Some("english"),
        Some("e1"),
        Some("&lang=x"),
    ] {
        assert_eq!(clean_lang(odd), "en", "{odd:?}");
    }
}

#[test]
fn the_request_is_the_services_api_with_the_text_a_limit_and_a_language() {
    let url = request_url(DEFAULT_SERVICE, "10 Downing Street, London", "en").unwrap();
    assert_eq!(
        url.as_str(),
        "https://photon.komoot.io/api/?q=10+Downing+Street%2C+London&limit=6&lang=en"
    );
    // A service under a path keeps it, and the text can't add a parameter.
    let url = request_url("https://maps.example.org/photon", "a&limit=99#b", "de").unwrap();
    assert_eq!(url.path(), "/photon/api/");
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    assert_eq!(
        pairs,
        [("q", "a&limit=99#b"), ("limit", "6"), ("lang", "de")]
            .map(|(k, v)| (k.to_string(), v.to_string()))
    );
}

#[test]
fn the_fetch_has_no_redirect_five_seconds_a_capped_reply_and_the_fixed_agent() {
    assert_eq!(POLICY.max_redirects, 0);
    assert_eq!(POLICY.total, Duration::from_secs(5));
    assert_eq!(POLICY.max_body, 256 * 1024);
    assert_eq!(POLICY.user_agent, Some("PM-places/1"));
    assert_eq!(USER_AGENT, "PM-places/1");
}

#[test]
fn https_to_a_public_host_and_http_only_to_this_computer_or_a_private_network() {
    let ok = |s: &str| validate_service(s);
    assert_eq!(ok(""), Ok(DEFAULT_SERVICE.to_string()));
    assert_eq!(ok("  "), Ok(DEFAULT_SERVICE.to_string()));
    assert_eq!(
        ok("https://photon.komoot.io/"),
        Ok("https://photon.komoot.io".into())
    );
    assert_eq!(
        ok("https://maps.example.org/photon/?x=1#y"),
        Ok("https://maps.example.org/photon".into())
    );
    for allowed in [
        "http://localhost:2322",
        "http://127.0.0.1:2322",
        "http://[::1]:2322",
        "http://192.168.1.20:2322",
        "http://10.1.2.3:2322",
        "http://172.16.0.9",
        "http://[fd12::1]:2322",
    ] {
        assert!(ok(allowed).is_ok(), "{allowed}");
    }
    for refused in [
        "http://photon.komoot.io",
        "http://8.8.8.8",
        "http://photon.lan",
        "https://localhost",
        "https://127.0.0.1",
        "https://192.168.1.20",
        "https://10.0.0.1",
        "https://user:pass@photon.komoot.io",
        "http://user@localhost",
    ] {
        assert_eq!(ok(refused), Err(ServiceRefusal::NotAllowed), "{refused}");
    }
    for junk in [
        "photon.komoot.io",
        "ftp://photon.komoot.io",
        "https://",
        "://x",
        "not a url",
    ] {
        assert!(ok(junk).is_err(), "{junk}");
    }
}

#[test]
fn a_service_on_this_computer_or_a_private_network_is_dialled_where_it_says_with_no_lookup() {
    let port = 2322;
    assert_eq!(
        private_pin("localhost", port),
        Some(vec![SocketAddr::from(([127, 0, 0, 1], port))])
    );
    assert_eq!(
        private_pin("192.168.1.20", port),
        Some(vec![SocketAddr::from(([192, 168, 1, 20], port))])
    );
    assert_eq!(private_pin("[::1]", port).map(|a| a.len()), Some(1));
    // A public host, a public literal and any other name go through the screen.
    for host in [
        "photon.komoot.io",
        "93.184.216.34",
        "photon.lan",
        "[2606:4700::1]",
    ] {
        assert_eq!(private_pin(host, port), None, "{host}");
    }
}

#[test]
fn the_service_record_round_trips_and_a_record_that_isnt_ours_reads_as_the_default_on() {
    let custom = Service {
        on: false,
        url: "https://maps.example.org".into(),
    };
    assert_eq!(service_of(Some(&record_of(&custom))), custom);
    assert_eq!(service_of(None), Service::default());
    assert!(Service::default().on);
    let c = r#""url":"https://maps.example.org""#;
    for junk in [
        "".to_string(),
        "not json".to_string(),
        "[]".to_string(),
        format!(r#"{{"v":2,"on":false,{c}}}"#),
        format!(r#"{{"v":1,"on":"no",{c}}}"#),
        format!(r#"{{"v":1,"on":false,{c},"extra":1}}"#),
        // An address that would be refused now isn't followed.
        r#"{"v":1,"on":false,"url":"http://8.8.8.8"}"#.to_string(),
    ] {
        assert_eq!(service_of(Some(&junk)), Service::default(), "{junk}");
    }
}

#[tokio::test]
async fn a_search_sends_one_get_with_the_text_and_returns_the_matches() {
    let net = net();
    net.answer(|_| {
        Ok(reply(
            200,
            &[("content-type", "application/json")],
            DOWNING.as_bytes(),
        ))
    });
    let found = search_via(
        &net,
        DEFAULT_SERVICE,
        "10 Downing Street\nLondon",
        Some("en-GB"),
    )
    .await
    .unwrap();
    assert_eq!(found.len(), 1);
    let seen = net.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, Method::Get);
    assert_eq!(
        seen[0].url,
        "https://photon.komoot.io/api/?q=10+Downing+Street%2C+London&limit=6&lang=en"
    );
    assert_eq!(
        seen[0].pinned,
        vec![SocketAddr::from(([93, 184, 216, 34], 443))]
    );
    assert!(seen[0].body.is_none());
    // Nothing but what the accept line says rides with it.
    assert_eq!(
        seen[0].headers,
        vec![("accept".to_string(), "application/json".to_string())]
    );
}

#[tokio::test]
async fn nothing_typed_sends_nothing() {
    let net = net();
    net.answer(|_| panic!("a request"));
    assert_eq!(
        search_via(&net, DEFAULT_SERVICE, " \n ", None).await,
        Ok(Vec::new())
    );
    assert!(net.seen().is_empty());
    assert!(net.looked_up().is_empty());
}

#[tokio::test]
async fn a_redirect_is_never_followed() {
    let net = net();
    net.answer(|_| {
        Ok(reply(
            302,
            &[("location", "https://elsewhere.example.org/")],
            b"",
        ))
    });
    assert_eq!(
        search_via(&net, DEFAULT_SERVICE, "Lisbon", None).await,
        Err(SearchError::Unreachable)
    );
    assert_eq!(net.seen().len(), 1);
    assert_eq!(net.looked_up().len(), 1);
}

#[tokio::test]
async fn each_way_a_search_can_fail_is_one_category() {
    let run = |answer: std::result::Result<HopReply, FetchError>| async move {
        let net = net();
        net.answer(move |_| answer.clone());
        search_via(&net, DEFAULT_SERVICE, "Lisbon", None).await
    };
    assert_eq!(
        run(Ok(reply(429, &[], b"slow down"))).await,
        Err(SearchError::Refused)
    );
    assert_eq!(
        run(Ok(reply(500, &[], b""))).await,
        Err(SearchError::Refused)
    );
    assert_eq!(
        run(Ok(reply(200, &[], b"<html>"))).await,
        Err(SearchError::Unreadable)
    );
    assert_eq!(
        run(Err(FetchError::Unavailable)).await,
        Err(SearchError::Unreachable)
    );
    assert_eq!(
        run(Err(FetchError::Timeout)).await,
        Err(SearchError::Unreachable)
    );
    let too_big = vec![b' '; MAX_REPLY_BYTES + 1];
    assert_eq!(
        run(Ok(reply(200, &[], &too_big))).await,
        Err(SearchError::Unreachable)
    );
}

#[tokio::test]
async fn a_host_that_resolves_to_a_private_address_is_refused_before_it_is_dialled() {
    let net = ScriptedHops::new();
    net.dns("photon.komoot.io", &["192.168.0.5"]);
    net.answer(|_| panic!("dialled"));
    assert_eq!(
        search_via(&net, DEFAULT_SERVICE, "Lisbon", None).await,
        Err(SearchError::Unreachable)
    );
    assert!(net.seen().is_empty());
}

#[tokio::test]
async fn a_service_address_that_isnt_allowed_is_refused_before_anything_is_looked_up() {
    let net = net();
    net.answer(|_| panic!("dialled"));
    for service in [
        "http://photon.komoot.io",
        "ftp://photon.komoot.io",
        "https://u:p@photon.komoot.io",
    ] {
        assert_eq!(
            search_via(&net, service, "Lisbon", None).await,
            Err(SearchError::Unreachable),
            "{service}"
        );
    }
    assert!(net.looked_up().is_empty());
}

#[test]
fn a_second_press_waits_out_the_second() {
    let start = Instant::now();
    assert_eq!(wait_needed(None, start), Duration::ZERO);
    assert_eq!(wait_needed(Some(start), start), MIN_GAP);
    assert_eq!(
        wait_needed(Some(start), start + Duration::from_millis(400)),
        Duration::from_millis(600)
    );
    assert_eq!(wait_needed(Some(start), start + MIN_GAP), Duration::ZERO);
    assert_eq!(
        wait_needed(Some(start), start + Duration::from_secs(60)),
        Duration::ZERO
    );
}

#[test]
fn no_error_word_carries_the_text_or_the_reply() {
    for e in [
        SearchError::Unreachable,
        SearchError::Refused,
        SearchError::Unreadable,
    ] {
        assert!(e.word().chars().all(|c| c.is_ascii_lowercase()), "{e:?}");
    }
    for r in [ServiceRefusal::NotAnAddress, ServiceRefusal::NotAllowed] {
        assert!(!r.words().is_empty());
    }
}

/// The search client names nothing from the address book (the contacts fence's deny-by-default rule
/// stays untouched), and logs nothing.
#[test]
fn the_client_names_no_people_code_and_logs_nothing() {
    let source = include_str!("places.rs");
    let shipped = source.split("#[cfg(test)]\n#[path").next().unwrap();
    let code: String = shipped
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    // The words are built from pieces so this file doesn't itself name the address book.
    let book = ["peo", "ple"].concat();
    for banned in [format!("{book}::"), format!("crate::{book}")]
        .iter()
        .map(String::as_str)
        .chain(["println!", "eprintln!", "log::", "tracing::", "dbg!"])
    {
        assert!(!code.contains(banned), "places.rs names {banned}");
    }
}

#[test]
fn only_the_languages_photon_answers_for_are_asked_for_and_the_rest_ask_in_english() {
    // komoot's public server answers 400 to any other code (checked live, 2026-12-18), which would
    // read as the search being down for a Dutch or Portuguese WebView.
    assert_eq!(clean_lang(Some("fr-CA")), "fr");
    for other in ["nl-NL", "pt-PT", "ja", "pt_BR", "it"] {
        assert_eq!(clean_lang(Some(other)), "en", "{other}");
    }
}

#[test]
fn a_service_on_this_computer_or_a_private_network_never_goes_through_a_proxy() {
    let url = |s: &str| Url::parse(s).unwrap();
    assert!(policy_for(&url("https://photon.komoot.io")).system_proxy);
    for private in [
        "http://localhost:2322",
        "http://127.0.0.1:2322",
        "http://192.168.1.20:2322",
        "http://[fd12::1]:2322",
    ] {
        let p = policy_for(&url(private));
        assert!(!p.system_proxy, "{private}");
        // The rest of the limits are the same.
        assert_eq!(p.max_redirects, 0);
        assert_eq!(p.total, TOTAL);
        assert_eq!(p.max_body, MAX_REPLY_BYTES);
    }
}

#[test]
fn a_yes_is_for_the_server_it_was_given_for() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    let device = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let komoot = consent_subject(device, DEFAULT_SERVICE);
    let own = consent_subject(device, "https://maps.example.org/photon");
    assert_ne!(komoot, own);
    // The path is the same server; the port and scheme are not.
    assert_eq!(own, consent_subject(device, "https://maps.example.org"));
    assert_ne!(
        consent_subject(device, "http://localhost:2322"),
        consent_subject(device, "http://localhost:2323")
    );

    assert!(opt_in::PLACES.switch(&conn, &komoot, true).unwrap());
    assert!(opt_in::PLACES.is_on(&conn, &komoot).unwrap());
    // The service row changing (a vault join, Settings) leaves the yes behind: Find asks again.
    assert!(!opt_in::PLACES.is_on(&conn, &own).unwrap());
    // And back to the default: the yes given for it still holds.
    assert!(opt_in::PLACES
        .is_on(&conn, &consent_subject(device, DEFAULT_SERVICE))
        .unwrap());
    // Another computer's yes to the same server is not this one's.
    assert!(!opt_in::PLACES
        .is_on(
            &conn,
            &consent_subject("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", DEFAULT_SERVICE)
        )
        .unwrap());
}
