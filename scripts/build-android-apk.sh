#!/usr/bin/env bash
# Build the web app, run Android unit tests, then build debug + signed release APKs
# and stage them at the repository root (WebGource-debug.apk / WebGource-release.apk).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME:-}/bin/javac" ]; then
  for candidate in "$HOME/.jdks/jdk-21.0.13.1+2" "/usr/lib/jvm/java-17-openjdk-amd64" "/usr/lib/jvm/java-21-openjdk-amd64"; do
    if [ -x "$candidate/bin/javac" ]; then
      export JAVA_HOME="$candidate"
      break
    fi
  done
fi
export ANDROID_HOME JAVA_HOME

echo "==> Building web app"
npm run build

echo "==> Running Android unit tests + debug build"
(cd android && ./gradlew :app:testDebugUnitTest :app:assembleDebug -PskipWebBuild --no-daemon --console=plain)

cp android/app/build/outputs/apk/debug/app-debug.apk WebGource-debug.apk

echo "==> Building release APK"
(cd android && ./gradlew :app:assembleRelease -PskipWebBuild --no-daemon --console=plain)

if [ -f android/app/build/outputs/apk/release/app-release.apk ]; then
  cp android/app/build/outputs/apk/release/app-release.apk WebGource-release.apk
  echo "Signed release APK: $ROOT/WebGource-release.apk"
elif [ -f android/app/build/outputs/apk/release/app-release-unsigned.apk ]; then
  echo "Release APK is unsigned — add android/keystore.properties to sign it (see README)."
else
  echo "Release APK not found." >&2
  exit 1
fi

ls -lh WebGource-debug.apk WebGource-release.apk 2>/dev/null || true
