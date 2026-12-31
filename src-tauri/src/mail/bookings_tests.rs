// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Made-up booking mails, in the forms that Google's guide for senders shows.

use serde_json::json;

use super::*;

fn script(said: &Value) -> String {
    format!("<html><body><p>Hi Sam</p><script type=\"application/ld+json\">{said}</script></body></html>")
}

fn at(day: &str, time: &str) -> Moment {
    Moment {
        day: day.into(),
        time: (!time.is_empty()).then(|| time.into()),
    }
}

fn a_flight() -> Value {
    json!({
        "@context": "http://schema.org",
        "@type": "FlightReservation",
        "reservationNumber": "QX7RTZ",
        "reservationStatus": "http://schema.org/Confirmed",
        "underName": {"@type": "Person", "name": "Sam Example"},
        "reservationFor": {
            "@type": "Flight",
            "flightNumber": "304",
            "airline": {"@type": "Airline", "name": "Example Air", "iataCode": "XY"},
            "departureAirport": {"@type": "Airport", "name": "London Heathrow", "iataCode": "LHR"},
            "departureTime": "2026-07-01T09:00:00+01:00",
            "arrivalAirport": {"@type": "Airport", "name": "Athens", "iataCode": "ath"},
            "arrivalTime": "2026-07-01T14:40:00+03:00"
        }
    })
}

fn a_stay() -> Value {
    json!({
        "@type": "LodgingReservation",
        "reservationNumber": "88123",
        "checkinDate": "2026-07-01T15:00:00+03:00",
        "checkoutDate": "2026-07-05T11:00:00+03:00",
        "reservationFor": {
            "@type": "LodgingBusiness",
            "name": "The Olive Yard",
            "address": {
                "@type": "PostalAddress",
                "streetAddress": "12 Example Street",
                "addressLocality": "Athens",
                "postalCode": "105 55",
                "addressRegion": "Athens",
                "addressCountry": {"@type": "Country", "name": "Greece"}
            }
        }
    })
}

#[test]
fn a_flight_is_read_with_its_airports_and_the_clocks_of_both() {
    let found = read(&script(&a_flight()));
    assert_eq!(
        found,
        [Reservation {
            kind: Kind::Flight,
            cancelled: false,
            number: Some("XY 304".into()),
            reference: Some("QX7RTZ".into()),
            from: at("2026-07-01", "09:00"),
            to: at("2026-07-01", "14:40"),
            start: Stop {
                name: "London Heathrow".into(),
                code: Some("LHR".into()),
            },
            end: Stop {
                name: "Athens".into(),
                code: Some("ATH".into()),
            },
            hotel: String::new(),
            address: None,
            town: None,
            country: None,
        }]
    );
    // The traveller's name stays in the mail.
    assert!(!format!("{found:?}").contains("Sam"));
}

#[test]
fn a_stay_is_read_with_its_days_and_its_address() {
    let found = read(&script(&a_stay()));
    let [stay] = found.as_slice() else {
        panic!("{found:?}")
    };
    assert_eq!(
        (stay.kind, stay.hotel.as_str()),
        (Kind::Stay, "The Olive Yard")
    );
    assert_eq!(
        (&stay.from, &stay.to),
        (&at("2026-07-01", ""), &at("2026-07-05", ""))
    );
    assert_eq!(
        stay.address.as_deref(),
        Some("12 Example Street, 105 55 Athens, Greece")
    );
    assert_eq!(
        (stay.town.as_deref(), stay.country.as_deref()),
        (Some("Athens"), Some("Greece"))
    );
    // In schema.org's own words, with the address as one text.
    let mut other = a_stay();
    let all = other.as_object_mut().unwrap();
    let (from, to) = (
        all.remove("checkinDate").unwrap(),
        all.remove("checkoutDate").unwrap(),
    );
    all.insert("checkinTime".into(), from);
    all.insert("checkoutTime".into(), to);
    other["reservationFor"]["address"] = json!("1 Mill Lane, Leeds");
    let found = read(&script(&other));
    assert_eq!(found[0].address.as_deref(), Some("1 Mill Lane, Leeds"));
    assert_eq!((&found[0].town, &found[0].from), (&None, &stay.from));
}

#[test]
fn a_train_is_read_with_its_stations() {
    let found = read(&script(&json!([{
        "@type": "http://schema.org/TrainReservation",
        "reservationNumber": 44871,
        "reservationFor": {
            "@type": "TrainTrip",
            "trainNumber": "9014",
            "departureStation": {"@type": "TrainStation", "name": "Leeds"},
            "departureTime": "2026-08-02T08:15",
            "arrivalStation": "York"
        }
    }])));
    assert_eq!(found.len(), 1);
    let train = &found[0];
    assert_eq!(
        (train.kind, train.number.as_deref()),
        (Kind::Train, Some("9014"))
    );
    assert_eq!(train.reference.as_deref(), Some("44871"));
    assert_eq!(
        (train.start.name.as_str(), train.end.name.as_str()),
        ("Leeds", "York")
    );
    // Without a word on when it gets there.
    assert_eq!(
        (&train.from, &train.to),
        (&at("2026-08-02", "08:15"), &train.from)
    );
}

/// The other form: the page's own elements say what they are.
#[test]
fn a_booking_spread_over_the_page_is_read_too() {
    let page = r#"
        <div itemscope itemtype="http://schema.org/FlightReservation">
          <meta itemprop="reservationNumber" content="QX7RTZ">
          <link itemprop="reservationStatus" href="http://schema.org/Confirmed"/>
          <div itemprop="underName" itemscope itemtype="http://schema.org/Person">
            <meta itemprop="name" content="Sam Example"/>
          </div>
          <table><tr><td itemprop="reservationFor" itemscope itemtype="http://schema.org/Flight">
            Flight <b itemprop="flightNumber">XY0304</b>
            <span itemprop="airline" itemscope itemtype="http://schema.org/Airline">
              <span itemprop="name">Example &amp; Air</span><meta itemprop="iataCode" content="XY">
            </span>
            <p itemprop="departureAirport" itemscope itemtype="http://schema.org/Airport">
              <span itemprop="name">London <i>Heathrow</i></span>
              <meta itemprop="iataCode" content="LHR">
            <p>left open</p>
            </p>
            <time itemprop="departureTime" datetime="2026-07-01T09:00:00+01:00">nine</time>
            <div itemprop="arrivalAirport" itemscope itemtype="http://schema.org/Airport">
              <meta itemprop="name" content="Athens"><meta itemprop="iataCode" content="ATH">
            </div>
            <meta itemprop="arrivalTime" content="2026-07-01T14:40:00+03:00">
          </td></tr></table>
        </div>"#;
    assert_eq!(read(page), read(&script(&a_flight())));
}

#[test]
fn several_in_one_mail_are_all_there_and_the_same_one_once() {
    let mut back = a_flight();
    back["reservationFor"]["flightNumber"] = json!("XY 305");
    back["reservationFor"]["departureTime"] = json!("2026-07-05T18:00:00+03:00");
    let mut other_traveller = a_flight();
    other_traveller["underName"]["name"] = json!("Ann Example");
    let all = json!({"@graph": [a_flight(), other_traveller, back, a_stay()]});
    let found = read(&script(&all));
    let numbers: Vec<_> = found.iter().map(|f| f.number.as_deref()).collect();
    assert_eq!(numbers, [Some("XY 304"), Some("XY 305"), None]);
    // Two flights under one booking.
    let mut both = a_flight();
    let second = found_flight(&all, 2);
    both["reservationFor"] = json!([both["reservationFor"], second]);
    assert_eq!(read(&script(&both)).len(), 2);
}

fn found_flight(all: &Value, at: usize) -> Value {
    all["@graph"][at]["reservationFor"].clone()
}

#[test]
fn one_that_is_off_says_so() {
    for status in [
        "http://schema.org/ReservationCancelled",
        "Cancelled",
        "Canceled",
    ] {
        let mut off = a_flight();
        off["reservationStatus"] = json!(status);
        assert!(read(&script(&off))[0].cancelled, "{status}");
    }
}

#[test]
fn a_flights_number_is_written_one_way() {
    for (number, airline, said) in [
        ("304", "XY", Some("XY 304")),
        ("XY304", "XY", Some("XY 304")),
        ("xy 0304", "", Some("XY 304")),
        ("2B41", "", Some("2B 41")),
        ("41", "2B", Some("2B 41")),
        ("304", "", Some("304")),
        ("", "XY", None),
    ] {
        let mut flight = a_flight();
        flight["reservationFor"]["flightNumber"] = json!(number);
        flight["reservationFor"]["airline"]["iataCode"] = json!(airline);
        let found = read(&script(&flight));
        assert_eq!(found[0].number.as_deref(), said, "{number} {airline}");
    }
}

#[test]
fn a_time_without_a_places_clock_is_left_open() {
    let read_at = |time: &str| moment(&json!(time));
    assert_eq!(read_at("2026-07-01T09:00:00Z"), Some(at("2026-07-01", "")));
    assert_eq!(
        read_at("2026-07-01T23:05:00-08:00"),
        Some(at("2026-07-01", "23:05"))
    );
    assert_eq!(read_at("2026-07-01 9:00"), Some(at("2026-07-01", "")));
    assert_eq!(read_at("2026-07-01"), Some(at("2026-07-01", "")));
    for bad in [
        "",
        "01/07/2026",
        "2026-13-01",
        "0001-01-01T00:00:00",
        "tomorrow",
        "2026-07-0\u{e9}",
    ] {
        assert_eq!(read_at(bad), None, "{bad}");
    }
}

#[test]
fn what_is_no_booking_gives_none() {
    let mut nowhere = a_flight();
    nowhere["reservationFor"]["departureAirport"] = json!({});
    nowhere["reservationFor"]["arrivalAirport"] = json!(null);
    let mut never = a_flight();
    never["reservationFor"]["departureTime"] = json!("soon");
    let mut no_night = a_stay();
    no_night["checkoutDate"] = no_night["checkinDate"].clone();
    for said in [
        nowhere,
        never,
        no_night,
        json!({"@type": "FlightReservation"}),
        json!({"@type": "Order", "orderNumber": "1"}),
        json!("FlightReservation"),
        json!(null),
    ] {
        assert_eq!(read(&script(&said)), [], "{said}");
    }
    for page in [
        "",
        "<p>Your flight XY 304 leaves on 1 July 2026 at 9:00 from London</p>",
        "<script type=\"application/ld+json\">{\"@type\": \"FlightReservation\",</script>",
        "<script>var a = {\"@type\": \"FlightReservation\"}</script>",
        "<div itemscope itemtype=\"http://schema.org/FlightReservation\">",
        "<!-- <div itemscope itemtype=\"http://schema.org/FlightReservation\">",
        "</div></p><itemprop",
    ] {
        assert_eq!(read(page), [], "{page}");
    }
}

/// Anybody can write these, so nothing in one is long, turns text around, or takes long to read.
#[test]
fn a_page_made_to_hurt_gives_little_and_ends_soon() {
    let mut long = a_flight();
    long["reservationNumber"] = json!("A".repeat(500));
    long["reservationFor"]["departureAirport"]["name"] =
        json!(format!("Lon\u{202e}don\n{}", "\u{1F600}".repeat(4000)));
    long["reservationFor"]["departureAirport"]["iataCode"] = json!("LONDON");
    let found = read(&script(&long));
    assert_eq!((&found[0].reference, &found[0].start.code), (&None, &None));
    let name = &found[0].start.name;
    assert!(name.starts_with("London \u{1F600}") && name.chars().count() == NAME_MOST);

    let many: Vec<Value> = (0..500)
        .map(|i| {
            let mut one = a_flight();
            one["reservationFor"]["flightNumber"] = json!(i.to_string());
            one
        })
        .collect();
    assert_eq!(read(&script(&json!(many))).len(), MOST);

    let deep = "<div itemscope itemprop=\"a\">".repeat(50_000);
    assert_eq!(read(&deep), []);
    let words = format!("{}{}", "<b itemprop=x>".repeat(300), "a<".repeat(200_000));
    assert_eq!(read(&words), []);
    // Tags with quotes that never end, each with a `>` after it.
    assert_eq!(read(&"<a \">\"".repeat(80_000)), []);
    assert_eq!(read(&script(&json!({"a": "\u{1F600}<".repeat(1000)}))), []);
}

/// A line break inside a text, which some senders leave in.
#[test]
fn json_that_is_nearly_right_is_read() {
    let said = a_flight()
        .to_string()
        .replace("London Heathrow", "London\nHeathrow");
    let page =
        format!("<SCRIPT TYPE='application/ld+json; charset=utf-8'>\n<![CDATA[{said}]]></SCRIPT>");
    assert_eq!(read(&page), read(&script(&a_flight())));
}
