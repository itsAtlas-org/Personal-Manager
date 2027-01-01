#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Runs the whole trial between two simulated homes: try.sh <name> home|strict|mixed [seconds to hold]
# While it holds, the direct path is cut for 25 seconds with content on its way. Until the link is given up
# the relay gets nothing. After that the two look for each other through it, about 20 KB, and the same
# whatever TRIAL_BODY (the size of a message in bytes, 20000 by itself) is. With TRIAL_TELL=1 the host is
# told of a change of network at the cut, as a phone's app would be, and gives the link up at once.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
name=$1 kind=$2 hold=${3:-}
bin=${TRIAL_BIN:-$here/../engine/target/debug/headless}
dir=$(mktemp -d)
homes=("$here/homes.sh")
unset HTTPS_PROXY HTTP_PROXY https_proxy http_proxy ALL_PROXY all_proxy
"${homes[@]}" up "$name" "$kind"
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true; wait 2>/dev/null || true; "${homes[@]}" down "$name"' EXIT
"${homes[@]}" in "$name" srv "$bin" servers 203.0.113.1 "$dir" 2>"$dir/srv.err" & pids+=($!)
for _ in $(seq 50); do [ -s "$dir/relayed" ] && break; sleep 0.1; done
export TRIAL_SERVERS=$dir
[ -n "$hold" ] && export TRIAL_HOLD=$hold
"${homes[@]}" in "$name" a "$bin" host "$dir" >"$dir/a.out" 2>"$dir/a.err" & a=$!; pids+=($a)
"${homes[@]}" in "$name" b "$bin" join "$dir" >"$dir/b.out" 2>"$dir/b.err" & b=$!; pids+=($b)
if [ -n "$hold" ]; then
  for _ in $(seq 1500); do [ -e "$dir/host-holds" ] && [ -e "$dir/guest-holds" ] && break; sleep 0.2; done
  sleep 5
  before=$(cat "$dir/relayed")
  sleep 1
  echo "relay while open: $(($(cat "$dir/relayed") - before)) bytes in one second" >"$dir/cut"
  before=$(cat "$dir/relayed")
  "${homes[@]}" cut "$name"
  [ -n "${TRIAL_TELL:-}" ] && touch "$dir/host-changed"
  sleep 25
  echo "relay during the cut: $(($(cat "$dir/relayed") - before)) bytes" >>"$dir/cut"
  "${homes[@]}" mend "$name"
fi
wait $a && wait $b || echo "a side failed"
echo "== $kind: $dir"
cat "$dir/a.out"
[ -n "$hold" ] && { cat "$dir/b.out" | tail -12; cat "$dir/cut"; }
exit 0
