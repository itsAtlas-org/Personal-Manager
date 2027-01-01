// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! ```text
//! link-on-phone look                  what this computer's network allows
//! link-on-phone host <folder> <s>     writes the invite to <folder>/code and talks for <s> seconds
//! link-on-phone join <folder> <s>     reads it from there
//! ```

use anyhow::{bail, Result};
use link_on_phone::{look, talk};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_writer(std::io::stderr)
        .init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut out = std::io::stdout();
    match args[..] {
        ["look"] => look(&mut out).await,
        [side @ ("host" | "join"), folder, seconds] => {
            talk(side == "host", folder.into(), seconds.parse()?, &mut out).await
        }
        _ => bail!("look | host <folder> <seconds> | join <folder> <seconds>"),
    }
}
