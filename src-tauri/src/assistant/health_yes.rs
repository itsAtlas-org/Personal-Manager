// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether the assistant may see the person's health figures, and whose models may (INVARIANTS.md I-51).
//!
//! Three yeses, all for this computer only and off until they are given. The first lets the assistant answer a
//! question in Focus from the figures, with a model the person runs themselves. The second adds the moods they
//! logged, for the same readers. The third is for one company at a
//! time, by its name: without it, a question about health goes to no model of that company, though the
//! assistant's list has one.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::list_plan::Plan;
use crate::llm_gateway::CloudProvider;
use crate::location::opt_in::{ASSISTANT_HEALTH, ASSISTANT_HEALTH_TO, ASSISTANT_MOODS};
use crate::openai_compat::names_a_cloud_model;

/// Whose models a list can name beside the person's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Company {
    OpenRouter,
    Anthropic,
    Gemini,
    OpenAi,
    /// Ollama on the person's own computer hands some models on to its cloud, by their name
    /// (`openai_compat::names_a_cloud_model`) or under another that somebody gave one.
    Ollama,
}

impl Company {
    const ALL: [Company; 5] = [
        Company::OpenRouter,
        Company::Anthropic,
        Company::Gemini,
        Company::OpenAi,
        Company::Ollama,
    ];

    fn key(self) -> &'static str {
        match self {
            Company::OpenRouter => "openrouter",
            Company::Anthropic => "anthropic",
            Company::Gemini => "gemini",
            Company::OpenAi => "openai",
            Company::Ollama => "ollama",
        }
    }

    fn of(provider: CloudProvider) -> Option<Self> {
        match provider {
            CloudProvider::OpenRouter => Some(Company::OpenRouter),
            CloudProvider::Anthropic => Some(Company::Anthropic),
            CloudProvider::Gemini => Some(Company::Gemini),
            CloudProvider::OpenAi => Some(Company::OpenAi),
            // Speech alone: it answers no question.
            CloudProvider::ElevenLabs => None,
        }
    }
}

/// What the person has said.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct HealthYes {
    /// The assistant may see them, with a model of the person's own.
    pub on: bool,
    /// The moods they logged too.
    pub moods: bool,
    /// And with these companies' models.
    pub companies: Vec<Company>,
}

fn entry(device: &str, company: Company) -> String {
    format!("{device}:{}", company.key())
}

fn first() -> Error {
    Error::Other("Let the assistant see your health figures first.".into())
}

impl HealthYes {
    pub fn read(conn: &Connection, device: &str) -> Result<Self> {
        let on = ASSISTANT_HEALTH.is_on(conn, device)?;
        let mut companies = Vec::new();
        for company in Company::ALL {
            if on && ASSISTANT_HEALTH_TO.is_on(conn, &entry(device, company))? {
                companies.push(company);
            }
        }
        Ok(Self {
            on,
            moods: on && ASSISTANT_MOODS.is_on(conn, device)?,
            companies,
        })
    }

    /// Off takes the yes for the moods and for every company back too, so that a later on starts with the person's own models.
    pub fn switch(conn: &Connection, device: &str, on: bool) -> Result<Self> {
        ASSISTANT_HEALTH.switch(conn, device, on)?;
        if !on {
            ASSISTANT_MOODS.switch(conn, device, false)?;
            for company in Company::ALL {
                ASSISTANT_HEALTH_TO.switch(conn, &entry(device, company), false)?;
            }
        }
        Self::read(conn, device)
    }

    pub fn let_moods(conn: &Connection, device: &str, allow: bool) -> Result<Self> {
        if allow && !ASSISTANT_HEALTH.is_on(conn, device)? {
            return Err(first());
        }
        ASSISTANT_MOODS.switch(conn, device, allow)?;
        Self::read(conn, device)
    }

    pub fn let_company(
        conn: &Connection,
        device: &str,
        company: Company,
        allow: bool,
    ) -> Result<Self> {
        if allow && !ASSISTANT_HEALTH.is_on(conn, device)? {
            return Err(first());
        }
        ASSISTANT_HEALTH_TO.switch(conn, &entry(device, company), allow)?;
        Self::read(conn, device)
    }

    /// Whether this company may be told the figures, by a question or by reading an answer with them aloud.
    pub fn lets(&self, provider: CloudProvider) -> bool {
        self.on && Company::of(provider).is_some_and(|c| self.companies.contains(&c))
    }

    /// The models that may be told the figures, or `Err` with the whole plan when none may. `handed_on`: the
    /// person's own server says that it hands its model on to somebody else's.
    pub fn narrow(&self, plan: Plan, handed_on: bool) -> std::result::Result<Plan, Box<Plan>> {
        plan.only(
            |model| {
                self.on
                    && (!(handed_on || names_a_cloud_model(model))
                        || self.companies.contains(&Company::Ollama))
            },
            |provider| self.lets(provider),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const ANOTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn each_yes_is_for_one_computer_and_one_company_and_off_takes_them_all_back() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
        let none = HealthYes {
            on: false,
            moods: false,
            companies: Vec::new(),
        };
        assert_eq!(HealthYes::read(&conn, ME).unwrap(), none);
        let gemini = Company::Gemini;
        assert!(HealthYes::let_company(&conn, ME, gemini, true).is_err());
        assert!(HealthYes::let_moods(&conn, ME, true).is_err());

        let yes = HealthYes::switch(&conn, ME, true).unwrap();
        assert!(yes.on && !yes.moods && yes.companies.is_empty());
        assert!(HealthYes::let_moods(&conn, ME, true).unwrap().moods);
        let yes = HealthYes::let_company(&conn, ME, gemini, true).unwrap();
        assert_eq!(yes.companies, [gemini]);
        assert_eq!(HealthYes::read(&conn, ANOTHER).unwrap(), none);
        HealthYes::switch(&conn, ANOTHER, true).unwrap();
        assert!(HealthYes::read(&conn, ANOTHER)
            .unwrap()
            .companies
            .is_empty());

        assert_eq!(HealthYes::switch(&conn, ME, false).unwrap(), none);
        let again = HealthYes::switch(&conn, ME, true).unwrap();
        assert!(!again.moods && again.companies.is_empty());
        HealthYes::let_company(&conn, ME, gemini, true).unwrap();
        crate::location::opt_in::all_off(&conn).unwrap();
        assert_eq!(HealthYes::read(&conn, ME).unwrap(), none);
    }
}
