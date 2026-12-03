# AIRHARP

> **Play the space between your hands.**

AIRHARP is a browser-based spatial musical instrument. Using **100% on-device webcam hand tracking** (or mouse/keyboard Demo Mode), your hands become a responsive musical interface with synchronized Web Audio synthesis, WebGL2 string physics, and local recording & export.

---

## Two Spatial Modes

| Mode | Route | Interaction | Visuals & Audio |
| :--- | :--- | :--- | :--- |
| **AIRHARP** | `#/instrument` | Swipe fingertips across 8–16 virtual strings in 3D space (one-hand or two-hand). | Three.js WebGL2 vibrating strings & pooled particles (`Aurora`, `Ion`, `Ember`, `Void`, `Prism`) + `Ethereal Harp`, `Glass Synth`, `Deep Resonance`, `Atmosphere`. |
| **Air Guitar** | `#/guitar` | Pinch thumb + index on both hands, stretch apart to place custom strings right over your webcam video (lower = bass, higher = treble), then touch or strum to play. | Full-screen mirrored camera feed with luminous vibrating AR strings, green/red hand landmarks, and `Acoustic Guitar` / `Clean Electric` voices. |

---

## Core Capabilities

- **Opt-In Local Privacy Gate:** Camera access is never requested on load. Entering an instrument shows a clear local-processing notice, verifies secure context (`https://` or `localhost`), and lets you choose **Enable camera** or **Try demo**.
- **On-Device MediaPipe Hand Tracking:** Runs `@mediapipe/tasks-vision` `HandLandmarker` in `VIDEO` mode using locally bundled WASM (`/wasm`) and float16 model assets (`/models/hand_landmarker.task`) at 640×480 preferred capture (capped at 720p).
- **Precision Gesture & Pluck Engine:** Applies velocity-adaptive fingertip smoothing, segment-to-string crossing detection (`testVerticalStringCrossing` / `testSegmentIntersection`), confidence gating, displacement thresholds, per-finger/per-hand cooldowns, and spatial hysteresis to prevent jitter bursts.
- **Polyphonic Web Audio Synthesizer:** Builds `AudioContext` strictly on user gesture, featuring 20-voice polyphony with oldest-voice stealing, procedural stereo convolution reverb, bounded lowpassed feedback delay, a `DynamicsCompressorNode` safety limiter, and a `MediaStreamAudioDestinationNode` recording tap.
- **Studio UX & Accessibility:** Includes **Sound & Scale** controls (12 root notes, `Pentatonic`, `Major`, `Minor`, `Suspended`), **Instrument Settings** (`Performance` / `Balanced` / `Quality` modes, camera device switching, landmark visibility toggle, center calibration), a dismissible calibration/first-pluck tutorial, `1`–`9` / `0` keyboard plucks, and `prefers-reduced-motion` support.
- **Local Recording, Replay & Export:** Saves timestamped `PluckEvent` timelines (never video frames or biometric landmarks) and optional `MediaRecorder` audio to IndexedDB (`AirharpDatabase`), with drift-compensated playback, inline rename, two-step delete, and **MIDI** (`.mid` via `@tonejs/midi`), **Audio**, and **JSON** export.

---

## Tech Stack

- **Frontend:** React 19, TypeScript (strict), Vite 6
- **Computer Vision:** `@mediapipe/tasks-vision` (`HandLandmarker`, local WASM + model)
- **3D Graphics:** Three.js (`three`, WebGL2 baseline with 2D Canvas fallback)
- **Audio & MIDI:** Web Audio API, `MediaRecorder`, `@tonejs/midi`
- **Persistence:** Native IndexedDB wrapper (`AirharpDatabase`)
- **Typography & Icons:** Self-hosted `@fontsource/space-grotesk`, `@fontsource/inter`, `@fontsource/jetbrains-mono`, and `lucide-react`
- **Quality & Testing:** Vitest, Testing Library, ESLint (`strictTypeChecked`), Prettier

---

## Local Development

Requires a current **Node.js LTS** release. Run on `http://localhost` (or HTTPS) for webcam access.

```bash
npm install
npm run dev
```

### Verification Scripts

```bash
npm run format:check
npm run typecheck
npm run lint
npm run test
npm run build
```

---

## Deploying to GitHub Pages (HTTPS)

Browsers require **HTTPS** (or `localhost`) for `navigator.mediaDevices.getUserMedia`. This repository includes a ready-to-use GitHub Actions workflow at [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml) that verifies `typecheck`, `lint`, `format:check`, and `test`, resolves `VITE_BASE_PATH` automatically for both `https://<user>.github.io/<repo>/` and custom/root domains, and deploys `dist/` over HTTPS.

### Steps
1. Push this repository to GitHub (default branch `main`).
2. In your GitHub repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Push to `main` (or trigger **Actions → Deploy AIRHARP to GitHub Pages → Run workflow**).
5. Open the published `https://` URL in a desktop browser, click **Enter instrument** or **Play Air Guitar**, and allow camera access (or try **Demo Mode** without a camera).

### Other Static Hosts
- **Netlify / Vercel / Cloudflare Pages:** Build command `npm run build`, output directory `dist`. Asset sizes in `public/` (`hand_landmarker.task` ~7.8 MB, WASM files ~14.7 MB each) are within Cloudflare Pages' 25 MiB per-file limit, and hash routing (`#/`, `#/instrument`, `#/guitar`) requires no server rewrite rules.

---

## Project Structure

```text
src/
  app/            # AppProvider, hash routing, Landing / AIRHARP / Air Guitar views
  audio/          # Polyphonic Web Audio synthesizer & AIRHARP / Guitar presets
  camera/         # Opt-in getUserMedia service, device enumeration & cleanup
  components/     # Stage, controls, tutorials, recording bar & library drawers
  gestures/       # Smoothing, segment-string intersection & GestureEngine
  guitar/         # Two-hand pinch-stretch & pitch-mapped AirGuitarEngine
  instrument/     # PluckEvent contract, ScaleMapper & StringLayout
  recording/      # PerformanceRecorder, PerformancePlayer, AudioCapture, MIDI/JSON export
  storage/        # IndexedDB wrapper & preference/recording persistence
  styles/         # Graphite design tokens & global styles
  tests/          # Unit & integration test suites (Vitest + Testing Library)
  vision/         # MediaPipe HandLandmarkerService, coordinateMapping & DemoTracker
  visuals/        # Three.js WebGL2 InstrumentScene, StringRenderer & ParticleSystem
public/
  models/         # Official MediaPipe hand_landmarker.task model
  wasm/           # Local MediaPipe Vision WASM runtime
```

---

## Privacy & Licenses

- **Privacy:** All webcam frames and hand landmarks stay strictly on your device in browser memory. Nothing is uploaded or stored remotely, and IndexedDB only stores musical `PluckEvent` recordings and UI preferences.
- **Licenses:** Third-party model, WASM, font, and package provenance and licenses are documented in [docs/08_ASSET_LICENSES.md](docs/08_ASSET_LICENSES.md). Implementation progress and hardware test notes are tracked in [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md).
