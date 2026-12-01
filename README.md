# Choten

Core build of a 3D F1 driving game. Car: Cadillac MAC-26. Track: Suzuka, 2001 layout.
Three.js, vanilla JS, no build step.

## Run it

Just double-click `index.html`. No server needed.

That wasn't true in the first build — browsers block ES module scripts and
local file fetches under `file://`, which is what gave the CORS error. Fixed
by switching to classic (non-module) scripts and embedding both models as
base64 inside `assets/car-data.js` / `assets/track-data.js`, so the game
never fetches a local file at all. The one thing that still needs internet
is three.js itself, pulled from a CDN (a few hundred KB) — the 3D models
need no connection.

Trade-offs that come with this:
- First open still has a pause on "decoding models…" while the browser
  decodes the embedded data and builds the scene. Much shorter than the first
  version (see "Load speed" below), but not instant.
- Pinned to three.js r128 instead of a current release, because modern
  three.js only ships its loader/post-processing addons as ES modules —
  r128 is the newest version that still has classic non-module builds of
  everything this game uses.
- If you'd rather have a current three.js + real streaming/progress, the
  module+server version (what this was before) is the better option —
  happy to hand that back over a local server if you want it instead.

## Controls

| Key | Action |
|---|---|
| W / S | throttle / brake & reverse |
| A / D | steer |
| Space | handbrake (drift) |
| C | cycle camera (chase / close) |
| R | reset to start |
| V | telemetry overlay (live x/y/z/heading — for calibrating the start line, see below) |
| M | mute |

## Known gaps, straight up

- **Start position is a guess.** Neither glTF has a tagged start/finish node,
  and I can't render the scene from here to eyeball it. `CONFIG.START_POS` /
  `START_HEADING` in `main.js` are a reasonable guess from the cluster of
  pit-building-looking geometry in the track data. Drive, press **V**, find
  the real grid, paste the numbers in.
- **If the car drives backwards relative to the camera**, set
  `CONFIG.MODEL_FORWARD_OFFSET` to `Math.PI` — one-line fix for the model's
  own facing, same uncertainty as above.
- **No wall/barrier collision yet.** The track mesh has them, but colliding
  against a merged scene that's a few hundred megs of geometry is a bigger
  job than "core game" scope. Ground-height follow (so the car sits on slopes,
  bridges, etc.) is in; driving through a guardrail is not, yet.
- **No real lap detection.** The lap clock starts on first throttle and resets
  with R — there's no finish-line trigger because there's no tagged
  finish-line geometry to trigger off yet. Once the start/finish line is
  pinned down (see above), it's a small addition.
- **No per-wheel spin.** The car ships as one combined mesh, not separate
  wheel objects, so wheel rotation isn't wired up.
- **each::sense (the `sound-effects` skill) wasn't used.** It calls an
  external API (eachlabs.ai) over the network with an API key, neither of
  which this environment had. Used plain Web Audio synthesis instead — no
  dependency, and it lets the engine note track RPM live instead of looping
  a fixed clip.

## What's in the build

- Procedural sky (gradient + sun dome, hand-written GLSL) instead of a flat
  color, lit to roughly match the sun direction.
- Ground-follow via raycasting — the car sits on the track surface across
  slopes and elevation changes rather than driving on a fixed plane.
- Semi-arcade physics: speed-sensitive steering, a grip/handbrake model for
  drift, body roll and pitch under cornering/braking/accel.
- Car paint gets a clearcoat + fresnel rim-light shader patched onto the
  existing materials (not a full shader replacement — the model's own
  paint/texture work stays, this just adds the sheen).
- Post-process pass: speed-reactive vignette + chromatic aberration.
- Engine note, tire screech, and gear-click synthesized live from Web Audio,
  all driven by the physics state (no audio files).
- HUD built quiet-chrome first — one accent color, no gradients/glow/emoji,
  tabular numerals — after the Unslop method
  ([@heydamir](https://x.com/heydamir), CC BY 4.0).

## File sizes

`assets/car-data.js` (~19MB) and `assets/track-data.js` (~48MB) are the car
and track as base64 text. Both already have their textures baked in, so the
loose `textures/` folders from your original downloads aren't needed.

## Load speed

Slow part was never the JS — it was ~136MB of PNG textures (318 on the track
alone) being decoded and uploaded to the GPU. The embedded models were
recompressed: opaque textures to JPEG, textures with real transparency kept
as PNG, normal maps at higher JPEG quality, and size caps of 2048px (car)
and 1024px (track). Models went from ~136MB to ~50MB, and base64 decoding
now uses the browser's native decoder, with car and track processed
concurrently.

Cost: some texture sharpness. Car livery/paint was 4096px, now 2048px; track
textures capped at 1024px (a few were 2048/4096). If you want it sharper,
the caps are the two numbers in the optimize step — say so and I'll rebuild
with higher ones.

## If it won't load

The loading screen shows the current step, a running seconds counter, and any
error text directly on the page. The console (F12) logs `[choten]` lines with
timestamps per step. If it stalls, the step name and the error text are what's
needed to diagnose it.
