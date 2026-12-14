#!/bin/bash
# One TSV line per core: name, repo slug, licence file used, GitHub-detected SPDX id, hint.
# Hint = "mentions-commercial-restriction" if the licence text mentions non-commercial terms (check those by hand).
# Usage (inside the build CT): bash core-licenses.sh [cores.json] [previous.tsv]
#   previous.tsv (optional): reuse its SPDX column instead of calling the GitHub API again
#   (unauthenticated API limit = 60/hour; cores.json has ~56 cores).
# Fix 2026-12-14: cores.json has no "branch" key; an empty TSV field made `read` shift columns
# (tab is IFS whitespace, so empty fields collapse). Every field now gets a "-" placeholder.
set -uo pipefail
CORES_JSON="${1:-${WORK:-/work}/build/cores.json}"
PREV="${2:-}"
jq -r '.[] | [.name, .repo, (if (.license // "") == "" then "-" else .license end)] | @tsv' "$CORES_JSON" |
while IFS=$'\t' read -r name repo lic; do
  slug="${repo#https://github.com/}"; slug="${slug%.git}"
  spdx=""
  if [ -n "$PREV" ] && [ -f "$PREV" ]; then
    spdx=$(awk -F'\t' -v n="$name" '$1==n {print $5; exit}' "$PREV")
  fi
  if [ -z "$spdx" ]; then
    spdx=$(curl -fsS "https://api.github.com/repos/$slug/license" 2>/dev/null | jq -r '.license.spdx_id // "?"' 2>/dev/null)
  fi
  # licence file: the one cores.json names, else try common names on the default branch
  cands="$lic"
  [ "$lic" = "-" ] && cands="LICENSE COPYING LICENSE.txt LICENSE.md COPYING.txt license.txt License.txt docs/license.txt"
  used="-"; txt=""
  for f in $cands; do
    txt=$(curl -fsSL "https://raw.githubusercontent.com/$slug/HEAD/$f" 2>/dev/null | head -c 20000)
    if [ -n "$txt" ]; then used="$f"; break; fi
  done
  hint="-"
  # GPL-2 s.3c says "allowed only for noncommercial distribution" -> ignore that sentence.
  RE='non-?commercial|not for commercial|may not be sold|commercial (use|exploitation) (is|are) (not|prohibited|forbidden)'
  if [ -z "$txt" ]; then hint="no-licence-file-found"
  else
    m=$(echo "$txt" | tr '\n' ' ' | sed -E 's/allowed only for noncommercial distribution//Ig' | grep -oiE ".{0,60}($RE).{0,40}" | head -n 1)
    [ -n "$m" ] && hint="CHECK: ${m//$'\t'/ }"
  fi
  printf '%s\t%s\t%s\t%s\t%s\n' "$name" "$slug" "$used" "${spdx:-?}" "$hint"
done
