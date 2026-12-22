#!/usr/bin/env bash
# verify-gate.sh — end-session landing check (development-standards v1, session-protocol §4 step 6).
# Usage: verify-gate.sh <owner/repo> <sha> "<required job name 1>" ["<required job name 2>" ...]
# Exit 0 only if EVERY required job has a completed check run with conclusion=success on that exact SHA.
# Skipped, neutral, cancelled, missing or in-progress => exit 1 (fail closed). Never treat skipped as green.
set -euo pipefail
[ $# -ge 3 ] || { echo "usage: $0 owner/repo sha 'job name' ..." >&2; exit 2; }
repo="$1"; sha="$2"; shift 2
runs=$(gh api "repos/$repo/commits/$sha/check-runs?filter=latest&per_page=100" \
        --jq '.check_runs[] | [.name, .status, (.conclusion // "none"), .html_url] | @tsv')
ok=1
for job in "$@"; do
  line=$(printf '%s\n' "$runs" | awk -F'\t' -v j="$job" '$1==j' | head -1)
  if [ -z "$line" ]; then echo "MISSING  $job"; ok=0; continue; fi
  status=$(cut -f2 <<<"$line"); concl=$(cut -f3 <<<"$line"); url=$(cut -f4 <<<"$line")
  if [ "$status" = "completed" ] && [ "$concl" = "success" ]; then echo "SUCCESS  $job  $url"
  else echo "BLOCKED  $job  status=$status conclusion=$concl  $url"; ok=0; fi
done
if [ $ok -eq 1 ]; then echo "GATE GREEN on $sha — landing allowed"; exit 0; fi
echo "GATE NOT GREEN on $sha — landing refused"; exit 1
