# Web Gource

A browser-based, WebGL-powered reimplementation of [Gource](https://gource.io/): paste one or more
public repository URLs and watch their histories grow side by side in one animated 3D map —
folders branching like trees, files and folders rendered as lit spheres sized by their real file
size, authors flying between the files they touch, and activity bursts coloured by add / modify /
delete / rename. Drag with the mouse to orbit around the scene.

Nothing is cloned, uploaded, or built on a server. Commit history is read straight from the
hosting provider's REST API in the browser, normalized into a timeline, and rendered with an
independently written Three.js renderer.

![Web Gource visualizing a repository as a 3D map of spheres sized by file size](docs/screenshot.png)

```
one or more repository URLs   →   animated 3D map of their histories
```

**Live:** <https://hdlopesrocha.github.io/web-gource/> — the published build is the same code as
`master`; the three-project synthetic demo works offline, and real repositories are fetched straight
from the host API in your browser.

## Quick start

```bash
npm install
npm run dev          # https://localhost:5173
```

`npm run dev` generates a self-signed certificate in `.cert/` on the first run and serves Vite over
HTTPS on every network interface. Open `https://localhost:5173` locally, or the **Network** URL Vite
prints from a phone, headset or another machine (for example `https://192.168.0.219:5173`). Browsers
warn that the certificate is self-signed; accept the warning for development, or import
`.cert/dev.crt` into your trust store. Reaching the server from outside your LAN also requires the
usual firewall/router port forwarding.

The certificate covers `localhost`, `127.0.0.1`, the machine's hostname and its current LAN IPv4
addresses. After changing networks, run `npm run cert:dev` and restart the dev server to regenerate
it.

Other scripts:

```bash
npm run build        # type-check + production bundle (dist/)
npm run preview      # serve the production build
npm run cert:dev     # regenerate the self-signed development certificate
npm test             # unit + component tests (mocked APIs, no network)
npm run test:api     # opt-in integration tests against the real GitHub API
npm run typecheck    # vue-tsc only
npm run android:apk  # build web + Android unit tests + debug & signed release APKs
npm run android:build  # build web + debug APK
npm run android:test   # Android JVM unit tests
```

`npm run test:api` spends API quota; set `GITHUB_TOKEN` to use an authenticated quota and
`WEB_GOURCE_TEST_REPO` to test against another repository.

## Publishing

The site is a static build published to the `gh-pages` branch:

```bash
npm run deploy        # build, then publish dist/ to gh-pages
```

`scripts/deploy-gh-pages.sh` builds the project and copies `dist/` into a throwaway worktree of an
orphan `gh-pages` branch, so `dist/` is never committed and the source history is never rewritten.
It adds `.nojekyll` (so every asset is served verbatim), commits, and force-pushes the branch
(`DEPLOY_REMOTE=...` and `DEPLOY_BRANCH=...` override the defaults). Vite is configured with a
relative `base`, so the same build works both from a domain root and from a project subpath.

On GitHub, Pages must point at the branch once: **Settings → Pages → Source: Deploy from a branch
→ `gh-pages` / `(root)`**. The build then appears at `https://<user>.github.io/<repo>/`.

## Android app

Web Gource ships as a native Android app (`android/`) that bundles this exact web build offline at a secure
`https://appassets.androidplatform.net` origin. There is no separate Android product UI: the web app in `src/`
is the single source of truth, and the Kotlin/Java shell supplies the platform capabilities Android WebView
cannot expose to a normal page.

- **Signed release APK:** <https://github.com/hdlopesrocha/web-gource/releases/latest/download/WebGource-latest.apk>
- **Releases:** <https://github.com/hdlopesrocha/web-gource/releases>
- **Package:** `com.hdlopesrocha.webgource` · **label:** Web Gource · **minSdk 26** (Android 8.0) · **compile/target SDK 35**
  · Gradle 8.10.2 / AGP 8.8.1 · Java 17+ · no AndroidX runtime dependencies.
- **Local prebuilt artifacts:** `WebGource-release.apk` (signed) and `WebGource-debug.apk` (debug) at the repository
  root are refreshed by `npm run android:apk` / `make android-release`. Public downloads always use the latest
  GitHub Release alias `WebGource-latest.apk` (byte-identical to `WebGource-vX.Y.Z.apk`, with
  `WebGource-vX.Y.Z.apk.sha256` checksums).

### What the Android shell adds

The Android app is a WebView shell (same architecture as Open Sky VR / Nostr Pub) with native bridges:

* **Offline-first secure asset hosting and caching** — the built `dist/` is copied into APK assets (`assets/www`)
  during Gradle `preBuild`; `WebAssets.java` serves it at `https://appassets.androidplatform.net` with correct MIME
  types, SPA extensionless fallback, nosniff headers, and rejection of `..`/APK paths. Content-hashed Vite files
  under `/assets/*` are served with `Cache-Control: public, max-age=31536000, immutable`; `index.html` is served with
  `Cache-Control: public, max-age=0, must-revalidate` plus a strong `ETag` and handles `If-None-Match` with `304 Not
  Modified`. Together with WebView's normal `LOAD_DEFAULT` cache policy, repeated app launches reuse the bundled
  assets and only revalidate the small shell instead of refetching/reparsing the JS/CSS bundle; API responses keep
  using WebView's HTTP cache and the web app's persistent IndexedDB request cache. IndexedDB/localStorage, WebGL,
  Canvas, Web Audio and fetch therefore run on a secure HTTPS origin without any web server on the phone.
  GitHub/GitLab API requests go directly from the WebView with the normal `INTERNET` permission and CORS rules.
* **Native Android ARCore AR + stereo VR fallback** — `NativeArController.java` optionally starts an ARCore
  session (`com.google.ar:core`, Google Play Services for AR requested on demand), renders the rear camera preview
  to a TextureView behind the transparent WebView, and streams ARCore view/projection matrices plus floor height
  to `window.__webGourceNativeArPose`. The web app places the repository XY plane on that floor and maps the camera
  through the same Y-up→Z-up conversion, so objects remain fixed on the walking plane. When ARCore is unavailable
  the camera overlay remains available. `Engine` fallback VR renders side-by-side stereo via
  `SceneRenderer.renderStereo`, driven by the existing gyroscope/rotation-vector head tracking; no WebXR is needed.
* **Native gyroscope head tracking** — `SensorManager` rotation vector (or game rotation vector fallback) is
  converted with `SensorManager.getQuaternionFromVector` and streamed to
  `window.__webGourceNativeOrientation(x, y, z, w, screenAngleDegrees)` at game rate. The web app's existing
  `DeviceOrientationController` consumes it through `pushNativeQuaternion` when **Settings → Camera → Head
  tracking** is enabled (including screen-rotation roll), and the sensor stream is switched on/off from the web
  toggle via `WebGourceAndroid.setOrientationEnabled` so it is not left running when unused. This uses the same
  orientation/calibration math as the browser gyroscope path.
* **Camera and microphone runtime permissions** — `WebGourceChromeClient.onPermissionRequest` only trusts the
  bundled HTTPS app host and grants `RESOURCE_VIDEO_CAPTURE` / `RESOURCE_AUDIO_CAPTURE` after requesting Android
  `CAMERA` / `RECORD_AUDIO` permissions. This powers the web app's **AR** page camera overlay and the **Music →
  Microphone** audio-reactive source; denied/partial grants are handled cleanly without leaving pending requests.
* **MP3 picker** — `onShowFileChooser` opens Android's document picker (`audio/*` for the MP3 accept list;
  generic file chooser for other inputs) and forwards content URIs to the web file input, so **Settings → Music**
  upload works identically to the browser.
* **Video/export downloads** — Android WebView cannot save `blob:` links directly. The web
  `src/platform/downloads.ts` detects `window.WebGourceAndroid` and streams the Blob to
  `beginDownload(filename, mime)` / `appendDownloadChunk(base64)` / `finishDownload()` / `abortDownload()` in 48 KiB
  chunks; the native side saves to the public **Downloads** collection through `MediaStore` on Android 10+ (API 29+)
  and app-specific external Downloads on API 26–28, with a toast and JSON result. HTTP(S) links still fall back to
  `DownloadManager`; normal browsers keep the regular `<a download>` path.
* **Clipboard, immersive fullscreen, haptic and Back** — `readClipboard()` provides a reliable fallback for the token
  field's Paste button; `setFullscreen` / `isFullscreen` drive edge-to-edge immersive mode and the toolbar
  fullscreen control; `haptic()` is available for native feedback; hardware **Back** calls the web
  `window.__webGourceHandleBack()` to close Help/Settings/Authors/Activity panels, leave the stage or stop page AR
  before finishing the activity. External links open in the system browser. The app keeps the screen on, supports
  display cutouts and dispatches window resize on orientation/config changes. A branded adaptive launcher icon,
  loading screen and dark edge-to-edge Material theme are included.
* **Lifecycle** — `onResume`/`onPause` pause/resume WebView timers and unregister sensors; `onDestroy` denies pending
  permissions/file callbacks, aborts any download, unregisters sensors, removes the JS interface and destroys the
  WebView. `onConfigurationChanged` avoids activity recreation and updates layout.

### Android limitations and compatibility

* **WebXR requires a WebXR-capable browser, with automatic fallbacks elsewhere.** Android WebView does not expose
  `navigator.xr` immersive sessions, so the Android app enables working non-WebXR fallbacks instead of disabling the
  buttons: **VR** enters gyroscope-tracked side-by-side stereo VR (using the native rotation-vector stream), while
  **AR / XR AR** uses native Android **ARCore** motion tracking with the rear camera preview behind the transparent
  WebGL scene and a floor-plane-anchored repository (falling back to the camera overlay if ARCore is unavailable).
  In browsers without WebXR the same stereo VR and camera-AR fallbacks are enabled, and a WebXR-capable browser
  (such as Chrome on an ARCore/WebXR device or a standalone headset browser) still uses full WebXR 6DoF VR/AR at
  <https://hdlopesrocha.github.io/web-gource/>.
* Android WebView version and device GPU/encoder determine WebGL 2 performance and whether WebCodecs deterministic
  export or live `MediaRecorder` capture is offered; the UI probes capabilities at runtime and reports unsupported
  encoders exactly as in the browser rather than faking a file. MP4 availability depends on the device AVC/AAC
  encoders; WebM is preferred when available.
* The Android app is not a native Vulkan/Kotlin engine port: rendering, simulation, timeline and UI intentionally
  remain the shared Vue/TypeScript/Three.js code so Web and Android stay feature-identical. No companion device,
  backend or external tracking service is added.
* Automated validation covers the web suite, Android JVM unit tests (`PlatformUtilsTest`), Android lint, debug and
  signed release APK builds, APK signature verification and asset inspection. Physical-device behaviour (WebView
  WebGL/WebCodecs, ARCore camera, rotation-vector sensors, file picker/downloads and permissions) requires manual
  testing on target Android hardware; no physical Android device or emulator was available in the build environment.

### Build and install the Android app

Prerequisites: Node 20+ (Node 22 recommended), **JDK 17 or newer** (`JAVA_HOME` containing `javac`), Android SDK
**platform 35 + Build-Tools 35.0.0** (`ANDROID_HOME` or `android/local.properties` with `sdk.dir=...`).

```bash
# From the repository root — web build + Android JVM tests + debug + signed release APK:
npm run android:apk
# or Make targets:
make android-debug      # web build + debug APK -> ./WebGource-debug.apk
make android-release    # web build + signed release APK -> ./WebGource-release.apk
make android-test       # Android JVM unit tests
make android-lint       # Android lintDebug
# Install + launch on a connected device/emulator:
make android-install
# or directly:
cd android && ./gradlew :app:assembleDebug -PskipWebBuild
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.hdlopesrocha.webgource/com.hdlopesrocha.webgource.MainActivity
```

The Gradle `preBuild` step runs `npm run build` and syncs `dist/` into generated `assets/www`; use
`-PskipWebBuild` to reuse an existing `dist/`. Release signing is configured locally with a git-ignored
`android/keystore.properties` and a keystore under `android/keystore/`:

```properties
storeFile=keystore/webgource-release.jks
storePassword=…
keyAlias=webgource
keyPassword=…
```

Without it Gradle still produces `app-release-unsigned.apk` (never publish unsigned builds). The GitHub Actions
workflow `.github/workflows/release.yml` publishes signed releases using the `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` secrets (or the committed signed
`WebGource-release.apk` fallback at the tagged release) as `WebGource-vX.Y.Z.apk`, `WebGource-latest.apk` and
`WebGource-vX.Y.Z.apk.sha256`. Implementation details, parity matrix and change details are in
[docs/ANDROID_MIGRATION.md](docs/ANDROID_MIGRATION.md). Versioning helpers:
`node scripts/bump-version.mjs X.Y.Z`, `bash scripts/check-version.sh vX.Y.Z`, `bash scripts/release-notes.sh vX.Y.Z`.

## Using it

1. Paste a repository URL — `https://github.com/owner/repository`, `owner/repository`,
   `git@github.com:owner/repository.git` and GitHub Enterprise / GitLab URLs all work.
2. Use **Add repository** to add another row and the **✕** button to remove one. Each filled row is
   its own project; the examples fill an empty row, or add a new one when every row is in use. With
   more than one row filled, the primary button reads **Load N repositories**.
3. Optionally add a token (see below) for a much larger quota and private repos. Tokens are per host;
   when the rows span several providers, a **Token host** selector appears so the token field edits
   one host at a time.
4. Press **Load Repository** — or **Load N repositories** when several rows are filled. Commit
   metadata is fetched first, then file changes are hydrated in small batches. A single repository
   starts visualizing as soon as its first batch is ready. Multi-repository runs download every row
   in parallel, merge the commits chronologically, and open the stage once the complete timeline is
   ready.
5. Play with it: scrub, seek, filter, and export a video.

### Multiple projects

The landing page can load several repositories into one shared scene. **Add repository** adds a row,
the **✕** button removes one, and the primary button becomes **Load N repositories** once more than
one row is filled. The Examples area also has **Fill 5 repositories**, which replaces the rows with
the `hdlopesrocha/lithos-engine`, `hdlopesrocha/vulkan-engine`, `hdlopesrocha/opencode-talk`,
`hdlopesrocha/web-gource`, and `hdlopesrocha/infinity-edge-web` samples in one click, oldest
repository first (it fills the form without starting a load). A single row still loads exactly as
before, with unscoped paths and authors.

Each project keeps its own file tree and its own author instances, so identical paths or the same
contributor in two repositories never collide. Paths are prefixed with `owner/name/`, and the same
person appears once per project — the Authors panel counts **author instances** and badges each with
its project. Authors are identified by their login and commit email: two people who share a username
but use different emails each get their own avatar and colour, and different logins sharing an email
also stay separate, while a display-name change from the same account remains one author. Hiding an
author hides that instance only in its project; the same person in another project stays visible.
Each repository is laid out as its own minimal volume directly under the scene root, with every file
and folder inside it. Projects occupy stable, evenly spaced slots on a ring; the ring widens evenly as
volumes grow, so groups never push each other around or merge into one cluster. The stage header
reports the repository/project count, and Settings → Data lists each project's commit and author
counts.

Repositories download in parallel. A single repository still streams live while it loads; a
multi-repository run waits for every source to settle, merges all commits into one chronological
timeline, and then starts playback from the beginning. Every project therefore joins at its own first
commit date and the animation ends only after the newest event in the merged history. Tokens are per
host, and a **Token host** selector appears when the rows span providers. A failed
repository does not abort the others: the successful projects stay loaded, a warning names the
failure, and the status reads **Ready · N of M repositories failed**. Downloads from a multi-project
run use an `N-repositories` name.

### Exporting video

Two export modes live in Settings → Recording:

**Deterministic render (default).** The animation is rendered frame by frame from
simulated time `t = 0` to the end of the timeline at **exactly 60 fps**, following
the **playback speed selected in the app**, so the file does not depend on how
fast the machine is:

* every frame advances the simulation by `speed / 60 s` and the commit index is
  derived from that time, so every frame is the same on every machine — a slow
  machine just takes longer (a 51 s animation at 4× rendered in software here
  took ~105 s of wall clock and produced the same 765 frames as a fast one);
* the video **contains the panels**: the info panel (date, commit subject, author,
  the files it changed with sizes, tree statistics, who is working now) in the
  bottom-left, the timeline histogram along the bottom, the overview (minimap) with
  its heading and the directories/files/authors legend in the bottom-right corner,
  and the activity charts — commits per weekday and hour, plus the sliding
  contribution calendar — in the right column. The overview is drawn by the same
  `MinimapDrawer` the on-screen panel uses, so the exported map and the panel cannot
  drift apart, and all four rectangles come from one pure layout function
  (`overlayLayout`) that reserves space for each panel, which is what keeps them from
  overlapping at any frame size — 720p, 1080p and portrait included;
* frames are drawn by the existing WebGL pipeline (`Engine.renderExportFrame`),
  at the resolution you pick, with the camera stepping on a fixed frame cadence
  rather than a wall clock;
* each frame is wrapped in a `VideoFrame` and handed to the browser's
  **WebCodecs** encoder, which is asked for a hardware implementation first and
  falls back to software (`prefer-hardware` → `no-preference` → `prefer-software`);
* frames are never accumulated: each one is encoded and released before the next
  is drawn, and the encoder queue is kept under a few frames, so memory stays
  flat for long exports. Only the compressed stream is retained;
* **WebM (VP9)** is the default output; **MP4 (H.264)** is offered when the
  browser has an AVC encoder. Containers are written in this repository
  (`src/engine/export/webm.ts`, `mp4.ts`) — no muxer dependency, and the track
  declares the export's frame duration so players report the real frame rate;
* **background music is mixed into the file** when a track is loaded: the MP3 is
  decoded once and resampled to the video's exact length — one pass across the
  matched animation at 1×, looping only if faster playback shortens the video —
  faded in and out on the animation clock, and encoded as **Opus** for WebM or
  **AAC** for MP4. Audio and video end on the same frame;
* progress reports frames rendered, the total frame count, and the simulated
  time reached; cancelling stops cleanly and leaves the session where it was;
* at the end the encoder is flushed and the container is finalised (cluster
  flush, duration patched, MP4 durations patched), so the file is playable and
  contains every frame. `ffprobe` on a 51 s export at 4× reports `vp9`/`h264`,
  `1280x720`, `29999/500` (60 fps), `765` frames, `duration=12.750000`.

The *rendering* is deterministic; the encoder itself is not required to be
bit-exact (parallel VP9/H.264 encoders may vary by a few bytes), so two runs
produce the same frames and duration, not necessarily identical files.

**Live capture.** The older `MediaRecorder` + `captureStream` path samples the
composited frame in real time at 60 fps, following the same playback speed. It can
capture manual panning and zooming and includes the same panels, but the wall
clock decides how many frames reach the file — use the deterministic render when
the result has to be reproducible.

Both modes share the frame rate (60 fps) and the speed: there is no separate
recording speed setting, because the video should look like what you are watching.

### Background music

**Settings → Music** accepts an MP3. Uploading a track sets the animation length to the
track's exact duration: the schedule is stretched or compressed so the timeline ends when
the song ends (`animation duration === MP3 duration`), and every later timeline rebuild
(filters, pacing changes, reloads) keeps that length while the track stays loaded. Removing
the track (or failing to decode a replacement) restores the pacing-derived duration. At 1×
the song plays once from the first frame to the last; playback speed still scales the
wall-clock and exported video time, with the track looping in the container when faster
playback shortens the video. The tab also has a volume control and independent
fade-in/fade-out lengths (0–10 s each):

* the fade-out always finishes with the final animation frame, so the last
  frame is silent; fade lengths are measured in video seconds, so they behave
  the same at any playback speed in the app and in the exported file;
* live playback follows the animation clock: pausing keeps the track position,
  and seeking, restarting or reaching the end re-seeks to the matching point
  (accounting for playback speed); a browser that blocks autoplay retries
  when you press Play;
* deterministic exports decode the MP3 once and render the faded audio into the
  container to the video's exact length, so the audio track cannot drift from
  the picture and at 1× spans exactly one pass of the track;
* live capture mixes the same envelope through Web Audio into `MediaRecorder`
  when the selected format can carry audio; if it cannot, the recording is
  video-only rather than failing;
* WebM uses Opus and MP4 uses AAC. If the browser has no encoder for the chosen
  audio codec, the export stops with an explanatory message — choose WebM or
  remove the track (Chrome on Linux, for example, currently has no AAC encoder);
* the uploaded file is kept for the current browser session only. Volume and
  fade lengths are remembered; the audio itself never leaves the browser.

**The microphone** can stand in for the MP3 file: the same tab has an **Audio source** choice of
*MP3 file* or *Microphone*. The microphone is opened with echo cancellation, noise suppression and
automatic gain control disabled, analysed live with the same bands, FFT size, smoothing and clap
detection as the file path, and fed through a gain node that carries the same fade-in/fade-out
envelope — so the reactive visuals keep fading in and out with the recording in either mode. Nothing
is routed to the speakers (no monitoring, no feedback). Live capture mixes the faded microphone into
the recording instead of the file audio, while the deterministic frame-by-frame export is
**video-only** in microphone mode, because a live input cannot be replayed identically twice.
Switching back to the file stops the microphone tracks and closes its audio context; a denied
permission leaves the file source selected and reports why.

**Audio-reactive visuals** are on by default and can be switched off in the same
tab. The decoded track is analysed once with an FFT (no `AnalyserNode`, so the
result does not depend on the machine's real-time performance) into a few
envelopes sampled every ~21 ms:

* **bass** (25–150 Hz) rotates the plasma's hue and makes it
  breathe;
* **claps** — short transients in 1.8–5.8 kHz — cycle and flash the file
  colours, so the palette changes with the beat;
* **low mids** (150–400 Hz) tint the folder spheres, and the **midrange**
  (400–2000 Hz) brightens the branch lines;
* the **vocal range** (300–3400 Hz) makes the author avatars and their halos
  pulse.

Live playback samples the position of the audio element, so the
reaction matches what is actually heard. Deterministic exports sample the same
envelopes at the video timestamp (and apply the same fade envelope), so exported
frames are reproducible. Switching the toggle off only stops the reaction; the
track keeps playing and is still included in recordings and exports.

### Ignoring folders

Repositories contain trees nobody wants to watch — `node_modules`, `vendor`, `third_party`,
generated output. **Settings → Filters** has an **Ignored folders** list that removes them:

| entry | hides |
| --- | --- |
| `third_party` | any folder with that name, at any depth, case-insensitively |
| `third*` | folders matching the glob (`third_party`, `third-party`, `thirdparty`) |
| `src/vendor` | that one path (and everything under it) |

Folders only: a *file* named `third_party` is untouched, and the last segment of a path is always
treated as the file. Entries are trimmed and deduplicated, so a pasted list works the same on every
host.

**Hidden folders** have a toggle of their own in the same tab (on by default): any folder whose name starts with a dot —
`.github`, `.vscode`, `.husky`, `.cache`, `.idea` — is tooling rather than code, so it stays out of the
visualization. Hidden *files* are left alone: a root `.gitignore` or a `.eslintrc.json` still appears, because
the filter only ever looks at directory segments. `.*` is not an ignore-list entry, precisely because it would
read as a glob that matches every folder.

Ignoring filters **file changes, not commits**: a commit that only touched ignored folders still
plays (its author and message are history), it simply has no files to highlight, and its
additions/deletions are recomputed from the changes that remain — the counters never include hidden
trees. A rename that moves a file *out* of an ignored folder is kept as an addition, because the old
path is not part of the visualization. The list is stored locally and survives a reload;
**Clear every filter** (in Settings → Filters or the Authors panel) empties it along with the hidden-folder
toggle, the author and the date filters. Per-author toggles and the date range stay in the Authors panel
(`A`); the folder filters live in Settings → Filters.

### Personal access tokens

Tokens are optional, never required for public repositories, and always stored locally in the
browser — there is no backend.

* The field is **always editable**, including before a repository URL is known: type or paste a
  token, then paste the URL, and the token is attached to the matching host automatically.
* A **Paste** button reads the clipboard directly where the browser allows it; native
  `Ctrl`/`Cmd`+`V` works too (nothing in the app intercepts paste).
* Pasted values are cleaned up: spaces, line breaks, zero-width characters and an accidental
  `Bearer ` prefix are removed.
* Host attribution uses the token prefix — `ghp_…` / `github_pat_…` for GitHub,
  `glpat-…` / `glrt_…` for GitLab — and a token is **never** sent to a different
  host. Unrecognised tokens are kept until the URL identifies the host.
* Tokens are committed on blur, on Enter, or shortly after typing stops, so a half-typed token is
  never stored. Focusing the field selects the existing value, so one paste replaces it.
* The last repository URL and every token are restored after a page reload.
* A token added mid-session (Settings → Data → Access token) can be applied with
  **Reload repository with this token**: cached commits cost no quota, so this mainly fills in the
  file changes that were skipped when the limit was reached.

### Keyboard and mouse

| Input | Action |
| --- | --- |
| `Space` | Play / pause |
| `←` / `→` | Previous / next commit |
| `Shift` + `←` / `→` | Seek 5 seconds |
| `Home` / `End` | Jump to the start / end |
| `+` / `-` | Faster / slower |
| `R` | Restart playback |
| `C` | Reset the camera to the default 3D view |
| `L` | Toggle labels |
| `M` | Toggle the minimap |
| `A` | Toggle the authors panel |
| `S` | Toggle settings |
| `F` | Fullscreen |
| `?` | Help |

The 3D view is a tabletop: the camera up vector is the plane normal (+Z), so a left-drag spins the
camera around the tree and tilting changes the elevation above the plane while the ground recedes
into the distance. Right-drag (or Shift-drag) pans and the scroll wheel zooms around the pointer.
**Reset** (or `C`) returns to the default 3D angle. Manual input pauses the automatic view for a few
seconds.

### Phones and tablets

The stage adapts below **760px** wide and on short landscape phones. The header becomes two rows
so every action stays reachable, notices stack below it, and the playback bar uses a portrait column
or one compact landscape row. Authors, Settings and Activity open as full-width sheets above the
playback bar with independently scrolling bodies; Help and the compact minimap stay available. Safe
area insets keep controls clear of notches and home indicators (`viewport-fit=cover`), and the stage
uses the dynamic viewport height so mobile browser chrome does not clip it. Desktop layout is
unchanged from 900px up.

### Gamepad and head tracking

The camera can also be flown directly, which is what turns the 3D view from a
picture into a place. Both devices are opt-in in **Settings → Camera → Gamepad &
head tracking**, and until one of them is enabled *and* actually reporting,
nothing about the camera changes.

A gamepad (standard mapping) flies a free 6-DOF camera:

| input | action |
| --- | --- |
| left stick | rotate: yaw (left/right) and pitch (away/towards) |
| right stick | roll (left/right) and thrust (away/towards) |
| D-pad | strafe (left/right) and rise / sink (up/down) |
| RT / LT | forward / back thrust (analog, added to the stick) |
| A / cross | recalibrate the head tracking |

Rotation is applied as a quaternion delta in the camera's own frame, so the sticks
behave like a head-mounted rotation and roll is possible at all — an orbit camera
cannot express roll, which is why a pad switches the view into a free mode. The
orbit state is remembered: **Reset** (or simply dragging with the mouse) hands the
camera straight back to the automatic tabletop view, and the automatic follow
never fights the sticks while you fly.

**Head tracking** follows the device's gyroscope: the camera orientation is the
device orientation mapped into the scene, and its up vector is the device's up
rotated by the gyroscope value — so the horizon follows your head instead of
staying glued to the plane. Because the sensor is absolute, a click on the scene
(or the gamepad's A button) **recalibrates** it: the current device pose becomes
the reference and the view does not move, so you can aim the scene exactly at the
orientation you are holding, hand the device to someone else, or turn away and
back, and one click re-aims it without a jump. iOS asks for motion-sensor
permission the first time the toggle is switched on; a refusal is reported in the
panel instead of failing silently.

### WebXR 6DoF tracking, physical locomotion and AR

Technical report: [docs/webxr_6dof_locomotion.pdf](docs/webxr_6dof_locomotion.pdf) (LaTeX source: [docs/webxr_6dof_locomotion.tex](docs/webxr_6dof_locomotion.tex)).

Native WebXR is integrated into the existing Three.js scene. The headset or smartphone browser supplies the
tracked viewer pose each frame; Gource consumes that pose, converts it from WebXR's Y-up tracking space into
the Gource Z-up tabletop, and translates it into physical exploration of the repository. No companion app,
WebSocket/WebRTC link, external tracker, server or accelerometer integration is involved.

#### Requirements and browser/device compatibility

* WebXR requires a **secure context** — HTTPS or `localhost` — and a browser exposing `navigator.xr`.
  `npm run dev` already serves HTTPS with a self-signed certificate (accept it on the device), or use the deployed
  HTTPS site / `npm run preview`.
* Capability detection is runtime-based, not assumed: `navigator.xr.isSessionSupported('immersive-vr')` gates
  VR, `navigator.xr.isSessionSupported('immersive-ar')` gates WebXR AR, and each session probes its reference
  spaces and optional features. Unsupported modes show clear disabled-state explanations.
* **VR (`immersive-vr`)**: desktop PC VR headsets via a WebXR-capable browser (Chrome/Edge) and standalone
  headset browsers that support WebXR. Six degrees of freedom (position + orientation) depend on the headset's
  runtime; 3DoF/emulated-position devices are allowed but labelled **Tracking limited**.
* **AR (`immersive-ar`)**: AR-capable phones/headsets with a WebXR AR runtime (for example Chrome on ARCore
  devices) and immersive-AR support. Not all smartphones support immersive AR; unsupported devices keep the
  non-XR experience and can still use page AR where `getUserMedia` is available.
* **Page AR** (separate from WebXR) needs `navigator.mediaDevices.getUserMedia` and a secure context.
* Browser/mobile support changes frequently and cannot be guaranteed without testing on the target device; see
  the manual test procedure below. The UI never assumes a capability exists merely because `navigator.xr` does.

#### Entering VR / XR AR and the XR interface

The stage toolbar has:

* **VR** — enters/leaves `immersive-vr` when supported (otherwise disabled with the reason in its title).
* **XR AR** — enters/leaves `immersive-ar` passthrough when supported. Inside either session the in-scene header
  has an **AR / VR** switch (when the other mode is supported) and an **Exit VR / Exit AR** button.
* **AR** — the non-WebXR camera AR mode: native Android ARCore floor-tracked pass-through in the APK, or the page
  camera overlay in browsers without WebXR/native AR. Entering a WebXR session releases the page camera.
* When WebXR is not exposed, **VR** automatically enters the gyroscope-tracked side-by-side stereo fallback, and
  **XR AR** routes to native ARCore (Android) or the camera overlay; the toolbar buttons stay enabled with
  explanatory titles instead of being disabled.

Settings → Camera → **WebXR 6DoF tracking & locomotion** mirrors the session controls on desktop/mobile:
**Enter VR**, **Enter XR AR**, **Exit XR**, **Recalibrate position**, **Reset / recenter view**, tracking status and
reference space, movement sensitivity/scale sliders and play-area boundary options. When no WebXR capability is
present it shows an unavailable message instead of controls. Inside a headset the same controls live in the
in-scene **Settings → XR** tab, and the header shows the live tracking state (Ready, Session starting, Tracking,
Tracking limited, Tracking lost, Recovering, Session ended). The floating dashboard, gaze+dwell interaction,
commit cards, activity charts, authors, minimap, timeline/transport and warnings are the same in VR and WebXR AR.

#### Reference spaces and 6DoF tracking

For every active XR animation frame the session reads the actual `XRViewerPose` from the current `XRFrame`
with the active reference space (one pose sample is reused for locomotion and boundary checks), then lets the
existing Three.js WebXR pipeline pose the stereo/AR camera:

* **VR** preference order: `local-floor` (preferred room-scale floor reference) → `bounded-floor` → `local` →
  `unbounded`. If `local-floor` is selected, `bounded-floor` is also queried for play-area bounds when available.
* **AR** preference order: `local-floor` (floor-aligned walking plane where available) → `bounded-floor` →
  `local` (viewer-relative fallback) → `unbounded`.
* If no reference space can be requested, session startup fails cleanly with an error and no partial XR state.
* Optional session features are requested as optional (`local-floor`, `bounded-floor`, `unbounded`); required
  features are empty so optional capability refusals do not block session entry.
* `reset` events on the active/bounded reference spaces, `visibilitychange` suspension/resume, tracking loss
  (`null` pose or runtime exception), `emulatedPosition` orientation-only poses, session end and device-driven
  termination are handled. On a reset or recovery the player is re-anchored to the new tracking coordinates
  while keeping the current virtual camera position/heading continuous.
* While a WebXR session is presenting, the desktop gyroscope and gamepad camera controllers are suspended so
  they cannot compete with WebXR. The camera's local transform is never overwritten by Gource's orientation
  controller; Three.js receives the platform's pose for each eye. On exit/session end every scene transform,
  camera projection/up/near/far/fov/aspect, renderer flag, listener and store flag is restored, so normal mouse,
  keyboard, gamepad and gyroscope behaviour resumes; re-entering starts from a fresh calibration/state.

#### Coordinate conversion

Gource's tabletop is **Z-up** (XY repository plane, +Z vertical, +Y forward towards the tabletop); WebXR is
**Y-up** (viewer initially looks along −Z, +X right, +Y up/floor normal). Both are right-handed, so conversion is
a proper quaternion rotation — no reflection or Euler-angle conversion:

```
R = Rx(+90°)
(x, y, z)_XR -> (x, -z, y)_Gource
forward (-Z) -> +Y,  right (+X) -> +X,  up (+Y) -> +Z
rigQuaternion = yawAboutGourceZ · R
cameraWorld   = rigPosition + rigQuaternion · viewerPositionXR
cameraWorldQ  = rigQuaternion · viewerQuaternionXR
```

All conversion lives in `src/render/xr-coordinates.ts` with unit tests covering axes, handedness, positions,
full quaternions (look left/right, up/down, roll) and scaled/yawed displacements. The player rig is a parent
group; the headset camera remains a child with its tracked local pose untouched. The repository root is scaled
to fit a 1.5 m-wide tabletop plane anchored in the **walking-plane/floor reference frame**: its horizontal XY
plane is parallel to the floor, fixed at table height (1.0 m) and placed 1.8 m in front of the initial walking-plane
origin (`X → X`, `-Z → +Y`, `Y → +Z`). Object positions therefore remain fixed in world space while the user walks
around them, and the layout is visible in a normal forward-facing VR/AR view instead of being out of view at floor
level. The **Origin** preset stands at this walking-plane origin facing the tabletop; **Gource** and **Top**
presets reposition the player anchor only when explicitly selected.

#### Physical locomotion, calibration and movement scale

* On the first valid pose the locomotion system stores the **calibration origin** (position + orientation) and
  anchors the reference-space floor origin directly at the Gource walking-plane origin (default **Origin** view),
  with the repository tabletop fixed 1.0 m above the floor and 1.8 m ahead so it is visible and world-anchored.
  The headset camera keeps the
  platform's real local pose; Gource moves/rotates only the separate **player rig**. Re-entering a session
  invalidates the cached rig transform so identical starting poses are always applied to the fresh rig.
* At the default **1:1** scale (sensitivity 1×, scale 1×), physically walking forward/back, sideways or
  vertically moves the camera through the Gource world 1:1 with real metres, and head yaw/pitch/roll maps
  through the quaternion conversion without horizon locking. For virtual-scale exploration, the tracked
  displacement relative to the calibration origin is multiplied by the effective factor
  (`movement sensitivity × virtual movement scale`) and the extra displacement is carried by the player rig.
  The local headset pose is never edited.
* **Physical movement sensitivity** (0.25×–3×) and **virtual movement scale** (0.25×–8×) are exposed in
  Settings → Camera and the XR Settings tab (cycling presets there). They default to 1×/1×. Changing them during
  an active session rebases the origin at the current pose and rig position first, so the view never jumps;
  subsequent movement uses the new factor.
* **Recalibrate position** re-anchors the tracking origin at the current headset pose without moving the virtual
  view (available in the top bar during XR, Settings and the XR tab). **Reset / recenter view** repositions the
  player anchor to the selected view preset and yaw-faces the table/activity target while preserving head pitch
  and roll. The **Origin**, **Gource** and **Top** buttons are player-anchor presets; **Top** uses the `Top preset
  height` setting, and **Zoom + / −** dollies the player anchor along the current view direction. **Recenter**
  (trigger / click / button) only moves the floating menu.
* `local-floor` preserves floor-relative eye height; viewer-relative spaces without a floor (`local`) apply a
  documented 1.6 m virtual floor offset to the rig base while keeping vertical tracking deltas 1:1. No
  accelerometer integration is performed; only WebXR poses are consumed.

#### Play-area boundaries

* If the runtime exposes **`bounded-floor`**, its `boundsGeometry` polygon is read and drawn on the virtual floor
  around the player. The warning distance is configurable (0–2 m): the line turns amber when approaching and red
  when outside, and the status banners report the warning and distance. This is the platform-exposed boundary,
  not a claim of an OS guardian API beyond what WebXR provides.
* If bounded bounds are unavailable, the optional boundary is a **user-defined virtual circle** around the
  calibration origin whose radius is configurable (0.5–10 m), clearly labelled in the UI as not an operating-system
  guardian. The visualisation can be switched off. Locomotion is physical (no artificial joystick walking), and
  the warning helps avoid encouraging movement beyond the safe area.

#### Page AR (camera overlay)

The **AR** toolbar button asks for the device camera (`facingMode: environment`, video only, local to the
browser) and shows it in a full-viewport `<video>` behind the transparent WebGL canvas. In AR the gradient
backdrop is hidden and the canvas clears transparent, so the lit spheres and beams float over the live camera
feed with the normal DOM panels on top. The camera is released when AR is turned off, the stage is left, or an
immersive XR session starts; errors are shown in a dismissible banner. Page AR needs a secure context and
`getUserMedia`. Exports and live recordings temporarily force the normal opaque backdrop so files never contain
transparent passthrough pixels; page AR resumes afterwards. WebXR AR uses the platform's own passthrough and
native viewer tracking as described above.

#### Manual WebXR testing procedure

Automated tests use mocked WebXR APIs; no physical XR hardware was available in the development environment, so
hardware behaviour below is a verification checklist rather than a claim of tested compatibility.

1. **Desktop browser without WebXR** — open the HTTPS site in a desktop browser without a headset. The `VR` /
   `XR AR` buttons are disabled with explanatory titles, Settings → Camera shows the WebXR unavailable message,
   and mouse/keyboard/gamepad/gyroscope controls behave exactly as before.
2. **Compatible VR headset** — open the HTTPS page in the headset browser, load a repository, press **VR**,
   allow session entry, confirm stereo rendering, current-date/commit UI and that tracking status reads
   `Tracking` and reference space `local-floor` (or a documented fallback). Walk physically in all directions,
   turn/tilt your head, and verify the scene moves 1:1 and the headset's local pose is never fought by gyro.
3. **Smartphone with immersive AR** — open over HTTPS on an ARCore/WebXR-capable phone, load a repository, press
   **XR AR**, verify camera passthrough, native viewer tracking and the same dashboard; confirm unsupported
   phones disable the mode with a clear reason. Also check **AR** page mode separately for camera overlay.
4. **Orientation-only device** — use a 3DoF/emulated-position WebXR device if available; confirm status shows
   **Tracking limited** and the message says orientation-only, while orientation still controls the view and no
   accelerometer integration occurs.
5. **Session exit and re-entry** — exit via toolbar, in-scene button and headset OS action; verify the desktop
   camera, clipping planes, FOV and controls return exactly, listeners stop, status shows `Session ended`, and
   entering again recalibrates from a fresh origin.
6. **Tracking interruption and recovery** — occlude the headset/phone sensors or move outside tracking; status
   must show **Tracking lost**; on recovery it passes through **Recovering** and returns to **Tracking** without
   a camera jump (re-anchored).
7. **Physical movement in all directions** — walk forward/back, sideways, vertically, turn left/right, look
   up/down and roll/tilt; verify coordinate mapping (forward = table/activity direction, up = Gource +Z), then
   test movement sensitivity/scale changes mid-session (no jump) and **Recalibrate position** / **Reset view**.
8. **Play-area boundaries** — on a device exposing `bounded-floor`, approach the edge and confirm amber/red
   warning; on a device without bounds confirm the user-defined virtual radius setting and disclaimer, and that
   turning the visualisation off hides the ring.
9. **Coordinate-system correctness** — cross-check movement in step 7 against the desktop view: left/right, up/down,
   forward/back must match the Gource axes and head roll must be preserved (not locked to the horizon).

## How it works

```
src/
  git/                      data acquisition
    url.ts                  URL parsing / normalization (bare, SCP-like, UI routes, .git)
    http.ts                 fetch with retries, backoff, abort and rate-limit classification
    cache.ts                two-level cache (memory + IndexedDB); payloads are immutable by SHA
    pool.ts                 bounded concurrency for per-commit requests
    errors.ts               typed errors + actionable messages
    loader.ts               staged loading: metadata → commit list → batched file hydration
    providers/
      types.ts              GitProvider interface (parse, repo info, commit pages, hydrate, URL)
      github.ts             GitHub.com + GitHub Enterprise
      gitlab.ts             GitLab.com + self-managed (beta)
      demo.ts               deterministic synthetic history for offline demos and load testing
      index.ts              provider registry, URL → provider resolution, token plumbing
  timeline/                 normalized history
    types.ts                Timeline, TimelineCommit, TimelineAuthor, change kinds
    builder.ts              raw commits → timeline (+ author aggregation, stats, filters)
    ignore.ts               folder ignore list (names, globs, path prefixes)
    schedule.ts             deterministic playback schedule and date ↔ time mapping
  sim/                      repository state, independent of rendering
    layout.ts               deterministic path → position mapping (stable under filtering/seeking)
    simulation.ts           path tree, visibility over time, authors, activity events
  render/                   WebGL layers (Three.js)
    renderer.ts             scene composition, event consumption, settings, sizing
    nodes.ts                instanced file/directory nodes with capacity growth
    edges.ts                branch edges as a single growable line buffer
    particles.ts            additive particle pool for activity effects and author trails
    authors.ts              pooled avatar sprites with a texture cache
    labels.ts               world-space labels, constant screen size, LRU texture cache
    camera.ts               orbit camera with Gource-style automatic framing
    minimap.ts              2D overview of the tree, authors and camera position
    palette.ts              extension/author/change colours
    textures.ts             canvas texture caches (labels, avatars, ball sprites)
    ar.ts                   page AR camera capture and video binding
    xr.ts                   WebXR VR/AR session, reference spaces, tracking and boundaries
    xr-coordinates.ts       WebXR Y-up <-> Gource Z-up vector/quaternion conversion layer
    xr-locomotion.ts        physical locomotion, calibration, movement scale and boundary maths
    xr-screen.ts            complete in-scene VR/AR dashboard (canvas UI plane)
    xr-ui.ts                gaze reticle and dwell accumulator
  platform/
    android.ts              Web-app ↔ Android WebView bridge (orientation, clipboard, fullscreen)
    downloads.ts            Blob download bridge: Android chunked Downloads vs browser anchor
  engine/
    engine.ts               playback clock, simulation driving, camera, HUD, recording hooks
    controller.ts           app orchestration: load, filters, seek, settings, recording
    recorder.ts             MediaRecorder + canvas.captureStream export (live capture)
    audio/
      music.ts              MP3 decode, duration-matched playback, fade helpers
      analysis.ts           FFT band envelopes, vocal presence and clap detection
    export/                 deterministic frame-by-frame export
      audio.ts              Opus/AAC encode of the looped, faded soundtrack
      frames.ts             60 fps frame plan: time, timestamps, keyframes, progress
      encoder.ts            WebCodecs encoders (hardware first, software fallback)
      exporter.ts           frame loop, backpressure, cancellation, finalisation
      webm.ts               WebM/Matroska muxer (VP9/VP8/AV1)
      mp4.ts                fragmented MP4 muxer (H.264)
  state/store.ts            reactive app state, settings persistence, token storage
  ui/*.vue                  landing view, stage, playback bar, scrubber, panels, help
tests/                      unit, component and (opt-in) live API tests
```

The boundaries are deliberate: providers only translate API payloads, the timeline knows nothing
about rendering, the simulation is pure logic, and the renderer reacts to simulation events. That
is what makes seeking, filtering and deterministic replay cheap.

### Data model and honesty about gaps

Every provider returns the same normalized structures (`RawCommit`, `RawFileChange`, `RepoInfo`).
Commits keep their SHA, author identity, timestamps and message verbatim; file changes keep path,
previous path (renames), change type and line counts.

When something cannot be fetched it is **marked, never invented**:

* `filesMissing: 'rate-limit'` — the API quota ran out before file data was fetched.
* `filesMissing: 'merge-parents'` — a merge commit the host reports without a changed-file list.
* `filesMissing: 'error'` — the detail request failed (the commit itself is still shown).
* `filesMissing: 'not-requested'` — the commit list was loaded without file hydration.
* `filesTruncated: true` — the host capped the file list (GitHub: 300 files).

The UI shows these as badges, counts them in the Data tab, and explains them in the notes strip.
Directories, files and authors are only ever created from real commit data.

### Rate limits, caching and incremental loading

GitHub allows **60 requests/hour** anonymously; a token raises this to 5,000. Because file changes
cost one request per commit, the app budgets requests instead of pretending:

* the commit list is cheap (1 request per 100 commits) and always fetched first;
* file hydration runs in batches of 10, oldest first, with bounded concurrency (6 requests); a
  single-repository run starts as soon as the first batch arrives and grows while loading, while
  multi-repository runs merge after every source settles;
* commits with detail requests still pending or skipped are rendered without file activity;
* when the quota drops to the reserve, hydration stops, the commits already fetched are kept, and
  a warning explains how to continue (token, smaller snapshot, reload — cached data is reused);
* every fetched repository, commit and hydrated commit is cached (memory + IndexedDB), so reloads
  and re-filters cost almost no quota;
* loading can be cancelled at any time and cleans up in-flight requests.

Snapshot size (50 → 4,000 commits) and range (newest commits, or from the first commit of the
repository) are user choices, because the full history of a large repository cannot fit in any
quota. The app states which window it loaded and why.

### Determinism

Given the same history and settings, the same sequence of events is produced:

* the schedule is a pure function of commit timestamps with a fixed, documented compression curve
  (`gapTime = perGapCap · (1 − e^(−gap/gapTau))`, with a global idle budget);
* node positions derive from the *path* hash, not from arrival order, so the layout is identical
  under filtering, seeking or incremental loading;
* visibility over time is stored as per-node toggle indexes, so `seek(i)` is an exact
  re-evaluation instead of an approximation;
* nothing in the simulation depends on wall-clock time or randomness.

### Rendering

![Files and folders as lit spheres on the tabletop plane](docs/screenshot-glow.png)

* Files and folders are two `InstancedMesh` objects of real `SphereGeometry`, both shaded by a shared
  ambient + key light. There is no billboard or flat 2D element path: the spheres keep their true
  world radius, so near nodes are genuinely larger and the tree gains parallax as the camera moves.
  The radius still encodes the real file size. Layer order: the backdrop gradient, then branches, the
  camera-following grid, the activity plasma, spheres, particles, rays, avatars and labels (front).
  Every element layer is depth tested, so a nearer sphere occludes a branch, a ray, a particle or a
  plasma blob behind it. Both layers grow by reallocating and copying instance buffers when a
  repository turns out to be larger than expected.
* The sphere palette carries the file extension / activity / monochrome colour, while folders keep
  their directory colour. Change highlights and the audio-reactive claps tint the lit material, so
  the surface shading and the activity signal remain visible together.
* Branch edges share one `LineSegments` buffer with two vertices per node. They are opaque and
  depth tested, so the node spheres (drawn slightly in front) **occlude** them — a branch disappears
  behind a file or folder sphere instead of being painted across it — and every segment is trimmed
  by the radius of both endpoints, so it starts at the parent's edge and stops at the child's edge.
  A branch whose two spheres already touch is dropped rather than drawn as a stub inside one.
* Activity effects and author trails come from a single additive `Points` pool with a free-list (no
  allocations per commit); particle sizes are given in screen pixels, so sparks stay the same size
  at any zoom level. The author→file beam quads are also billboarded towards the
  camera, so they keep facing it while it orbits.
* Author→file beams are one dynamic mesh rebuilt per frame (two quads per beam: glow + core), so a
  commit touching twenty files still costs a single draw call. They are depth tested like the rest of
  the scene, so a beam that passes behind a file or folder sphere is occluded by it instead of
  painting across it. By default the beam is **directional**:
  a bright head leaves the avatar and travels to the file or folder it changed, with a comet tail
  following it and the far end of the soft glow brightening as it arrives — so a change reads as a
  signal being sent. Settings → Visual offers `Travelling head` (default) or `Solid ray` (the original
  full-length line, unchanged) plus the travel time (0.15–2 s).
* Labels are pooled sprites with an LRU canvas-texture cache and screen-space overlap rejection, so
  dense repositories stay readable. Their world size is derived from the view depth of each label,
  keeping the text at a fixed pixel height anywhere on the tilted plane. File labels can include the
  host-reported size.
* The background is a full-screen gradient shader that is independent of the orbit angle. A
  camera-following grid keeps panning, orbiting and zooming readable. The grid is a transparent
  overlay, so depth testing (not the draw order) is what keeps it behind the tree: the spheres
  write depth first and the grid is rejected wherever they cover it. The depth stack is explicit —
  grid −0.6, branches 0, spheres +0.25, effects +0.5. The minimap shows the whole tree
  with the current view position.
* The **activity plasma** (`PlasmaField`) is a ray-marched density volume that forms around the
  files with the most recent changes. Every file carries a heat value in 0…1, bumped by each
  activity event and decaying exponentially (5 s by default); the hottest files (up to 64) become
  spherical metaball sources whose strength and radius both scale with their heat, so a cold file
  contributes nothing and heat alone drives the blob in and out. The summed field is rasterised into
  a 128² texture each frame and the fragment shader marches the slab covering the sources, which
  keeps the per-pixel cost bounded instead of looping over every file. It is drawn **after** the
  branch lines and the spheres, with the depth test on, so their silhouettes clip the volume instead
  of the volume washing across them; particles, beams, avatars and labels still draw on top. It is
  tinted by the shared activity tint, and its own `opacity` scales how much of the volume is
  added — the shipped default (intensity 0.50, full opacity) draws a dim, defined surface. Settings → Visual
  toggles it and exposes the intensity, opacity, surface sharpness, metaball weight, blob radius,
  heat decay, volume height and march quality.
* Resizing, device pixel ratio and full disposal (geometries, materials, textures, renderer) are
  handled in one place (`SceneRenderer`).

### Dynamic layout — Gource's physics

![Files grouped on rings around their directories](docs/screenshot-rings.png)

Folder and file placement is a faithful port of Gource's own source
(`src/dirnode.cpp`, `src/file.cpp` and `Core/stringhash.cpp`), using Gource's
world units and constants:

* **Directory area and radii** (`RDirNode::calcRadius`): every file reserves a
  fixed cell of `π * (8 / 2)² = 16π` (Gource's 8-unit file diameter), regardless
  of its visual sphere size. A directory's `dir_radius` is
  `max(1, √dir_area) * 1.5`, where `dir_area` sums its visible own files plus
  every visible child directory's area. Its own files separately give
  `parent_radius = max(1, √own_file_area * 1.5)` — that is the radius its child
  folders are placed against (Gource's `parent_radius`).
* **File rings** (`RDirNode::updateFilePositions`, `calcFileDest`): a folder's
  visible files are assigned slots in file-list order. The first file sits at
  the directory centre (distance 0), then rings step outwards by one file
  diameter (8 units). Ring capacity is `floor(diameter * π)` — 1, 6, 9, 12, 15
  … — capped by the remaining files, with slots spread evenly using Gource's
  half-slot angle `(sin(2π f), cos(2π f))`. Each file eases its local position
  towards `dest * distance` at speed 5/s without momentum (`RFile::logic`).
* **Starting positions** (`RDirNode::setInitialPosition`): a new directory
  starts at its parent's position plus a hashed unit offset (`vec2Hash` with
  Gource's default seed 31): for a grandchild the parent's direction from the
  grandparent is doubled, added to the hash and normalised, matching Gource's
  `normalise(normalise(parent - grandparent) * 2 + vec2Hash(path))`.
* **Directory forces** (`RDirNode::applyForces`, `applyForceDir`): gravity 10
  pulls each folder to its ideal clearance
  `|parent - pos| - (dir_radius + parent.parent_radius)`; a parent-edge push
  moves it towards `parent.pos + (parent.radius + radius) * normal(parent -
  grandparent)`; siblings repel along the summed unit directions scaled by
  `parent.dir_radius * π / (visible children + 1)`; and every unrelated
  overlapping directory is pushed apart by `distance * normal` against its
  full `dir_radius` circle. The parent is always included in the overlap check.
  The broadphase is an AABB sweep equivalent to Gource's QuadTree.
* **Integration** (`RDirNode::move`): each frame runs forces from the current
  positions and then `pos += accel * dt` (no inertia, acceleration cleared;
  Gource's optional elasticity blend is implemented too, default 0), with
  `dt` capped at 1/60 s. Gource's coincident-node `rand()` branch is replaced by
  a deterministic pair hash so replay stays deterministic.
* **Multi-project volumes** are the one web-gource extension: each project root
  is anchored on a stable ring slot, while everything inside it is positioned
  by the same Gource forces. Turning **Dynamic layout** off still pins every
  node back to its path-hashed static position.

The simulation runs one Gource physics step per frame; commits update radii and
ring destinations immediately, and files ease into their new slots. A seek or
filter recomputes radii/rings and settles the same fixed 180-frame steps, so
the settled layout is identical to playing forward. Visual sphere sizes (the
logarithmic file-size mapping and sphere scale) remain a rendering feature and
do not alter Gource's fixed-diameter physics.

### Activity heatmaps

The Activity panel (`H`, or the button in the header) answers "when did this work happen":

* **commits per weekday and hour** — a 7 × 24 density grid in UTC, with a hover readout per cell and the busiest
  slot in the header;
* **commit density and size per hour and day** — a pixel-by-pixel 24 × 365 heatmap of the whole year in UTC, with
  hours vertically and one pixel-wide column per day horizontally (the newest day is the rightmost column). The
  cell shade shows the commit count (density) and the bright inner mark scales with the commit size (lines added
  plus deleted); hovering a cell reads out the date, hour, commits, total lines and the `+`/`−` split;
* **contributions over the last 53 weeks** — a GitHub-style calendar of per-day commit counts, five shade steps
  and month labels. The rightmost column is always the week of the *current* commit date, so the calendar slides
  as playback advances (and days that have not happened yet stay empty).

All charts follow the **playback position**: they count only the commits that have already happened at the
current commit date, so scrubbing backwards removes the future instead of showing the whole history at once, and
the calendar's rightmost column always sits on the current week. They also aggregate the filtered timeline, so
hiding authors, ignoring folders or narrowing the date range changes what they count. All are drawn on canvas at
device pixel ratio with a hover readout per cell, and the exported video draws the same charts from the same code,
growing frame by frame as the animation plays.

The scene's activity plasma is built on the same idea — each change adds heat to the file it touched
and the light decays over a few seconds — but it lives in the 3D scene rather than in these charts;
see [Rendering](#rendering).

### Reading the activity

![A beam connecting an author to the file it just changed](docs/screenshot-beams.png)

Every commit is visible while it happens:

* the files it touched **pulse** in the colour of the change (green added, amber modified, red
  deleted, violet renamed) and briefly grow, so a one-line edit in a large tree is still findable;
* a **beam** (the Gource tether) connects each changed file to the author who made the change: a
  bright core with a soft glow, drawn as camera-facing quads so the width is controllable, fading
  out after about 1.6 simulated seconds. Its **width and brightness follow the size of that
  change** (line churn, with the file's size as a secondary factor, normalised against the largest
  change in the window), so a 1200-line commit draws a much stronger ray than a one-line tweak;
* authors are drawn **above** everything else — branches, spheres, particles and rays — so the
  avatars are never hidden while they work;
* avatars travel between files with a critically damped spring and a speed limit instead of
  jumping, so you can follow a contributor across the tree; new contributors fly in from outside
  the tree;
* timings are in *simulated* seconds, so the highlight and the beams stay in step with the commits
  at any playback speed.

Beams can be switched off or restyled (brightness, width) in Settings → Visual.

### File sizes on screen

Sphere size is a first-class signal, not decoration:

* Sizes come from the host's own file listing for the newest commit in the loaded window — one
  extra request (GitHub's recursive tree endpoint), cached, never one request per file.
* The scale is logarithmic with a mild power curve against the **95th percentile** of the window,
  so small files stay visible and a single generated file cannot flatten everything else. The
  Settings panel shows a legend with the exact mapping and reports how many spheres use a real size.
* Files the host does not report (or every file, when the listing is unavailable or truncated) fall
  back to accumulated line activity, and the UI says so instead of pretending.
* Labels of just-changed files show the size (`renderer.ts · 14 KB`), the activity overlay lists the
  size of every changed file, and the Data tab reports the tracked total.
* The mapping can be switched between file size, line activity and uniform spheres; a global
  multiplier scales all spheres.

### Video export

Export uses `MediaRecorder` with `HTMLCanvasElement.captureStream()` — everything stays local.

* Formats are probed at runtime: WebM (VP9/VP8) where supported, MP4 (H.264) where the browser can
  produce it. Unsupported codecs are shown as disabled rather than offered.
* Resolution presets (720p → 1440p, square, vertical), frame rate (15–60) and playback speed during
  recording (0.25× → 16×) are configurable, and the estimated recording time is shown.
* While recording, the renderer switches to the chosen resolution and the clock advances by exactly
  one frame step per captured frame, so the video is a faithful, deterministic sampling of the
  timeline.
* Progress (percent, frames, elapsed, size) is reported live; recording can be stopped manually,
  stops automatically at the end of the timeline, and has a safety time limit.
* With background music loaded, live capture mixes it into the recording when the selected format
  can carry audio; in microphone mode the faded microphone is mixed in instead and the deterministic
  render is video-only. Otherwise the deterministic render encodes its own Opus (WebM) or AAC (MP4)
  track for the exact length of the video.
* Keep the tab focused while recording: background tabs throttle rendering.

## Testing

`npm test` runs 567 tests with mocked provider payloads — no network access:

* URL parsing (bare input, SCP syntax, `.git`, UI routes, nested GitLab groups, Enterprise hosts);
* GitHub provider: pagination, cache reuse, rename/delete/copy mapping, 300-file truncation,
  merge commits, failing detail requests, quota exhaustion, empty repositories, 404/403/401;
* token handling: sanitising pasted values, host detection from prefixes, drafts attached once the
  host is known, no cross-host leakage, clearing, and persistence across reloads;
* timeline builder: ordering, dedupe, author aggregation, rename normalization, missing file data,
  filters, extension/path statistics;
* schedule: monotonicity, idle compression bounds, append stability, time ↔ date mapping;
* simulation: directory creation, delete + re-add visibility, renames, unknown-path modifications,
  merge commits, seek ≡ replay, no double counting on replay, author behaviour, bounds;
* activity: avatar motion is continuous and bounded by the speed limit, tethers are created per
  changed file, refreshed, expired and capped, beams fade, follow both endpoints, scale with zoom
  and respect their capacity;
* activity heatmaps: UTC weekday × hour and hour × day buckets, commit density and line-churn size,
  the pixel-by-pixel 365-day and 53-week sliding windows, playback-position pruning, and the incremental
  cursor used by the export;
* branch lines: endpoints stay outside both spheres, a branch between touching spheres is dropped,
  the material stays opaque so the node pass occludes it, and the dimming is baked into the vertex
  colours;
* activity beams: brightness and width scale with the size of the change, endpoints follow both
  the avatar and the node, and the author layer renders above the rays;
* dynamic layout: the faithful Gource port — constants, `vec2Hash`, radius formulas (`dir_radius`
  and `parent_radius`), fixed-diameter file rings (`calcFileDest` / `updateFilePositions`,
  capacity `floor(diameter * π)`, centre-first file, 8-unit spacing), all four directory force
  terms (gravity, parent edge, sibling repulsion, overlap), `move` integration with elasticity,
  file easing at speed 5/s, hashed initial positions, radius/ring invariants while playing and
  after sizes arrive or a seek, smooth ring reflows, deterministic seek ≡ settle, and the static
  path-derived fallback;
* export containers: EBML/box structure written back and parsed (clusters per keyframe, simple
  block payloads, patched durations, `avcC`, Opus headers, AAC `esds`, audio tracks and fragments,
  fragment data offsets, byte-exact sample payloads), and the export loop (60 fps frame plan,
  keyframe cadence, frame release, queue bounds, progress, cancellation, encoder errors, MP4
  initialisation from the encoder metadata);
* background music: fade-in/fade-out envelope, seamless looping, resampling, live clock mapping,
  duration-matched schedules (uploading an MP3 sets/restores the exact animation length), and the
  deterministic audio encode/mux path for both WebM (Opus) and MP4 (AAC);
* music analysis: band isolation for bass, folders, lines and the vocal range, sparse-transient
  clap detection with onset counting, silence, low sample rates, and sampling outside the track;
* audio-reactive layers: claps cycling file colours and restoring the palette when the track
  stops, bass rotating the plasma's hue, and midrange brightness on the branches; the controller
  provider (live position sampling, export timestamps, the pause freeze and the on/off toggle);
* microphone: the capture graph and its gain, the shared fade envelope (kept while recording), live
  band analysis matching the batch bands, the recording mix, teardown, and permission failures;
* the plasma field: heat bumping and exponential decay, heat-gated source selection (hottest first,
  capped), volume bounds and rasterised density, the audio hue/brightness match with the shared
  activity tint, setting clamps (opacity included), and its render order after the spheres and before every
  later transparent layer;
* the exported overlay: the panel layout at 720p, 1080p and portrait (no overlaps), the overview
  heading, legend and map drawing inside the panel, the hour/day density and size heatmap, and
  `overview: false` / `density: false` skipping those panels;
* WebXR, AR and spheres: capability detection for VR/AR, reference-space selection/fallback
  (`local-floor` → `bounded-floor` → `local` → `unbounded` for both VR and AR), permission/startup
  error paths, session lifecycle and complete camera/transform/listener restoration, XRFrame
  viewer-pose sampling, coordinate conversion (axes, handedness, quaternions, head left/right,
  up/down, roll, displacement), physical 1:1 and scaled locomotion, calibration/recalibration,
  recentering, scale-change continuity, reference-space resets, tracking loss/limited/recovery,
  visibility suspension/resume, bounded-floor and user-defined virtual boundaries with warnings,
  in-scene XR settings/tracking UI, page AR camera capture/release, sphere-only nodes and the
  non-XR desktop settings/controls;
* rendering bookkeeping: instance allocation, capacity growth, hidden nodes collapsing on both dirty
  *and* full syncs (a seek or restart must not leave the previous frame on screen), every layer
  dropping its instances when the history is rebuilt (node ids are per simulation, so a filter change
  must not keep rendering the old tree), edge buffers, particle
  pool limits and decay, and tabletop orbit (plane-normal up vector)/pan/zoom;
* controller end-to-end flows with a mocked API: loading, filters, SHA/date jumps, cancellation,
  WebGL-unavailable degradation;
* component smoke tests (jsdom) for the landing view, playback bar, stage, panels and help overlay;
* HTTP client regression tests for retrying truncated/malformed JSON responses (`cache: 'reload'` on retry),
  aborting during body reads and exhausting the retry budget;
* Android integration: native bridge detection/device info, orientation subscription and quaternion-to-camera
  conversion (including screen roll), clipboard/fullscreen forwarding, chunked blob download streaming/abort/fallback,
  plus Android JVM tests for trusted-origin, filename/MIME sanitisation, rotation mapping and file-chooser MIME
  policies; Android debug/release APK builds, lint and signature verification;
* file sizing: logarithmic mapping monotonicity and bounds, 95th-percentile reference, fallbacks
  for unknown sizes, size-mode switching, sizes arriving after nodes exist, host tree parsing;
* scale checks: 5,000 commits and ~3,600 files build in ~0.1 s and seek in well under a frame.

`npm run test:api` additionally validates the parsers against the real API (field names, pagination
headers, file change shapes) and skips gracefully when the quota is exhausted.

## Limitations

* **GitHub and GitLab only.** Other hosts need a new `GitProvider`; the registry is one entry plus
  a `parse` method.
* **No GraphQL batching.** GitHub's REST API is the only way to get per-commit file paths, so cost
  is one request per commit. Token-authenticated loads make this practical.
* **Windows of history, not full histories.** A very large repository cannot be fully fetched in a
  browser without a token; the UI is explicit about the loaded window.
* **File contents are not fetched.** Only paths, change kinds, line counts and (via the tree
  endpoint) byte sizes for the newest commit in the window.
* **Sizes are a snapshot, not a history.** A file that shrank during the window is drawn at its
  current size; tracking size over time would need one tree request per commit.
* **Synthetic avatars.** Profile pictures from the host are not fetched: generated initials keep the
  scene deterministic and avoid third-party requests.
* **Android app uses a WebView shell.** Android WebView does not implement WebXR immersive sessions; the bundled
  APK keeps page AR, native rotation-vector head tracking, touch controls, music, uploads and downloads, and directs
  WebXR users to a WebXR-capable browser. Android WebView WebGL/WebCodecs/encoder capability varies by device and
  WebView version; hardware validation requires testing on the target Android device.
* **WebXR hardware is device/browser dependent.** Native WebXR requires a secure context and a runtime that
  supports the requested session mode and reference spaces. Real 6DoF, floor alignment and `bounded-floor`
  bounds depend on the platform's tracking implementation; orientation-only or emulated poses are shown as
  **Tracking limited**, and a missing bounded floor is replaced by an explicitly user-defined virtual boundary.
  No companion device communication, external tracker or accelerometer integration is used. Automated tests use
  mocked WebXR APIs; hardware validation requires the manual checklist above on the target headset/phone.

## Legal

Inspired by the original [Gource](https://gource.io/) by Andrew Caudwell. This is an independent
implementation with its own renderer and shares no code with, and is not affiliated with, the
original project. Repository data belongs to the respective projects and is fetched from their
hosting provider's public API.
