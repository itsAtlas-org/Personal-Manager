// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google, scripted: the [`PeopleWire`] the sync's tests run on (the calendar's `Wire` and `Script`).
//! Each request must be the next step's: its verb, its path and every part of the query the step
//! names (and none of the keys it forbids), and gets that step's answer. A request nobody scripted,
//! or one that doesn't match, fails the test with where it went wrong (never with a body).
//! Read by an index, never a queue's pop.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

use super::wire::{PeopleWire, Reply, WireError};
use crate::people_google::plan::{RequestPlan, Verb};

/// What a step answers.
pub enum Answer {
    /// 200 with this body.
    Json(Value),
    /// This status with this body.
    Status(u16, Value),
    /// The network didn't answer.
    Offline,
    /// Google no longer honours the sign-in.
    SignedOut,
}

/// One scripted request and its answer.
pub struct Step {
    path: String,
    has: Vec<(String, String)>,
    lacks: Vec<String>,
    answer: Answer,
}

impl Step {
    fn on(path: &str, answer: Answer) -> Step {
        Step {
            path: path.to_string(),
            has: Vec::new(),
            lacks: Vec::new(),
            answer,
        }
    }

    /// A page of the connections listing. Always the pinned parameters.
    pub fn connections(answer: Answer) -> Step {
        let mut step = Step::on("people/me/connections", answer);
        step.has = vec![
            ("pageSize".into(), "1000".into()),
            ("requestSyncToken".into(), "true".into()),
            ("sources".into(), "READ_SOURCE_TYPE_CONTACT".into()),
        ];
        step
    }

    /// A page of a full listing: no sync token.
    pub fn full(answer: Answer) -> Step {
        let mut step = Step::connections(answer);
        step.lacks.push("syncToken".into());
        step
    }

    /// A page of an incremental listing since `token`.
    pub fn since(token: &str, answer: Answer) -> Step {
        let mut step = Step::connections(answer);
        step.has.push(("syncToken".into(), token.into()));
        step
    }

    /// The continuation page `token` of a listing.
    pub fn then_page(mut self, token: &str) -> Step {
        self.has.push(("pageToken".into(), token.into()));
        self
    }

    /// A page of the contact groups listing.
    pub fn groups(answer: Answer) -> Step {
        let mut step = Step::on("contactGroups", answer);
        step.has = vec![("pageSize".into(), "1000".into())];
        step.lacks.push("syncToken".into());
        step
    }

    /// The contact groups listing since `token`.
    pub fn groups_since(token: &str, answer: Answer) -> Step {
        let mut step = Step::on("contactGroups", answer);
        step.has = vec![
            ("pageSize".into(), "1000".into()),
            ("syncToken".into(), token.into()),
        ];
        step
    }

    /// `people.get` of one contact, with the masks every read carries.
    pub fn get(resource: &str, answer: Answer) -> Step {
        let mut step = Step::on(resource, answer);
        step.has = vec![("sources".into(), "READ_SOURCE_TYPE_CONTACT".into())];
        step
    }
}

/// Google, scripted.
pub struct Script {
    steps: Vec<Step>,
    next: AtomicUsize,
    sent: Mutex<Vec<RequestPlan>>,
}

impl Script {
    pub fn new(steps: Vec<Step>) -> Script {
        Script {
            steps,
            next: AtomicUsize::new(0),
            sent: Mutex::new(Vec::new()),
        }
    }

    /// Every step was asked for, and nothing but reads went out.
    pub fn finished(&self) {
        assert_eq!(
            self.next.load(Ordering::SeqCst),
            self.steps.len(),
            "not every scripted request was sent"
        );
        assert!(self
            .sent
            .lock()
            .unwrap()
            .iter()
            .all(|p| p.verb == Verb::Get));
    }
}

impl PeopleWire for Script {
    fn send(
        &self,
        plan: &RequestPlan,
    ) -> impl std::future::Future<Output = Result<Reply, WireError>> + Send {
        let i = self.next.fetch_add(1, Ordering::SeqCst);
        self.sent.lock().unwrap().push(plan.clone());
        let step = self
            .steps
            .get(i)
            .unwrap_or_else(|| panic!("request {i} wasn't scripted"));
        let url = reqwest::Url::parse(&plan.url).expect("a plan is a URL");
        let query: BTreeMap<String, String> = url.query_pairs().into_owned().collect();
        assert!(
            plan.verb == Verb::Get,
            "request {i} wasn't a read: nothing is written in this slice"
        );
        assert_eq!(
            url.path(),
            format!("/v1/{}", step.path),
            "request {i} went to the wrong path"
        );
        for (key, value) in &step.has {
            assert_eq!(
                query.get(key),
                Some(value),
                "request {i}: the query's {key} isn't what the step names"
            );
        }
        for key in &step.lacks {
            assert!(
                !query.contains_key(key),
                "request {i}: the query carries {key}"
            );
        }
        std::future::ready(match &step.answer {
            Answer::Json(body) => Ok(Reply::new(plan.method, 200, body.to_string())),
            Answer::Status(status, body) => Ok(Reply::new(plan.method, *status, body.to_string())),
            Answer::Offline => Err(WireError::Offline),
            Answer::SignedOut => Err(WireError::SignedOut),
        })
    }
}

/// An error body in the shape Google answers with (a status word and an `ErrorInfo` reason).
pub fn error_body(code: u16, status: &str, reason: &str) -> Value {
    json!({ "error": {
        "code": code,
        "message": "text that must never be shown",
        "status": status,
        "details": [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": reason }]
    }})
}
