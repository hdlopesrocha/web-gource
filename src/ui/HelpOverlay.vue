<script setup lang="ts">
import { ANDROID_APK_URL, isAndroidApp } from '../platform/android'

defineEmits<{ (event: 'close'): void }>()
const inAndroidApp = isAndroidApp()

const shortcuts: { keys: string; action: string }[] = [
  { keys: 'Space', action: 'Play / pause' },
  { keys: '← / →', action: 'Previous / next commit' },
  { keys: 'Shift + ← / →', action: 'Seek 5 seconds' },
  { keys: 'Home / End', action: 'Jump to the start / end' },
  { keys: '+ / −', action: 'Faster / slower playback' },
  { keys: 'R', action: 'Restart playback' },
  { keys: 'Drag', action: 'Orbit the 3D camera' },
  { keys: 'Right-drag', action: 'Pan the view (or Shift-drag)' },
  { keys: 'Wheel', action: 'Zoom around the pointer' },
  { keys: 'C', action: 'Reset the camera view' },
  { keys: 'Click', action: 'Recalibrate head tracking (gyroscope on)' },
  { keys: 'L', action: 'Toggle labels' },
  { keys: 'M', action: 'Toggle the minimap' },
  { keys: 'A', action: 'Toggle the authors panel' },
  { keys: 'S', action: 'Toggle settings' },
  { keys: 'F', action: 'Fullscreen' },
  { keys: '?', action: 'This help' },
]
</script>

<template>
  <div class="help-backdrop" @click.self="$emit('close')">
    <div class="help panel scroll">
      <header class="head">
        <h2>How Web Gource works</h2>
        <button class="btn ghost small" type="button" @click="$emit('close')">✕</button>
      </header>

      <section>
        <h3>Keyboard & mouse</h3>
        <ul class="grid">
          <li v-for="shortcut in shortcuts" :key="shortcut.keys">
            <span class="keys mono">{{ shortcut.keys }}</span>
            <span class="muted">{{ shortcut.action }}</span>
          </li>
        </ul>
        <p class="faint small">
          The tree is laid out on a plane but rendered in 3D as a tabletop: the camera up vector is the plane
          normal, so dragging left/right spins around the tree and dragging up/down changes the elevation while the
          ground recedes into the distance. Right-drag (or Shift-drag) pans and the wheel zooms around the pointer.
          Files and folders are real 3D spheres with lighting and world-space scale, so they keep their depth and
          parallax from every angle. <strong>Reset</strong> (or <code>C</code>) returns to the default 3D view.
          Manual input pauses the automatic view for a few seconds.
        </p>
      </section>

      <section>
        <h3>Multiple projects</h3>
        <p class="muted small">
          <strong>Add repository</strong> adds another URL row to the landing page, and the <strong>✕</strong>
          button removes one. Once more than one row is filled, the main button reads
          <strong>Load N repositories</strong>; the examples fill an empty row or add a new one. The
          projects share one scene but keep separate trees and separate author instances: paths are
          prefixed with <code>owner/name/</code>, so the same file path in two repositories stays
          distinct, and the same person appears once per project. Each project forms one compact
          volume directly under the scene root. Projects get stable, evenly spaced ring slots; the
          ring grows evenly instead of pushing groups around, so repositories sharing an owner never
          merge. The Authors panel counts
          <em>author instances</em> and badges each with its project.
        </p>
        <p class="muted small">
          Author filters are project-scoped: hiding an instance hides that person only in that project,
          while the same person in another project stays visible. Tokens are per host, and a
          <strong>Token host</strong> selector appears when the rows mix providers. Repositories download
          in parallel. Multi-repository playback waits for every row to settle, merges the commits in
          chronological order, then plays the complete history: each project joins at its first commit
          date and the animation ends after the last event. A single repository still streams live.
          A failed repository does not abort the rest: the successful projects stay loaded with a
          warning and a status such as <strong>Ready · N of M repositories failed</strong>.
        </p>
      </section>

      <section>
        <h3>Gamepad & head tracking</h3>
        <p class="muted small">
          <strong>Settings → Camera</strong> can hand the camera to a gamepad or to the device's gyroscope. The pad
          flies a free 6-DOF camera: the left stick rotates (yaw and pitch), the right stick rolls and thrusts, the
          D-pad strafes and rises or sinks, and <kbd>A</kbd> recalibrates the head tracking. Rotation is a quaternion
          applied in the camera's own frame, so the sticks feel like a head rotation and roll is possible at all; the
          orbit view is remembered, so <strong>Reset</strong> or a mouse drag hands the camera straight back.
        </p>
        <p class="muted small">
          Head tracking follows the gyroscope: the camera orientation comes from the device and its up vector is the
          device's up rotated by the gyroscope, so the horizon follows your head. <strong>Clicking the scene</strong>
          (or pressing <kbd>A</kbd>) recalibrates — the current pose becomes the reference and the view does not move —
          which is how you aim the scene exactly at the orientation you are holding.
        </p>
      </section>

      <section>
        <h3>WebXR 6DoF tracking &amp; physical locomotion</h3>
        <p class="muted small">
          <strong>Enter VR</strong> (or the <strong>VR</strong> toolbar button) opens an <code>immersive-vr</code>
          session when the browser and device support it; <strong>Enter XR AR</strong> opens <code>immersive-ar</code>
          when that mode is available. Unsupported modes stay visibly disabled with an explanation, and WebXR is not
          required for the desktop page, mouse, touch, keyboard, gamepad or gyroscope controls. While an XR session
          runs, native WebXR owns the headset pose: the gyroscope and gamepad camera controller is suspended and the
          exact previous desktop camera and control state is restored when the session ends.
        </p>
        <p class="muted small">
          Inside the session the <strong>whole interface travels with you</strong> as one WebGL-rendered canvas plane:
          header, commit/stats/overview cards, footer timeline and transport, plus Activity, Authors, Settings, Help,
          Warnings and an XR Settings tab. Its centre is transparent so the tree stays visible, and gaze+dwell (rest
          the reticle for 2 seconds) activates controls. The Settings → Camera panel on the desktop exposes the same
          tracking status, movement settings and calibration controls.
        </p>
        <p class="muted small">
          <strong>Physical movement is real 6DoF.</strong> The WebXR viewer pose supplies head position (X, Y, Z) and
          full orientation (pitch, yaw and roll) every frame; Gource converts that Y-up pose into its Z-up tabletop
          and moves the separate player rig, never the headset's local pose. At the default 1:1 movement scale, walking
          physically moves you through the scene. <strong>Physical movement sensitivity</strong> and
          <strong>virtual movement scale</strong> multiply the tracked displacement (default 1× each); changing them
          mid-session rebases around the current pose so the view never jumps. <strong>Recalibrate position</strong>
          re-anchors the tracking origin without moving the view; <strong>Reset / recenter view</strong> returns the
          player anchor to the selected Origin/Gource/Top preset and faces the repository. Reference-space reset
          events and tracking loss are handled by re-anchoring smoothly; tracking status shows Ready, Session starting,
          Tracking, Tracking limited (orientation-only devices), Tracking lost, Recovering and Session ended.
        </p>
        <p class="muted small">
          <strong>Play-area boundaries:</strong> if the platform exposes WebXR <code>bounded-floor</code> bounds they
          are read and drawn around the floor with a configurable warning distance. If bounded bounds are unavailable,
          the optional boundary is an explicitly <em>user-defined virtual radius</em>, not an operating-system guardian.
          The boundary turns amber when approaching and red when outside. Gource never integrates accelerometer data
          or fabricates tracking; devices that report orientation-only poses are labelled as limited.
        </p>
        <p class="muted small">
          <strong>Origin, Gource and Top</strong> are player-anchor presets: selecting one repositions the player and
          yaw to a useful exploration spot (Top uses the Top preset height), after which physical walking remains in
          control. <strong>Zoom + / −</strong> dollies the player anchor along the current view direction. The
          <strong>Recenter</strong> button/trigger moves the floating menu back in front of you without moving the
          camera. Exiting restores the exact desktop camera, clipping planes and transforms.
        </p>
      </section>

      <section>
        <h3>AR mode (page &amp; XR)</h3>
        <p class="muted small">
          The <strong>AR</strong> button turns on page AR: the browser asks for the rear camera and shows the
          transparent scene over the live camera feed on a phone or laptop. On devices with WebXR AR support,
          <strong>XR AR</strong> starts an <code>immersive-ar</code> passthrough session with native WebXR viewer
          tracking and the same 6DoF locomotion, play-area boundary and in-scene gaze UI as VR; the
          <strong>AR / VR</strong> header button switches modes when the device supports both. Page AR requires
          <code>getUserMedia</code> and a secure context; WebXR AR support is device and browser specific. Exports and
          live recordings always keep the normal opaque backdrop.
        </p>
      </section>

      <section>
        <h3>Android app</h3>
        <p class="muted small">
          The signed Android app bundles this exact web build offline at a secure local origin. Native bridges add
          Android rotation-vector gyroscope streaming for the existing head-tracking camera mode, runtime camera and
          microphone permissions (page AR and microphone music source), the Android document picker for MP3 uploads,
          chunked saving of exported WebM/MP4 videos into Downloads, clipboard paste for tokens, immersive fullscreen
          and hardware Back handling. Touch orbit, pan, zoom, playback, filters, music and export work as on the web.
          WebXR immersive VR/AR sessions are not exposed by Android WebView; the app shows that status honestly and
          keeps page AR, 3D exploration and rotation-vector head tracking available (use Chrome on Android for WebXR
          AR on supported devices).
        </p>
        <p v-if="!inAndroidApp" class="muted small">
          <a class="btn small primary" :href="ANDROID_APK_URL" target="_blank" rel="noreferrer noopener">
            ⬇ Download Android APK
          </a>
        </p>
      </section>

      <section>
        <h3>Reading the activity</h3>
        <p class="muted small">
          Every commit is shown while it happens: the changed files pulse in the colour of the change (green added,
          amber modified, red deleted, violet renamed) and a beam connects each of them to the author who made the
          change. The bigger the change in a file, the wider and brighter its beam — a 1000-line commit draws a
          strong ray, a one-line tweak a thin one. Authors are drawn above the rays, spheres and branches so they are
          never hidden, and they move with a spring rather than jumping, so you can follow a contributor across the
          tree.
        </p>
      </section>

      <section>
        <h3>Music & microphone</h3>
        <p class="muted small">
          Settings → Music loads an MP3 and sets the animation length to the exact duration of the track (the
          timeline is stretched or compressed to match, and clearing the track restores the pacing-derived length),
          and can switch on the audio-reactive visuals. The track is analysed once
          (bass, low mids, midrange, the vocal range and short clap transients), so the same performance drives
          live playback and the exported video: bass rotates the plasma's hue, claps cycle and flash the file
          colours, low mids pulse the folder spheres, the midrange brightens the branches, and the vocal range makes
          the author avatars breathe. The reaction follows the same fade-in and fade-out envelope as the audio, and
          the toggle leaves the track playing — it only stops the animation from reacting to it.
        </p>
        <p class="muted small">
          The same tab can take its audio from the <strong>microphone</strong> instead of the file. It is analysed
          live with the same bands and drives the visuals in real time through the same fade envelope, so reactions
          fade in and out with the recording in either mode, and nothing is played back through the speakers. Live
          recordings mix the faded microphone in place of the file; the deterministic frame-by-frame export is
          video-only while the microphone is selected, because a live input cannot be replayed identically twice.
        </p>
      </section>

      <section>
        <h3>Branches</h3>
        <p class="muted small">
          The branch lines follow the Gource convention: they are drawn behind the nodes, so a line
          passing across a file or folder sphere disappears behind it, and each line starts
          at the edge of its parent and stops at the edge of its child instead of running into the
          middle of a sphere. Edge dimming is adjustable in Settings → Visual.
        </p>
      </section>

      <section>
        <h3>Beams</h3>
        <p class="muted small">
          A commit sends a beam from the author to every file it changed. By default that beam is directional: a bright
          head leaves the avatar, travels to the element and lights the rest of the line as it arrives, with a comet
          tail behind it. Rays are depth tested like the rest of the scene, so a beam that passes behind a file or
          folder sphere disappears behind it instead of painting across it. Settings → Visual switches between
          <em>Travelling head</em> and the classic <em>Solid ray</em> (a full-length line drawn immediately) and sets
          the travel time.
        </p>
      </section>

      <section>
        <h3>Activity</h3>
        <p class="muted small">
          The Activity panel (<kbd>H</kbd>) shows when the work happened. The first chart is a density heatmap of
          commits per weekday and hour of day (UTC) — horizontal is the hour, vertical the weekday. The second is
          a pixel-by-pixel hour × day heatmap for the whole year (the last 365 days) — hours run vertically and
          every day gets its own column horizontally — where the cell shade shows commit density and the inner
          mark shows the commit size in lines changed. The third is a
          GitHub-style contribution calendar for the last 53 weeks, where the rightmost column is the week of the
          current commit date, so it slides as the animation plays and days that have not happened yet stay empty.
          All charts count only what has already happened at the playback position — scrubbing backwards removes
          the future — and all follow the active filters, so hiding authors, folders or a date range changes what
          they count.
        </p>
      </section>

      <section>
        <h3>Video export</h3>
        <p class="muted small">
          The default export renders the animation frame by frame from the beginning at exactly 60 fps, following the
          playback speed you selected, using the browser's WebCodecs encoders (hardware when available, software
          otherwise). The video includes the info panel, the timeline, the overview (with its heading and the
          directories/files/authors legend) and the activity charts, drawn with the same code as the on-screen panels,
          with the panel rectangles laid out so they never overlap at any frame size.
          Because the clock is driven by the frame index rather than by real time, a slow machine produces the same
          video as a fast one — it just takes longer. WebM (VP9) is the default; MP4 (H.264) is offered when the
          browser can encode it. Frames are streamed straight to the encoder, so memory stays flat, and the file is
          finalised (encoder flushed, durations patched) before it is offered for download. The live capture mode is
          still there for capturing manual camera moves in real time.
        </p>
        <p class="muted small">
          A background MP3 loaded in Settings → Music sets the animation length and is included in both export
          modes. The fade-out ends with the final animation frame, and the exported audio is rendered to the exact
          video length: Opus for WebM, AAC for MP4. If the browser lacks the audio encoder for the chosen container,
          export stops with an explanation — choose WebM or remove the track. Live capture adds the music when the
          selected format supports audio, and otherwise records video only. With the microphone selected, live
          capture records the faded microphone instead and the deterministic export is video-only.
        </p>
      </section>

      <section>
        <h3>Filters</h3>
        <p class="muted small">
          Settings → Filters hides folders: the ignore list removes whole trees from the visualization —
          vendored dependencies, generated output, anything you do not want to watch. An entry such as
          <code>third_party</code> hides any folder with that name at any depth (case-insensitively);
          <code>third*</code> is a glob and <code>src/vendor</code> matches one path. Hidden folders — any folder
          whose name starts with a dot, such as <code>.github</code> or <code>.vscode</code> — have their own
          toggle, because they are tooling rather than code; hidden <em>files</em> like <code>.gitignore</code> are
          left alone. Commits are never dropped by
          the ignore list: a commit that only touched ignored folders still plays, it just has no files to highlight,
          and the +/- counters only count what is left.
        </p>
      </section>

      <section>
        <h3>Plasma</h3>
        <p class="muted small">
          Files and folders are instanced sphere geometry shaded by an ambient and a key light, with the palette
          carried by the material and the real file size carried by the radius. The colours stay saturated because
          the palette is authored in sRGB.
        </p>
        <p class="muted small">
          The <strong>activity plasma</strong> is a ray-marched volume that forms around the files
          with the most recent changes. Every change adds heat to the file it touched, the heat decays over a few
          seconds, and the hottest files become glowing blobs whose size and strength follow that heat — so the
          plasma grows where work is happening and fades away when it stops. It is drawn after the branch lines and
          the spheres, with the depth test on, so their silhouettes clip the volume and it never brightens a file or
          a folder; particles, beams, avatars and labels still draw on top. The bass rotates and breathes its hue,
          and Settings → Visual exposes the toggle, intensity, opacity, sharpness, metaball weight, radius, decay
          time, volume height and march quality.
        </p>
      </section>

      <section>
        <h3>Dynamic layout</h3>
        <p class="muted small">
          Folder and file placement follows Gource's own algorithm. A folder's radius is the square root of the area
          its subtree needs, and its parent keeps it that far away, so a folder that grows pushes its siblings
          outwards instead of overlapping them. Inside a folder, files are grouped on concentric rings — one file
          diameter apart, as many per ring as its circumference allows — and a sphere that grows with its file size
          expands the rings smoothly. Directories are placed by a force relaxation: gravity towards their ideal
          distance from the parent, an outward push, and repulsion from their siblings, with a projection pass that
          guarantees no two spheres ever overlap. Positions are derived from the repository state alone, so the same
          history always produces the same map. Settings → Visual can pin every node to its path-derived position
          instead.
        </p>
      </section>

      <section>
        <h3>Sphere sizes</h3>
        <p class="muted small">
          File spheres grow with the file size. Sizes come from the host's own file listing for the newest commit in
          the loaded window (GitHub: one recursive tree request), so they are real byte counts rather than estimates.
          The scale is logarithmic against the 95th percentile, which keeps small files visible and stops a single
          generated file from flattening the scale. Files the host does not report — and every file when sizes are
          unavailable — fall back to line activity, and the Settings panel shows exactly how many spheres use which.
          The mapping can be switched to line activity or to uniform spheres, and file labels show the size of the
          files that were just changed.
        </p>
      </section>

      <section>
        <h3>Where the data comes from</h3>
        <p class="muted small">
          Repository history is read straight from the host's REST API in your browser — nothing is uploaded to a
          server by this app, and no repository is cloned. Commits, authors, timestamps, messages and changed file
          paths are taken verbatim from the API. When a host cannot deliver file-level data (GitHub rate limits,
          merge commits the API reports without files, truncated 300-file commits), the commit is still shown and the
          gap is marked instead of being filled with invented data.
        </p>
      </section>

      <section>
        <h3>Rate limits & quotas</h3>
        <ul class="bullets muted small">
          <li>GitHub allows <strong>60 requests/hour</strong> anonymously. The commit list is cheap (1 request per 100 commits) but file changes cost one request per commit, so anonymous loads stop at roughly 50 commits.</li>
          <li>Add a personal access token in the repository screen (it is stored only in your browser) to raise the quota to 5,000 requests/hour and to load private repositories.</li>
          <li>Everything fetched is cached locally, so reloading the same repository costs almost no quota.</li>
          <li>When a quota runs out mid-load, the commits already retrieved are kept and the rest are marked as missing file data.</li>
          <li>Very large repositories are loaded as a window: pick a snapshot size, or start from the first commit to watch the project grow from its beginning.</li>
        </ul>
      </section>

      <section>
        <h3>Deterministic playback</h3>
        <p class="muted small">
          The same history with the same settings always produces the same sequence of events: scheduling, layout and
          visibility are derived purely from commit data (idle gaps are compressed with a fixed, documented curve).
          Seeking re-evaluates the scene from the timeline rather than replaying it, so scrubbing is instant and still
          exact.
        </p>
      </section>

      <section>
        <h3>Not affiliated</h3>
        <p class="faint small">
          Inspired by the original Gource by Andrew Caudwell. This is an independent browser implementation with its
          own renderer; it shares no code with the original.
        </p>
      </section>

      <footer>
        <button class="btn primary" type="button" @click="$emit('close')">Got it</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.help-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(3, 5, 10, 0.72);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  z-index: 20;
}

.help {
  width: min(720px, 100%);
  max-height: 100%;
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.head h2 {
  font-size: 18px;
}

section h3 {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-faint);
  margin-bottom: 8px;
}

section p {
  margin: 0;
}

.small {
  font-size: 12.5px;
}

.grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 6px 16px;
  font-size: 12.5px;
}

.grid li {
  display: flex;
  align-items: center;
  gap: 10px;
}

.keys {
  min-width: 96px;
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--panel-border);
  font-size: 11.5px;
  text-align: center;
}

.bullets {
  margin: 0;
  padding-left: 18px;
}

.bullets li {
  margin-bottom: 6px;
}

footer {
  display: flex;
  justify-content: flex-end;
}

/*
 * Phones: full-width sheet inside the safe area, ending above the playback bar.
 * The header sticks so the close button is always reachable.
 */
@media (max-width: 760px), (max-width: 949px) and (max-height: 480px) {
  .help-backdrop {
    height: 100dvh;
    align-items: stretch;
    padding: calc(var(--safe-top) + 8px) calc(var(--safe-right) + 8px) var(--stage-playback-offset)
      calc(var(--safe-left) + 8px);
  }

  .help {
    width: 100%;
    max-height: 100%;
    height: 100%;
    padding: 16px;
    gap: 14px;
  }

  .head {
    position: sticky;
    top: 0;
    z-index: 1;
    margin: -16px -16px 0;
    padding: 14px 16px 10px;
    background: var(--panel-solid);
    border-radius: var(--radius) var(--radius) 0 0;
  }

  .head .btn {
    min-width: 36px;
    min-height: 36px;
  }

  .grid {
    grid-template-columns: 1fr;
    gap: 6px;
  }

  .keys {
    min-width: 88px;
  }

  footer .btn {
    min-height: 36px;
  }
}
</style>
