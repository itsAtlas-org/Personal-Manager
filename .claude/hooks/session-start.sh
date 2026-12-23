#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Gets a Claude Code cloud session ready to work on PM (AGENTS.md, "Working in a cloud session").
# Claude Code runs it at every session start, resume, clear and compact (.claude/settings.json) and
# holds the first message until it ends, so each step checks first and does only what is missing.
# It does nothing outside the cloud: a maintainer's own computer is set up by hand (CONTRIBUTING.md).
#
# A step that fails does not stop the ones after it: it leaves a warning and the script still exits
# 0, because Claude Code passes a SessionStart hook's output on only when it exits 0.
set -uo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 0

# Progress goes to stderr. A warning goes to stdout, which Claude Code hands to the session as
# context, so the session knows at once what will not work.
say() { echo "session-start: $*" >&2; }
warn() { echo "session-start: $*"; }

# Lines for the session's own shell: Claude Code runs this file before each of its commands.
if [ -z "${CLAUDE_ENV_FILE:-}" ]; then
  warn "CLAUDE_ENV_FILE is not set, so the session's commands keep the machine's Node and PATH"
fi
remember() {
  if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
    echo "$1" >>"$CLAUDE_ENV_FILE"
  fi
}

# 1. Node 24. The cloud machine's default is Node 22, and package.json asks for 24 or later.
NODE24=/opt/node24/bin
if [ -x "$NODE24/node" ]; then
  export PATH="$NODE24:$PATH"
  remember "export PATH=\"$NODE24:\$PATH\""
fi
node_version=$(node --version 2>/dev/null || echo none)
case "$node_version" in
  v2[4-9].* | v[3-9][0-9].*) ;;
  *) warn "Node is $node_version, not 24 or later: the frontend checks and the mod builds need it." ;;
esac

# 2. Who commits. A clone carries no identity, and a commit must never carry a personal address
#    (CONTRIBUTING.md, "Commit under your own identity").
if ! { git config user.name "Bobby Yu" &&
  git config user.email "127560404+BBYU26@users.noreply.github.com"; }; then
  warn "could not set the commit identity in .git/config; set it before the first commit"
fi

# 3. just, which runs every check (the justfile is their single source of truth). The version is
#    the one the maintainer's machine runs; the checksum is the release's own SHA256SUMS entry.
JUST_VERSION=1.58.0
JUST_SHA256=4a5cc2f53e6f0f8c59092a6cc38291eb729d46a7dd95d3ae582008881b84931d
LOCAL_BIN="$HOME/.local/bin"
case ":$PATH:" in
  *":$LOCAL_BIN:"*) ;;
  *)
    export PATH="$LOCAL_BIN:$PATH"
    remember "export PATH=\"$LOCAL_BIN:\$PATH\""
    ;;
esac

install_just() (
  set -e
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  curl --fail --silent --show-error --location --retry 3 --max-time 120 \
    --output "$work/just.tar.gz" \
    "https://github.com/casey/just/releases/download/${JUST_VERSION}/just-${JUST_VERSION}-x86_64-unknown-linux-musl.tar.gz"
  echo "${JUST_SHA256}  $work/just.tar.gz" | sha256sum --check --strict --quiet
  tar -xzf "$work/just.tar.gz" -C "$work" just
  mkdir -p "$LOCAL_BIN"
  install -m 0755 "$work/just" "$LOCAL_BIN/just"
)

if ! command -v just >/dev/null 2>&1; then
  say "installing just $JUST_VERSION"
  if ! install_just >&2; then
    warn "could not install just $JUST_VERSION, so the checks have to be run by their own commands (see the justfile)"
  fi
fi

# 4. The locked dependencies, installed again only when a file that decides them has changed since
#    the last install that succeeded. The record lives in node_modules, so it goes with it.
hashes=node_modules/.session-start.sha256
if ! sha256sum --check --status "$hashes" 2>/dev/null; then
  rm -f "$hashes"
  say "installing the locked dependencies (npm ci)"
  if npm ci --no-audit --no-fund >&2; then
    sha256sum .claude/hooks/session-start.sh package.json package-lock.json >"$hashes" ||
      rm -f "$hashes"
  else
    warn "npm ci failed, so the checks cannot run until it does; run it again to see why"
  fi
fi

# 5. What this machine lacks for the rest of the gate. Nothing is installed for these here: CI runs
#    the whole gate on every pull request, and AGENTS.md says what to do about each.
missing=()
command -v cargo >/dev/null 2>&1 || missing+=("cargo (the Rust checks)")
command -v ruff >/dev/null 2>&1 || missing+=("ruff (the sidecar's Python checks)")
command -v gitleaks >/dev/null 2>&1 || missing+=("gitleaks (the secret scan)")
if [ "${#missing[@]}" -gt 0 ]; then
  list=$(printf '%s; ' "${missing[@]}")
  warn "not on this machine: ${list%; }. CI runs those checks on the pull request; name the ones you could not run in its body."
fi

exit 0
