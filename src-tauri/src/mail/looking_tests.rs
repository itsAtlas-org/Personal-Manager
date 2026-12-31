// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which bookings stand when several mails speak of one, and what an account that doesn't answer leaves for
//! the next time. How a page comes from each kind of mailbox is in `shown_tests.rs`.

use serde_json::{json, Value};

use super::*;
use crate::mail::gmail::odd::{How, Odd};
use crate::mail::gmail::Asked;

fn mail(id: i64, day: u32) -> ToLook {
    ToLook {
        id,
        source_id: "gmail:sam@example.org".into(),
        received_at: format!("2026-05-{day:02}T10:00:00.000Z"),
        remote_id: Some(format!("a{id}")),
        path: String::new(),
        uid_validity: None,
        uid: 0,
    }
}

fn flight(number: &str, reference: Option<&str>, leaves: &str) -> Value {
    json!({
        "@type": "FlightReservation",
        "reservationNumber": reference,
        "reservationFor": {
            "flightNumber": number,
            "departureAirport": {"iataCode": "LHR"},
            "arrivalAirport": {"iataCode": "ATH"},
            "departureTime": leaves,
        }
    })
}

fn off(mut said: Value) -> Value {
    said["reservationStatus"] = json!("http://schema.org/ReservationCancelled");
    said
}

fn page(said: &[Value]) -> String {
    format!(
        "<script type=\"application/ld+json\">{}</script>",
        json!(said)
    )
}

/// "XY 304 2026-07-01 09:00" of what stands after these mails, which come in any order.
fn left(mails: &[(ToLook, Vec<Value>)]) -> Vec<String> {
    let kept = Kept::default();
    kept.with(1, |held| {
        for (mail, said) in mails {
            keep(held, mail, Some(&page(said)));
        }
    });
    kept.found(1)
        .into_iter()
        .map(|b| {
            let Reservation { number, from, .. } = b.said;
            let (number, time) = (number.unwrap_or_default(), from.time.unwrap_or_default());
            format!("{number} {} {time}", from.day)
        })
        .collect()
}

const MORNING: &str = "2026-07-01T09:00:00+01:00";
const NOON: &str = "2026-07-01T12:00:00+01:00";
const NEXT_DAY: &str = "2026-07-02T09:00:00+01:00";

#[test]
fn a_later_mail_on_a_booking_counts_for_it() {
    let first = (mail(1, 1), vec![flight("XY304", Some("QX7RTZ"), MORNING)]);
    let moved = (mail(2, 9), vec![flight("XY304", Some("QX7RTZ"), NEXT_DAY)]);
    assert_eq!(
        left(&[first.clone(), moved.clone()]),
        ["XY 304 2026-07-02 09:00"]
    );
    assert_eq!(
        left(&[moved.clone(), first.clone()]),
        ["XY 304 2026-07-02 09:00"]
    );
    // Called off, and booked again after that.
    let gone = (
        mail(3, 12),
        vec![off(flight("XY304", Some("QX7RTZ"), NEXT_DAY))],
    );
    assert!(left(&[moved.clone(), gone.clone(), first.clone()]).is_empty());
    let again = (mail(4, 14), vec![flight("XY304", Some("QX7RTZ"), NOON)]);
    assert_eq!(left(&[gone, again, first]), ["XY 304 2026-07-01 12:00"]);
}

#[test]
fn others_are_not_taken_for_it() {
    let mails = [
        (
            mail(1, 1),
            vec![
                flight("XY304", Some("QX7RTZ"), MORNING),
                // The same flight a day later in the same mail is a second flight.
                flight("XY304", Some("QX7RTZ"), NEXT_DAY),
                flight("XY99", Some("QX7RTZ"), NOON),
            ],
        ),
        (mail(2, 2), vec![flight("XY304", Some("OTHER1"), NOON)]),
        (mail(3, 3), vec![off(flight("XY304", Some("OTHER2"), NOON))]),
    ];
    assert_eq!(
        left(&mails),
        [
            "XY 304 2026-07-02 09:00",
            "XY 304 2026-07-01 12:00",
            "XY 99 2026-07-01 12:00",
            "XY 304 2026-07-01 09:00",
        ]
    );
    // Without a reference the number and the day say which it is.
    let bare = [
        (mail(1, 1), vec![flight("XY304", None, MORNING)]),
        (mail(2, 2), vec![flight("XY304", None, NOON)]),
        (mail(3, 3), vec![flight("XY304", None, NEXT_DAY)]),
    ];
    assert_eq!(
        left(&bare),
        ["XY 304 2026-07-02 09:00", "XY 304 2026-07-01 12:00"]
    );
}

#[test]
fn what_was_found_is_of_one_open_vault() {
    let kept = Kept::default();
    let (one, said) = (mail(1, 1), page(&[flight("XY304", None, MORNING)]));
    kept.with(1, |held| {
        keep(held, &one, Some(&said));
        // Looked into twice it is there once.
        keep(held, &one, Some(&said));
    });
    let found = kept.found(1);
    assert_eq!((found.len(), found[0].id.as_str()), (1, "1.0"));
    assert!(kept.found(2).is_empty() && kept.found(1).is_empty());
    kept.with(1, |held| keep(held, &one, Some(&said)));
    kept.forget();
    assert!(kept.found(1).is_empty());
}

#[test]
fn the_list_of_mails_is_good_for_one_look_and_no_longer() {
    let mut held = Held::default();
    let start = Instant::now();
    assert!(held.list(start).is_none());
    held.all = Some((start, Arc::new(vec![mail(1, 1)])));
    // As long as the look goes on, however long that is.
    for n in 1..=5 {
        assert_eq!(held.list(start + LIST_FOR * n).unwrap().len(), 1);
    }
    assert!(held.list(start + LIST_FOR * 7).is_none());
}

#[test]
fn an_account_that_does_not_answer_is_asked_again_and_a_mail_that_cannot_be_read_is_not() {
    let mails: Vec<ToLook> = (1..=6).map(|n| mail(n, 1)).collect();
    let odd = || {
        Err(MailError::Odd(Odd {
            asked: Asked::Mail,
            how: How::Missing,
        }))
    };
    let through = |answers: Vec<Answer<Option<String>>>| {
        let mut read = Vec::new();
        let mut reading = Reading::new(&mut read);
        let end = mails
            .iter()
            .zip(answers)
            .try_for_each(|(mail, got)| reading.note(mail, got));
        (
            read.iter().map(|(m, _)| m.id).collect::<Vec<_>>(),
            end.is_ok(),
        )
    };
    let fine = || Ok(Some(String::new()));
    assert_eq!(
        through(vec![
            fine(),
            Err(MailError::Gone),
            odd(),
            Err(DIDNT_UNDERSTAND),
            Ok(None),
            odd()
        ]),
        (vec![1, 2, 3, 4, 5, 6], true)
    );
    assert_eq!(
        through(vec![fine(), Err(MailError::Offline), fine()]),
        (vec![1], false)
    );
    // One after the other: it is the account, so none of them counts as read.
    assert_eq!(
        through(vec![fine(), odd(), odd(), odd(), fine()]),
        (vec![1], false)
    );
}
