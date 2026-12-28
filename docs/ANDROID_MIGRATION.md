# Android migration

Web Gource is published in two synchronized forms:

1. **Web app** built from `src/` into `dist/` (GitHub Pages / desktop and mobile browsers).
2. **Android app** (`android/`) that bundles the exact same `dist/` build in a WebView shell and adds native
   platform bridges.

There is no Android-only product UI or forked renderer. Every feature added to `src/` is automatically available
in the Android app, and Android-specific capabilities are implemented as optional `window.WebGourceAndroid`
bridges that are no-ops in normal browsers.

- Package: `com.hdlopesrocha.webgource`
- Label: **Web Gource**
- Min SDK: 26 (Android 8.0); compile/target SDK: 35
- Gradle 8.10.2, Android Gradle Plugin 8.8.1, Java 17+
- No AndroidX runtime dependencies (single Java `Activity` + platform WebView; optional `com.google.ar:core`
  native ARCore library with the transitive annotation-only AndroidX artifact excluded)
- Release assets: `WebGource-vX.Y.Z.apk`, `WebGource-latest.apk`, `WebGource-vX.Y.Z.apk.sha256`
- Latest download URL: <https://github.com/hdlopesrocha/web-gource/releases/latest/download/WebGource-latest.apk>

## Architecture

```
src/
  platform/
    android.ts        Web-app bridge: WebGourceAndroid typing, device info, clipboard,
                      fullscreen, orientation subscription (rotation vector), haptics
    downloads.ts      Shared download path: Android chunked blob bridge or browser anchor
  render/orientation.ts
                      Existing gyroscope controller extended with pushNativeQuaternion
                      and native bridge subscription (only while head tracking is on)
  engine/recorder.ts  downloadRecording delegates to platform/downloads
  ui/TokenField.vue   clipboard paste falls back to native Android clipboard
  ui/StageView.vue    fullscreen toggle uses Android immersive bridge when present
  ui/LandingView.vue  public APK link (hidden inside the Android app itself)
  ui/HelpOverlay.vue  Android capability/WebXR limitation documentation
  main.ts             __APP_VERSION__, __webGourceHandleBack hardware Back handler
android/
  app/build.gradle    Version from package.json; builds dist/, syncs assets/www; signing from keystore.properties
  app/src/main/java/com/hdlopesrocha/webgource/
    MainActivity.java WebView shell, permissions, sensor bridge, downloads, file chooser, fullscreen, Back
    NativeArController.java Optional ARCore camera-preview + pose/projection/floor bridge (no WebXR in WebView)
    WebAssets.java    Serves assets/www securely at https://appassets.androidplatform.net
    PlatformUtils.java Pure policies: trusted origin, sanitization, rotation mapping, file-chooser MIME
  app/src/main/res/   Adaptive launcher icon, dark edge-to-edge theme, strings/colors
  app/src/test/.../PlatformUtilsTest.java JVM unit tests
```

### Secure offline hosting

`android/app/build.gradle` runs `npm run build` (unless `-PskipWebBuild` is passed), then a `Sync` task copies
`dist/` into generated `assets/www`. `MainActivity` loads
`https://appassets.androidplatform.net/index.html`. `WebAssets.java` intercepts same-host requests in
`WebViewClient.shouldInterceptRequest` and returns the bundled asset with the correct MIME type, `utf-8` encoding for
text assets, `X-Content-Type-Options: nosniff`, extensionless SPA fallback to `index.html`, and rejection of `..`
paths and `.apk` files. Asset responses are cacheable across launches: content-hashed `/assets/*` files use
`Cache-Control: public, max-age=31536000, immutable` (safe because Vite changes the filename whenever content
changes), while `index.html` uses `Cache-Control: public, max-age=0, must-revalidate` with a strong ETag derived from
app versionCode/lastUpdateTime + path. `LocalAssetClient.shouldInterceptRequest` forwards `request.getRequestHeaders()`
to `WebAssets`, which answers matching `If-None-Match` requests with `304 Not Modified` and an empty body. WebView
runs with `LOAD_DEFAULT`, so it can use its HTTP disk cache for the shell and external API responses as well as the
web app's persistent IndexedDB (`web-gource` database) payload cache. This secure origin enables WebGL, Web Audio,
IndexedDB, localStorage, `crypto`, `getUserMedia` and service-worker-free local caching without an on-phone server.
`usesCleartextTraffic="false"` and `MIXED_CONTENT_NEVER_ALLOW` keep the app HTTPS-only; GitHub and GitLab REST
requests are made directly by the WebView (both allow CORS from the app origin).

### Native bridges

| Web feature | Android implementation |
| --- | --- |
| Gyroscope head tracking | `SensorManager` rotation vector (game rotation vector fallback) polled at `SENSOR_DELAY_GAME`, throttled to 12 ms, converted with `getQuaternionFromVector` and sent to `window.__webGourceNativeOrientation(x, y, z, w, screenAngleDegrees)`. The web controller normalises and converts it with the same quaternion math as W3C orientation events, including screen-rotation roll. `setOrientationEnabled(boolean)` is called only while `DeviceOrientationController` is attached (Settings → Camera → Head tracking). |
| Page AR camera | `WebChromeClient.onPermissionRequest` trusts only `https://appassets.androidplatform.net`, maps `RESOURCE_VIDEO_CAPTURE` to `CAMERA`, requests the runtime permission if needed, and grants only permitted resources. |
| Microphone music source | Same permission flow maps `RESOURCE_AUDIO_CAPTURE` to `RECORD_AUDIO`; `MODIFY_AUDIO_SETTINGS` is declared; `setMediaPlaybackRequiresUserGesture(false)` is enabled. |
| MP3 upload | `onShowFileChooser` opens `ACTION_GET_CONTENT` with `CATEGORY_OPENABLE`, choose-audio MIME (`audio/*`) for MP3 accept lists, optional multi-select, read grant, and returns content URIs through `onActivityResult`. |
| Export download | `platform/downloads.ts` detects the bridge and streams the blob (`fetch(blobUrl)` when only the URL is stored) in 48 KiB base64 chunks to `beginDownload`, `appendDownloadChunk`, `finishDownload`, `abortDownload`. Android 10+ writes to the public Downloads collection via `MediaStore.Downloads` with `IS_PENDING`; API 26–28 uses app-specific external Downloads. Failures abort, toast and preserve anchor fallback. HTTP(S) links use `DownloadManager`. |
| Token paste | `readClipboard()` reads the Android `ClipboardManager` when `navigator.clipboard.readText()` is unavailable/blocked. |
| Fullscreen | `setFullscreen(boolean)` / `isFullscreen()` toggle edge-to-edge immersive system bars; `toggleFullscreen()` in StageView routes to it on Android. |
| Hardware Back | `MainActivity.onBackPressed()` evaluates `window.__webGourceHandleBack()`; the web handler closes Help/Settings/Authors/Activity, stops page AR, exits XR (if any), or returns from stage to landing; otherwise the activity finishes. |
| Navigation / lifecycle | External links open in the system browser; config changes avoid Activity recreation and dispatch `resize`; pause/resume pauses WebView timers and sensors; destroy cleans callbacks, downloads, sensors and JS interface. |
| Fallback stereo VR | When WebXR is unavailable (Android WebView), **VR** enters a gyroscope-tracked side-by-side stereo mode rendered by `SceneRenderer.renderStereo` and driven by the existing native rotation-vector stream. Desktop DOM overlays are hidden in fallback VR, leaving the split-screen scene plus a small Exit VR/recalibrate HUD. |
| Native ARCore AR | When available, **AR** starts `NativeArController`: ARCore renders rear-camera preview into a TextureView behind the transparent WebView (WebView background transparent, page CSS transparent) and streams exact view/projection matrices plus detected floor height to `window.__webGourceNativeArPose`. The shared Three.js scene maps the repository plane onto that floor, keeping object positions fixed in the walking plane. Falls back to the camera overlay if ARCore is unavailable/declined. |
| Branding | Adaptive vector launcher icon matching the Web Gource node/tree favicon and a native dark loading screen that fades when `onPageFinished` fires. |

### Android limitations

- **WebXR is not exposed by Android WebView; fallbacks are enabled instead.** The APK does not disable VR/AR: VR
  runs the stereo gyro fallback and AR/XR AR runs native ARCore when Google Play Services for AR is installed
  (or the camera overlay otherwise). Immersive WebXR sessions remain available in WebXR-capable browsers
  (for example Chrome on ARCore devices) at the published HTTPS site. Inside the Android app, the existing WebXR
  capability probe correctly reports unavailable and shows the disabled-state explanation, while page AR, native
  rotation-vector head tracking, touch desktop-style controls, music/microphone, MP3 upload, downloads and export
  remain available.
- **WebCodecs / MediaRecorder availability depends on the installed WebView Chromium version and device encoders.**
  The deterministic 60 fps export and live capture are probed at runtime as in the browser; unsupported encoders are
  reported instead of writing an invalid file. WebM is preferred; MP4/AAC requires device encoder support.
- **No native Vulkan renderer port.** Rendering and simulation intentionally stay in the shared Three.js/TypeScript
  app so both platforms remain identical; the Android shell is the same pattern used by Open Sky VR and Nostr Pub.
- **Hardware testing.** No physical Android device or emulator was available in the implementation environment.
  Automated validation covers the web suite, Android JVM unit tests, lint, debug/release builds, signature
  verification and APK asset inspection. Real WebView WebGL, camera AR, rotation-vector sensor accuracy, file
  picker and Downloads behavior should be verified manually on target devices.

## Build, test and release

Prerequisites: Node 20+, JDK 17+ (`JAVA_HOME` with `javac`), Android SDK platform 35 and build-tools 35.0.0
(`ANDROID_HOME` or `android/local.properties`).

```bash
# from repository root
npm run build                     # web typecheck + bundle
npm test                          # web unit/component tests
npm run android:test              # Android JVM unit tests
npm run android:apk               # web build + Android tests + debug + signed release APKs
make android-debug                # debug APK -> ./WebGource-debug.apk
make android-release              # signed release APK -> ./WebGource-release.apk
make android-install              # adb install -r + launch
make android-lint                 # lintDebug
```

Direct Gradle:

```bash
cd android
./gradlew :app:testDebugUnitTest -PskipWebBuild
./gradlew :app:assembleDebug -PskipWebBuild
./gradlew :app:assembleRelease -PskipWebBuild
```

Release signing uses git-ignored `android/keystore.properties` + a keystore under `android/keystore/` (see README).
`package.json` `version` is the single source of truth for Gradle `versionName`; `versionCode` is
`major*10000 + minor*100 + patch`. Root prebuilt APKs (`WebGource-release.apk`, `WebGource-debug.apk`) are refreshed
for local/workflow fallback. The tag-triggered workflow verifies the version/changelog, runs the web checks/build,
builds or selects the signed APK, verifies it with `apksigner`/`aapt`, and publishes `WebGource-vX.Y.Z.apk`,
`WebGource-latest.apk` and `WebGource-vX.Y.Z.apk.sha256`.

## Verification performed in this implementation

- `npm test` — full web suite (40 test files, 567 tests, including `tests/android.test.ts` bridging, download streaming, orientation and hardware Back tests, `tests/http.test.ts` malformed-JSON retry/abort coverage, and WebXR floor-plane anchoring/re-entry tests).
- `npm run typecheck` — TypeScript/Vue checks.
- `npm run build` — production web bundle.
- `cd android && ./gradlew :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease :app:lintDebug -PskipWebBuild`
  — Android JVM tests, debug/release APKs and lint passed.
- Android asset cache policy tests in `PlatformUtilsTest`: immutable hashed-asset headers, revalidating shell
  headers, version/path-sensitive ETags and strong/weak/wildcard `If-None-Match` handling.
- `apksigner verify --print-certs WebGource-release.apk` — signed APK verified (v2 scheme, one signer).
- `aapt dump badging WebGource-release.apk` — `com.hdlopesrocha.webgource`, versionName `1.0.0`, versionCode `10000`,
  minSdk 26, targetSdk 35, label `Web Gource`.
- `unzip -l WebGource-release.apk` — verified `assets/www/index.html` and bundled JS/CSS assets are present.
- Hardware installation/run was not performed (no connected device/emulator was available).
