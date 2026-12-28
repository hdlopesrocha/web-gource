#!/usr/bin/env bash
# Print the CHANGELOG.md section for a release tag to stdout.
#
# Usage: scripts/release-notes.sh vX.Y.Z
# Environment: CHANGELOG_FILE overrides the changelog path.
set -euo pipefail

ROOT="${RELEASE_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
CHANGELOG="${CHANGELOG_FILE:-$ROOT/CHANGELOG.md}"
TAG="${1:?usage: release-notes.sh <tag>}"
VERSION="${TAG#v}"

if [ ! -f "$CHANGELOG" ]; then
  echo "Changelog not found at $CHANGELOG." >&2
  exit 1
fi

NOTES="$(
  awk -v version="$VERSION" '
    BEGIN { capture = 0; started = 0; blanks = "" }
    $0 ~ "^## \\[" version "\\]" { capture = 1; next }
    capture && /^## \[/ { exit }
    capture {
      if ($0 ~ /^[[:space:]]*$/) {
        if (started) blanks = blanks "\n"
        next
      }
      if (blanks != "") { printf "%s", blanks; blanks = "" }
      started = 1
      print
    }
  ' "$CHANGELOG"
)"

if [ -z "$NOTES" ]; then
  echo "No CHANGELOG.md section found for version $VERSION." >&2
  exit 1
fi

printf '%s\n' "$NOTES"
