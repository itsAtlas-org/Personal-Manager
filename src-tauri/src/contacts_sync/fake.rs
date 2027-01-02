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
use crate::people_google::classify::Verdict;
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
    /// The request went and no answer came back.
    Lost,
}

/// One scripted request and its answer.
pub struct Step {
    verb: Verb,
    path: String,
    has: Vec<(String, String)>,
    lacks: Vec<String>,
    /// JSON pointers into the body and the value each must hold.
    body_has: Vec<(String, Value)>,
    /// JSON pointers the body must not have.
    body_lacks: Vec<String>,
    answer: Answer,
}

impl Step {
    fn on(path: &str, answer: Answer) -> Step {
        Step {
            verb: Verb::Get,
            path: path.to_string(),
            has: Vec::new(),
            lacks: Vec::new(),
            body_has: Vec::new(),
            body_lacks: Vec::new(),
            answer,
        }
    }

    fn write(verb: Verb, path: &str, answer: Answer) -> Step {
        let mut step = Step::on(path, answer);
        step.verb = verb;
        step
    }

    /// `updateContact` of `resource`, listing exactly `fields` in `updatePersonFields`.
    pub fn update(resource: &str, fields: &str, answer: Answer) -> Step {
        let mut step = Step::write(Verb::Patch, &format!("{resource}:updateContact"), answer);
        step.has = vec![
            ("updatePersonFields".into(), fields.into()),
            ("sources".into(), "READ_SOURCE_TYPE_CONTACT".into()),
        ];
        step
    }

    /// `createContact`.
    pub fn create(answer: Answer) -> Step {
        let mut step = Step::write(Verb::Post, "people:createContact", answer);
        step.has = vec![("sources".into(), "READ_SOURCE_TYPE_CONTACT".into())];
        step
    }

    /// `deleteContact` of `resource`.
    pub fn delete(resource: &str, answer: Answer) -> Step {
        Step::write(Verb::Delete, &format!("{resource}:deleteContact"), answer)
    }

    /// `contactGroups.create`.
    pub fn group_create(answer: Answer) -> Step {
        Step::write(Verb::Post, "contactGroups", answer)
    }

    /// `contactGroups.update` of `group` (a rename).
    pub fn group_rename(group: &str, answer: Answer) -> Step {
        Step::write(Verb::Put, group, answer)
    }

    /// `contactGroups.delete` of `group`, with `deleteContacts=false`.
    pub fn group_delete(group: &str, answer: Answer) -> Step {
        let mut step = Step::write(Verb::Delete, group, answer);
        step.has = vec![("deleteContacts".into(), "false".into())];
        step
    }

    /// The body must hold `value` at the JSON pointer `at`.
    pub fn body(mut self, at: &str, value: Value) -> Step {
        self.body_has.push((at.into(), value));
        self
    }

    /// The body must have nothing at the JSON pointer `at`.
    pub fn body_without(mut self, at: &str) -> Step {
        self.body_lacks.push(at.into());
        self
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

    /// `people:batchGet` of the photos alone.
    pub fn photos(answer: Answer) -> Step {
        let mut step = Step::on("people:batchGet", answer);
        step.has = vec![("personFields".into(), "photos".into())];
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

    /// Every step was asked for. (A write in a script of reads fails where it is sent: each step
    /// names its own verb.)
    pub fn finished(&self) {
        assert_eq!(
            self.next.load(Ordering::SeqCst),
            self.steps.len(),
            "not every scripted request was sent"
        );
    }

    /// Every request sent so far, in order.
    pub fn sent(&self) -> Vec<RequestPlan> {
        self.sent.lock().unwrap().clone()
    }

    /// How many requests of `verb` were sent.
    pub fn count(&self, verb: Verb) -> usize {
        self.sent
            .lock()
            .unwrap()
            .iter()
            .filter(|p| p.verb == verb)
            .count()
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
            plan.verb == step.verb,
            "request {i} used another verb than the step names"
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
        for (at, want) in &step.body_has {
            let got = plan.body.as_ref().and_then(|b| b.pointer(at));
            assert_eq!(
                got,
                Some(want),
                "request {i}: the body at {at} isn't what the step names"
            );
        }
        for at in &step.body_lacks {
            assert!(
                plan.body.as_ref().and_then(|b| b.pointer(at)).is_none(),
                "request {i}: the body carries {at}"
            );
        }
        // What the one sender hands back: a body only for a success and the enable link.
        let reply = |status: u16, body: &Value| {
            let mut r = Reply::new(plan.method, status, body.to_string());
            if r.verdict != Verdict::Ok && r.verdict != Verdict::ApiDisabled {
                r.body = String::new();
            }
            r
        };
        std::future::ready(match &step.answer {
            Answer::Json(body) => Ok(reply(200, body)),
            Answer::Status(status, body) => Ok(reply(*status, body)),
            Answer::Offline => Err(WireError::Offline),
            Answer::SignedOut => Err(WireError::SignedOut),
            Answer::Lost => Err(WireError::Lost),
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
