# Changelog

All notable changes to Web Gource are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/). Release notes are extracted from the
matching `## [version]` section by the GitHub Release workflow.

## [Unreleased]

Changes queued for the next release go here. Add the new version section with its
release date when preparing a release.

## [1.0.6] - 2026-12-28

### Fixed

- XR/VR/AR visibility and framing: the repository plane is now a visible tabletop
  plane parallel to the walking floor at 1.0 m height, fixed 1.8 m ahead of the
  initial walking-plane origin, instead of lying out of view at floor level
  beneath the user. The in-scene XR dashboard was reduced in size/distance so it
  no longer fills the entire view, fallback stereo VR hides the desktop DOM
  overlays and shows a minimal Exit/recalibrate HUD, and native ARCore keeps a
  pending camera-permission flow alive across activity pauses.

## [1.0.5] - 2026-12-28

### Fixed

- Clicking an active fallback VR/AR button now exits that mode instead of
  immediately restarting it (stereo VR, native ARCore AR and the AR camera
  overlay all toggle off cleanly from the toolbar and in-scene controls).

## [1.0.4] - 2026-12-28

### Fixed

- Enabled working VR/AR instead of disabling the controls when WebXR is unavailable (including the Android
  WebView APK): VR falls back to gyroscope-tracked side-by-side stereo rendering; AR/XR AR uses optional native
  Android ARCore camera preview + pose/projection/floor streaming behind the transparent WebView, falling back to
  the page camera overlay when ARCore is unavailable. Toolbar and Settings buttons stay enabled and report the
  active fallback. WebXR-capable browsers continue to use full WebXR 6DoF VR/AR.

## [1.0.3] - 2026-12-28

### Fixed

- WebXR/VR/AR world anchoring: the repository plane now sits on the walking
  floor plane (`z = 0`) centred at the scene origin, initial calibration maps
  the reference-space origin and axes directly onto it, and the default Origin
  view starts on that plane instead of a raised tabletop standoff. AR now
  prefers `local-floor`/`bounded-floor` when available so its walking plane
  matches the real floor. The rig transform cache is invalidated on session
  entry/exit so re-entering with the same pose always applies the fresh
  calibration.

## [1.0.2] - 2026-12-28

### Fixed

- Retry HTTP responses whose 2xx body is truncated or malformed JSON (for
  example a dropped connection on a deep commit-list page) using the normal
  backoff budget, and bypass potentially corrupt cached bodies with
  `cache: 'reload'` on retries. Aborts while reading a response body are now
  reported as cancellations instead of malformed JSON errors.

## [1.0.1] - 2026-12-28

### Fixed

- Android WebView now allows HTTP caching of bundled assets: content-hashed
  JS/CSS assets use immutable one-year `Cache-Control` headers and `index.html`
  revalidates with an APK-version ETag (`If-None-Match` → `304 Not Modified`),
  while `LOAD_DEFAULT` keeps WebView's disk cache enabled for API requests.
  Repeated launches reuse the installed web bundle instead of re-requesting it.

## [1.0.0] - 2026-12-28

### Added

- Complete Android app (`android/`) bundling the same Vue 3 + Three.js web build
  offline at a secure `appassets.androidplatform.net` origin, with native
  rotation-vector gyroscope head tracking, camera/microphone runtime permissions
  for page AR and microphone music, Android document picker for MP3 uploads,
  chunked Downloads export for WebM/MP4 videos, clipboard bridge, immersive
  fullscreen, hardware Back handling and branded launcher/loading screen.
- Native WebXR 6DoF tracking and physical locomotion for immersive VR
  (`immersive-vr`) and AR (`immersive-ar`): reference-space probing/fallback,
  Y-up to Z-up quaternion coordinate conversion, calibrated player-rig
  locomotion with movement sensitivity/scale, bounded-floor and user-defined
  play-area boundaries, tracking diagnostics, recalibration, recentering and
  full lifecycle restoration.
- AR camera backdrop mode for the page and WebXR passthrough, ambient
  audio-reactive visuals, deterministic 60 fps WebM/MP4 video export with mixed
  Opus/AAC music, live capture and duration-matched MP3 soundtracks.
- Duration-matched background music (uploading an MP3 stretches/compresses the
  timeline to the track length), multi-project layout, activity heatmaps,
  deterministic 60 fps WebM/MP4 export with mixed Opus/AAC music, live capture,
  full unit/component test suite and WebXR technical report.
