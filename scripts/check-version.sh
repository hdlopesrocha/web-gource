#!/usr/bin/env bash
# Validate that a release tag matches the repository version and changelog.
#
# Usage: scripts/check-version.sh [tag]
#   tag defaults to v<package.json version>; pass vX.Y.Z in CI to verify a tag.
#
# Environment:
#   RELEASE_ROOT    directory containing package.json / package-lock.json
#                   (default: repository root; CI may point at a checked-out tag)
#   CHANGELOG_FILE  changelog to inspect (default: $RELEASE_ROOT/CHANGELOG.md)
#   GITHUB_OUTPUT   when set, exports version and version_code outputs.
set -euo pipefail

ROOT="${RELEASE_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$ROOT"

if [ ! -f package.json ]; then
  echo "check-version: package.json not found in $ROOT" >&2
  exit 1
fi

VERSION="$(node -p "require('./package.json').version")"
TAG="${1:-v$VERSION}"
CHANGELOG="${CHANGELOG_FILE:-$ROOT/CHANGELOG.md}"

if [ "$TAG" != "v$VERSION" ]; then
  echo "Tag '$TAG' does not match package.json version 'v$VERSION'." >&2
  exit 1
fi
if ! node -e "
  const v = process.argv[1];
  const re = /^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?$/;
  if (!re.test(v)) process.exit(1);
" "$VERSION"; then
  echo "Invalid package.json version '$VERSION' (expected MAJOR.MINOR.PATCH[-prerelease])." >&2
  exit 1
fi

# package-lock.json must track the root version too.
if [ -f package-lock.json ]; then
  LOCK_VERSION="$(node -p "const l = require('./package-lock.json'); (l.packages && l.packages[''] && l.packages[''].version) || l.version || ''")"
  if [ "$LOCK_VERSION" != "$VERSION" ]; then
    echo "package-lock.json version ($LOCK_VERSION) does not match package.json ($VERSION)." >&2
    echo "Run 'node scripts/bump-version.mjs $VERSION' to resync." >&2
    exit 1
  fi
fi

if [ ! -f "$CHANGELOG" ]; then
  echo "Changelog not found at $CHANGELOG." >&2
  exit 1
fi
if ! grep -qE "^## \\[${VERSION//./\\.}\\]" "$CHANGELOG"; then
  echo "CHANGELOG.md has no '## [$VERSION]' section (looked in $CHANGELOG)." >&2
  exit 1
fi

VERSION_CODE="$(node -e "
  const m = process.argv[1].match(/^(\\d+)\\.(\\d+)\\.(\\d+)/);
  console.log(Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]));
" "$VERSION")"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "version=$VERSION"
    echo "version_code=$VERSION_CODE"
  } >> "$GITHUB_OUTPUT"
fi

echo "Version OK: $VERSION (tag $TAG, Android versionCode $VERSION_CODE)"
