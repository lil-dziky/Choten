// ============================================================================
// CHOTEN — core driving game
// Car: Cadillac MAC-26 (f1_2026_mac26.glb)  Track: Suzuka 2001 (suzukibananini.glb)
// ============================================================================

// Classic script, not a module — THREE and its addons (GLTFLoader,
// EffectComposer, RenderPass, ShaderPass) are already on window via the
// plain <script> tags in index.html, loaded before this file.

// The only thing that still needs the internet is three.js itself (a few
// hundred KB from a CDN) and the CDN addon scripts. If that's blocked
// (offline, firewall), fail loudly here instead of a blank page + console error.
if (typeof THREE === 'undefined' || !THREE.GLTFLoader || !THREE.EffectComposer) {
  const err = document.getElementById('loaderErr');
  err.style.display = 'block';
  err.textContent =
    "Couldn't load three.js from the CDN (jsdelivr).\n\n" +
    "Car and track are embedded locally and need no internet, but the three.js\n" +
    "engine itself is still pulled from a CDN (a few hundred KB) — check your\n" +
    "connection and reload.";
  throw new Error('THREE failed to load from CDN');
}
if (typeof CAR_GLB_CHUNKS === 'undefined' || typeof TRACK_GLB_CHUNKS === 'undefined') {
  const err = document.getElementById('loaderErr');
  err.style.display = 'block';
  err.textContent =
    "assets/car-data.js or assets/track-data.js didn't load.\n" +
    "Make sure the assets folder sits next to index.html, unmodified.";
  throw new Error('embedded model data missing');
}

// ============================================================================
// CONFIG — tune the game here
// ============================================================================
const CONFIG = {
  // Guessed start position (world space, after Three.js loads the track).
  // The track's node transform is baked into the glTF, so no extra axis
  // correction is applied here. Press V in-game to see live x/y/z + heading
  // and dial these two in once you've actually seen the track.
  START_POS: new THREE.Vector3(490, 300, 450),
  START_HEADING: 0, // radians

  // If the car drives backwards relative to the camera/steering, flip this
  // to Math.PI. It's a static correction for the model's own forward axis.
  MODEL_FORWARD_OFFSET: 0,

  // Ride height: raises/lowers the car relative to the raycast-detected
  // road surface. Tune after first look if wheels float or clip.
  RIDE_HEIGHT: 0.0,

  // --- physics (metres, seconds — the assets are modeled at real scale) ---
  MAX_SPEED: 95,           // m/s (~342 km/h)
  MAX_REVERSE_SPEED: 8,    // m/s
  ENGINE_ACCEL: 24,        // m/s^2 at low speed
  BRAKE_DECEL: 42,         // m/s^2
  ROLL_RESIST: 2.2,        // m/s^2, constant drag while coasting
  DRAG_COEFF: 0.0020,      // quadratic air drag
  MAX_STEER: 0.60,         // radians, full lock at low speed
  STEER_SPEED: 3.2,        // how fast steering input reaches MAX_STEER
  TURN_RATE: 1.65,         // heading change scalar
  GRIP_NORMAL: 9.0,        // velocity-to-heading alignment rate (grip)
  GRIP_HANDBRAKE: 1.1,     // same, while handbrake held (drift)
  SLIP_SOUND_THRESHOLD: 0.08, // radians between heading and velocity dir

  NUM_GEARS: 7,

  GROUND_RAY_UP: 14,
  GROUND_RAY_DOWN: 400,
};

const SUN_WORLD_DIR = new THREE.Vector3(0.45, -0.58, 0.68).normalize(); // sun -> ground

// Framerate-independent exponential smoothing. Written locally rather than
// relying on THREE.MathUtils.damp since that helper isn't present in every
// three.js version — MathUtils.lerp has been stable for years.
function damp(a, b, lambda, dt) {
  return THREE.MathUtils.lerp(a, b, 1 - Math.exp(-lambda * dt));
}

// ============================================================================
// DOM
// ============================================================================
const el = (id) => document.getElementById(id);
const dom = {
  loader: el('loader'), loaderLog: el('loaderLog'), loaderFill: el('loaderFill'), loaderPct: el('loaderPct'), loaderErr: el('loaderErr'),
  hud: el('hud'), hint: el('hint'), toast: el('toast'),
  speedVal: el('speedVal'), speedArc: el('speedArc'), gear: el('gear'), gdot: el('gdot'),
  timerVal: el('timerVal'), debug: el('debug'), muteState: el('muteState'),
};
const SPEED_ARC_LEN = 238.76; // 2*pi*38

// ============================================================================
// THREE SETUP
// ============================================================================
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputEncoding = THREE.sRGBEncoding; // r128 color-management API (pre outputColorSpace)
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const FOG_COLOR = new THREE.Color(0xcf8f73);
scene.fog = new THREE.FogExp2(FOG_COLOR, 0.0018);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 3600);

// ============================================================================
// SKY — procedural dome shader (atmospheric-scattering style gradient + sun)
// ============================================================================
const skyGeo = new THREE.SphereGeometry(3000, 32, 16);
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  fog: false,
  uniforms: {
    uSunDir: { value: SUN_WORLD_DIR.clone().negate() },
    uColorTop: { value: new THREE.Color(0x16213a) },
    uColorHorizon: { value: new THREE.Color(0xf0976a) },
    uColorBottom: { value: new THREE.Color(0x14110f) },
    uSunColor: { value: new THREE.Color(0xffe3b0) },
  },
  vertexShader: `
    varying vec3 vWorldPosition;
    void main(){
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPosition = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `,
  fragmentShader: `
    varying vec3 vWorldPosition;
    uniform vec3 uSunDir;
    uniform vec3 uColorTop;
    uniform vec3 uColorHorizon;
    uniform vec3 uColorBottom;
    uniform vec3 uSunColor;

    float hash(vec2 p){
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    void main(){
      vec3 dir = normalize(vWorldPosition);
      float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 sky = mix(uColorBottom, uColorHorizon, smoothstep(0.0, 0.30, h));
      sky = mix(sky, uColorTop, smoothstep(0.30, 1.0, h));

      float sunAmt = max(dot(dir, normalize(uSunDir)), 0.0);
      float sunDisk = smoothstep(0.9994, 0.9998, sunAmt);
      float sunGlow = pow(sunAmt, 48.0) * 0.55;

      vec3 col = sky + uSunColor * sunGlow + uSunColor * sunDisk * 3.0;
      col += (hash(dir.xz * 400.0) - 0.5) * 0.008; // dither, avoids banding
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
const sky = new THREE.Mesh(skyGeo, skyMat);
scene.add(sky);

// ============================================================================
// LIGHTING
// ============================================================================
const sun = new THREE.DirectionalLight(0xffe0b8, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 140;
sun.shadow.camera.left = -45;
sun.shadow.camera.right = 45;
sun.shadow.camera.top = 45;
sun.shadow.camera.bottom = -45;
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.05; // kills the banded 'acne' stripes on flat surfaces
scene.add(sun);
scene.add(sun.target);

const hemi = new THREE.HemisphereLight(0x8fb3ff, 0x2a2420, 0.30);
scene.add(hemi);

// ============================================================================
// POST-PROCESSING — speed vignette + chromatic aberration
// ============================================================================
// The composer renders the scene into an offscreen target. Two things the old
// setup missed: (1) no multisampling, so every edge was jagged — hence the
// multisampled target; (2) the target was linear, and the final pass wrote it
// to the screen without gamma encoding, so the whole image came out dark and
// contrasty. Marking the target sRGB makes materials encode on the way in.
const comp_w = Math.floor(window.innerWidth * renderer.getPixelRatio());
const comp_h = Math.floor(window.innerHeight * renderer.getPixelRatio());
let composerRT;
if (renderer.capabilities.isWebGL2 && THREE.WebGLMultisampleRenderTarget) {
  composerRT = new THREE.WebGLMultisampleRenderTarget(comp_w, comp_h, { format: THREE.RGBAFormat });
  composerRT.samples = 4;
} else {
  composerRT = new THREE.WebGLRenderTarget(comp_w, comp_h, { format: THREE.RGBAFormat });
}
composerRT.texture.encoding = THREE.sRGBEncoding;
const composer = new THREE.EffectComposer(renderer, composerRT);
composer.addPass(new THREE.RenderPass(scene, camera));
const fxPass = new THREE.ShaderPass({
  uniforms: { tDiffuse: { value: null }, uIntensity: { value: 0 } },
  vertexShader: `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uIntensity;
    varying vec2 vUv;
    void main(){
      vec2 center = vec2(0.5);
      vec2 toCenter = vUv - center;
      float dist = length(toCenter);
      vec2 dir = toCenter / max(dist, 1e-4);
      float aberr = uIntensity * 0.0040 * dist;
      float r = texture2D(tDiffuse, vUv - dir * aberr).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv + dir * aberr).b;
      vec3 col = vec3(r, g, b);
      float vig = smoothstep(0.85, 0.32, dist + uIntensity * 0.10);
      col *= mix(1.0, vig, 0.5 + uIntensity * 0.3);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
fxPass.renderToScreen = true;
composer.addPass(fxPass);

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});

// ============================================================================
// AUDIO — Web Audio synthesis (singleton context, exponential ramps, never
// ramp to literal 0). Engine pitch tracks virtual RPM; screech tracks slip.
// ============================================================================
let audioCtx = null, masterGain, engineOsc1, engineOsc2, engineFilter, engineGain;
let noiseSrc, screechFilter, screechGain;
let muted = false;

function initAudio() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();

  masterGain = audioCtx.createGain();
  masterGain.gain.value = 0.65;
  masterGain.connect(audioCtx.destination);

  engineFilter = audioCtx.createBiquadFilter();
  engineFilter.type = 'lowpass';
  engineFilter.frequency.value = 700;
  engineFilter.Q.value = 1.1;

  engineGain = audioCtx.createGain();
  engineGain.gain.value = 0.001;

  engineOsc1 = audioCtx.createOscillator();
  engineOsc1.type = 'sawtooth';
  engineOsc1.frequency.value = 55;
  engineOsc2 = audioCtx.createOscillator();
  engineOsc2.type = 'sawtooth';
  engineOsc2.frequency.value = 55.3;

  engineOsc1.connect(engineFilter);
  engineOsc2.connect(engineFilter);
  engineFilter.connect(engineGain);
  engineGain.connect(masterGain);
  engineOsc1.start();
  engineOsc2.start();

  const bufSize = audioCtx.sampleRate * 2;
  const noiseBuffer = audioCtx.createBuffer(1, bufSize, audioCtx.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;

  noiseSrc = audioCtx.createBufferSource();
  noiseSrc.buffer = noiseBuffer;
  noiseSrc.loop = true;
  screechFilter = audioCtx.createBiquadFilter();
  screechFilter.type = 'bandpass';
  screechFilter.frequency.value = 2200;
  screechFilter.Q.value = 2.8;
  screechGain = audioCtx.createGain();
  screechGain.gain.value = 0.001;

  noiseSrc.connect(screechFilter);
  screechFilter.connect(screechGain);
  screechGain.connect(masterGain);
  noiseSrc.start();
}

function updateEngineAudio(rpmFrac, throttleAmt) {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  const freq = 52 + rpmFrac * 220;
  engineOsc1.frequency.setTargetAtTime(freq, now, 0.03);
  engineOsc2.frequency.setTargetAtTime(freq * 1.006, now, 0.03);
  engineFilter.frequency.setTargetAtTime(450 + rpmFrac * 3200, now, 0.05);
  const target = muted ? 0.001 : (0.05 + throttleAmt * 0.22 + rpmFrac * 0.08);
  engineGain.gain.exponentialRampToValueAtTime(Math.max(target, 0.001), now + 0.08);
}

function updateScreechAudio(slipAmt) {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  const target = muted ? 0.001 : Math.max(0.001, Math.min(0.35, slipAmt * 0.9));
  screechGain.gain.exponentialRampToValueAtTime(target, now + 0.05);
  screechFilter.frequency.setTargetAtTime(1700 + slipAmt * 1800, now, 0.05);
}

function playGearClick() {
  if (!audioCtx || muted) return;
  const now = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = 'square';
  osc.frequency.value = 1200;
  g.gain.value = 0.001;
  osc.connect(g);
  g.connect(masterGain);
  osc.start(now);
  g.gain.exponentialRampToValueAtTime(0.18, now + 0.005);
  g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
  osc.stop(now + 0.06);
}

function setMuted(v) {
  muted = v;
  dom.muteState.classList.toggle('show', muted);
  if (masterGain) {
    const now = audioCtx.currentTime;
    masterGain.gain.setTargetAtTime(muted ? 0.001 : 0.65, now, 0.05);
  }
}

// ============================================================================
// INPUT
// ============================================================================
const keys = { w: false, a: false, s: false, d: false, space: false };
let cameraMode = 0; // 0 chase, 1 close
let debugOn = false;

window.addEventListener('keydown', (e) => {
  initAudio();
  switch (e.code) {
    case 'KeyW': case 'ArrowUp': keys.w = true; break;
    case 'KeyS': case 'ArrowDown': keys.s = true; break;
    case 'KeyA': case 'ArrowLeft': keys.a = true; break;
    case 'KeyD': case 'ArrowRight': keys.d = true; break;
    case 'Space': keys.space = true; e.preventDefault(); break;
    case 'KeyC': cameraMode = (cameraMode + 1) % CAMERA_RIGS.length; break;
    case 'KeyR': resetCar(); break;
    case 'KeyV': debugOn = !debugOn; dom.debug.classList.toggle('show', debugOn); break;
    case 'KeyM': setMuted(!muted); break;
    case 'BracketLeft': renderer.toneMappingExposure = Math.max(0.2, renderer.toneMappingExposure - 0.1); showToast('exposure ' + renderer.toneMappingExposure.toFixed(2)); break;
    case 'BracketRight': renderer.toneMappingExposure = Math.min(3, renderer.toneMappingExposure + 0.1); showToast('exposure ' + renderer.toneMappingExposure.toFixed(2)); break;
  }
});
window.addEventListener('keyup', (e) => {
  switch (e.code) {
    case 'KeyW': case 'ArrowUp': keys.w = false; break;
    case 'KeyS': case 'ArrowDown': keys.s = false; break;
    case 'KeyA': case 'ArrowLeft': keys.a = false; break;
    case 'KeyD': case 'ArrowRight': keys.d = false; break;
    case 'Space': keys.space = false; break;
  }
});

// ============================================================================
// CAR MATERIAL ENHANCEMENT — clearcoat + fresnel rim via onBeforeCompile.
// Built from scratch (not .copy()) because MeshPhysicalMaterial.copy() reads
// clearcoat/sheen/iridescence sub-objects that a plain MeshStandardMaterial
// (what GLTFLoader gives us) doesn't have, which throws. We only move the
// properties we know exist.
// ============================================================================
function addFresnelRim(material, color, power, strength) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: color };
    shader.uniforms.uRimPower = { value: power };
    shader.uniforms.uRimStrength = { value: strength };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMyWorldPos;\nvarying vec3 vMyWorldNormal;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvMyWorldNormal = normalize(mat3(modelMatrix) * objectNormal);')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvMyWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMyWorldPos;\nvarying vec3 vMyWorldNormal;\nuniform vec3 uRimColor;\nuniform float uRimPower;\nuniform float uRimStrength;')
      .replace('#include <tonemapping_fragment>', `
        vec3 myViewDir = normalize(cameraPosition - vMyWorldPos);
        float rim = pow(1.0 - clamp(dot(normalize(vMyWorldNormal), myViewDir), 0.0, 1.0), uRimPower);
        gl_FragColor.rgb += uRimColor * rim * uRimStrength;
        #include <tonemapping_fragment>
      `);
  };
}

function upgradeToPhysical(std) {
  const phys = new THREE.MeshPhysicalMaterial({
    name: std.name,
    color: std.color ? std.color.clone() : undefined,
    map: std.map || null,
    normalMap: std.normalMap || null,
    normalScale: std.normalScale ? std.normalScale.clone() : undefined,
    roughness: std.roughness !== undefined ? std.roughness : 0.5,
    roughnessMap: std.roughnessMap || null,
    metalness: std.metalness !== undefined ? std.metalness : 0.0,
    metalnessMap: std.metalnessMap || null,
    aoMap: std.aoMap || null,
    aoMapIntensity: std.aoMapIntensity !== undefined ? std.aoMapIntensity : 1,
    emissive: std.emissive ? std.emissive.clone() : undefined,
    emissiveMap: std.emissiveMap || null,
    emissiveIntensity: std.emissiveIntensity !== undefined ? std.emissiveIntensity : 1,
    side: std.side,
    alphaMap: std.alphaMap || null,
    transparent: std.transparent,
    opacity: std.opacity !== undefined ? std.opacity : 1,
    clearcoat: 0.85,
    clearcoatRoughness: 0.09,
  });
  phys.envMapIntensity = 1.3;
  addFresnelRim(phys, new THREE.Color(0xffffff), 2.2, 0.20);
  return phys;
}

function enhanceCarMaterials(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const upgraded = mats.map((m) => {
      if (!m || !m.isMeshStandardMaterial) return m;
      if (m.transparent || (m.opacity !== undefined && m.opacity < 1)) return m; // leave glass/visor
      return upgradeToPhysical(m);
    });
    obj.material = Array.isArray(obj.material) ? upgraded : upgraded[0];
  });
}

// ============================================================================
// LOADING
// ============================================================================
// LoadingManager counts every texture GLTFLoader decodes, which is the only
// per-item progress available while parsing (the .glb has no real URLs).
let stageDetail = '';
const loadManager = new THREE.LoadingManager();
loadManager.onProgress = (url, done, total) => {
  stageDetail = ' · textures ' + done + '/' + total;
  renderStageText();
};
const loader = new THREE.GLTFLoader(loadManager);

// No network fetch: car-data.js / track-data.js (plain <script> tags loaded
// before this file) define CAR_GLB_CHUNKS / TRACK_GLB_CHUNKS — the models as
// arrays of base64 strings. Decoded a chunk at a time with a yield between
// chunks, so the progress bar moves and the page never freezes on one giant
// decode.
const loadT0 = performance.now();
let stageLabel = 'starting';
function setStage(pct, label) {
  stageLabel = label;
  dom.loaderFill.style.width = pct + '%';
  renderStageText();
  console.log('[choten] ' + ((performance.now() - loadT0) / 1000).toFixed(1) + 's  ' + label);
}
function renderStageText() {
  dom.loaderPct.textContent = stageLabel + stageDetail + ' · ' + ((performance.now() - loadT0) / 1000).toFixed(0) + 's';
}

// Finished-step log shown under the progress bar (last 9 lines).
const logLines = [];
function logLine(text) {
  logLines.push('<span class="ok">✓</span> ' + text + '  ' + ((performance.now() - loadT0) / 1000).toFixed(1) + 's');
  dom.loaderLog.innerHTML = logLines.slice(-9).join('\n');
}
logLine('scripts loaded · three.js r' + THREE.REVISION);
// elapsed-seconds ticker: if this stops updating, the main thread is busy
// inside one long synchronous step (it is not crashed)
const stageTicker = setInterval(renderStageText, 500);

function showLoadError(msg) {
  dom.loaderErr.style.display = 'block';
  dom.loaderErr.textContent = msg;
}
window.addEventListener('error', (e) =>
  showLoadError('JS error: ' + e.message + '\n(' + String(e.filename || '').split('/').pop() + ':' + e.lineno + ')'));
window.addEventListener('unhandledrejection', (e) =>
  showLoadError('Error: ' + (e.reason && e.reason.message ? e.reason.message : e.reason)));

const yieldUI = () => new Promise((r) => setTimeout(r, 0));

async function decodeChunks(chunks, label, p0, p1) {
  let total = 0;
  for (const c of chunks) total += (c.length / 4) * 3;
  const last = chunks[chunks.length - 1];
  total -= last.endsWith('==') ? 2 : last.endsWith('=') ? 1 : 0;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < chunks.length; i++) {
    const bin = atob(chunks[i]);
    for (let j = 0; j < bin.length; j++) out[off++] = bin.charCodeAt(j);
    setStage(p0 + ((p1 - p0) * (i + 1)) / chunks.length, label + ' ' + Math.round((100 * (i + 1)) / chunks.length) + '%');
    await yieldUI();
  }
  // The embedded data is zlib-deflated (smaller file); unpack with the
  // browser's native decompressor.
  setStage(p1, label + ' · unpacking'); await yieldUI();
  return inflate(out.buffer);
}

async function inflate(buf) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser has no DecompressionStream — use a current Chrome, Edge, Firefox or Safari.');
  }
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Response(stream).arrayBuffer();
}

function parseGLTF(buf) {
  return new Promise((resolve, reject) => loader.parse(buf, '', resolve, reject));
}

async function loadAll() {
  let t = performance.now();
  const lap = () => { const d = ((performance.now() - t) / 1000).toFixed(1); t = performance.now(); return d + 's'; };
  const mb = (b) => (b.byteLength / 1048576).toFixed(1) + ' MB';

  stageDetail = '';
  const carBuf = await decodeChunks(CAR_GLB_CHUNKS, 'reading car data', 2, 12);
  logLine('car data read · ' + mb(carBuf) + ' · ' + lap());
  const trackBuf = await decodeChunks(TRACK_GLB_CHUNKS, 'reading track data', 12, 32);
  logLine('track data read · ' + mb(trackBuf) + ' · ' + lap());

  stageDetail = '';
  setStage(35, 'building car (geometry + textures)'); await yieldUI();
  const carGltf = await parseGLTF(carBuf);
  logLine('car built · ' + lap());

  stageDetail = '';
  setStage(55, 'building track (geometry + textures, slowest step)'); await yieldUI();
  const trackGltf = await parseGLTF(trackBuf);
  logLine('track built · ' + lap());
  stageDetail = '';
  return [carGltf, trackGltf];
}

let carRig, carVisual, carBody;
let trackMeshes = [];
const raycaster = new THREE.Raycaster();
const DOWN = new THREE.Vector3(0, -1, 0);

loadAll().then(([carGltf, trackGltf]) => {
  setStage(85, 'placing car + track in scene');
  // --- track ---
  const trackRoot = trackGltf.scene;
  trackRoot.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      trackMeshes.push(o);
    }
  });
  const groove = trackRoot.getObjectByName('suzuka_2001_groove');
  if (groove) {
    groove.traverse((o) => {
      if (o.isMesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => { if (m) { m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2; } });
      }
    });
  }
  // Road markings / decals sit on top of the tarmac and z-fight with it:
  // pull every transparent or alpha-cut layer slightly toward the camera.
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const TEX_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap'];
  function polishMaterials(root, envIntensity) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        if (!m) return;
        TEX_KEYS.forEach((k) => { if (m[k]) m[k].anisotropy = maxAniso; }); // sharp textures at grazing angles (roads)
        if (envIntensity !== undefined && 'envMapIntensity' in m) m.envMapIntensity = envIntensity;
        if ((m.transparent || m.alphaTest > 0) && !m.polygonOffset) {
          m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -1;
        }
      });
    });
  }
  polishMaterials(trackRoot, 0.4);
  scene.add(trackRoot);

  // --- car ---
  carBody = carGltf.scene;
  carBody.rotation.y = CONFIG.MODEL_FORWARD_OFFSET;
  enhanceCarMaterials(carBody);
  polishMaterials(carBody);

  carVisual = new THREE.Group();
  carVisual.add(carBody);

  carRig = new THREE.Group();
  carRig.add(carVisual);
  carRig.position.copy(CONFIG.START_POS);
  carRig.rotation.y = CONFIG.START_HEADING;
  scene.add(carRig);

  try {
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat));
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(envScene, 0, 0.1, 100).texture;
    pmrem.dispose();
    logLine('sky reflections built');
  } catch (e) { console.warn('env map failed', e); }
  logLine('scene assembled · ' + trackMeshes.length + ' track meshes');
  setStage(92, 'compiling shaders (may freeze a few seconds)');
  setTimeout(() => {
    try { renderer.compile(scene, camera); } catch (e) { console.warn(e); }
    logLine('shaders compiled');
    setStage(100, 'ready');
    clearInterval(stageTicker);
    dom.loader.classList.add('hidden');
    dom.hud.classList.add('show');
    setTimeout(() => dom.hint.classList.add('fade'), 6000);
    requestAnimationFrame(animate);
  }, 50);
}).catch((err) => {
  console.error('Load failed:', err);
  dom.loaderErr.style.display = 'block';
  dom.loaderErr.textContent =
    "Couldn't build the car or track model from the embedded data.\n\n" +
    "This usually means the tab ran low on memory decoding the embedded\n" +
    "model data — closing other tabs and\n" +
    "reloading often fixes it. Check the browser console (F12) for the exact\n" +
    "error. If it says 'CAR_GLB_CHUNKS is not defined' instead,\n" +
    "assets/car-data.js or assets/track-data.js didn't load — make sure the\n" +
    "assets folder sits next to index.html, unmodified.\n\n" +
    "Error: " + (err && err.message ? err.message : err);
});

// ============================================================================
// GAME STATE
// ============================================================================
const state = {
  speed: 0,          // signed, m/s, + forward
  heading: CONFIG.START_HEADING,
  velDir: new THREE.Vector3(0, 0, 1),
  steer: 0,           // current steer angle
  roll: 0, pitch: 0,  // visual body lean, radians
  gear: 1,
  rpmFrac: 0,
  slip: 0,
  lapRunning: false,
  lapStart: 0,
  lapNow: 0,
};

const CAMERA_RIGS = [
  { back: 9.5, up: 3.4, look: 1.1, fovBoost: 10 }, // chase
  { back: 2.4, up: 1.25, look: 0.6, fovBoost: 4 }, // close
];
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();
let camPosInit = false;

function resetCar(msg) {
  if (!carRig) return;
  carRig.position.copy(CONFIG.START_POS);
  carRig.rotation.y = CONFIG.START_HEADING;
  state.speed = 0;
  state.heading = CONFIG.START_HEADING;
  state.velDir.set(Math.sin(state.heading), 0, Math.cos(state.heading));
  state.lapRunning = false;
  dom.timerVal.textContent = '00:00.00';
  showToast(msg || 'Reset');
}

let toastTimer = null;
function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.remove('show'), 1400);
}

// ============================================================================
// PHYSICS UPDATE
// ============================================================================
function updatePhysics(dt) {
  if (!carRig) return;

  const throttle = keys.w ? 1 : 0;
  const brakeInput = keys.s ? 1 : 0;
  const steerInput = (keys.a ? 1 : 0) - (keys.d ? 1 : 0);
  const handbrake = keys.space;

  // --- longitudinal ---
  const speedAbs = Math.abs(state.speed);
  if (throttle && state.speed >= -0.5) {
    const curve = 1 - THREE.MathUtils.clamp(speedAbs / CONFIG.MAX_SPEED, 0, 1);
    state.speed += CONFIG.ENGINE_ACCEL * (0.25 + 0.75 * curve) * dt;
  } else if (brakeInput && state.speed > 0.3) {
    state.speed -= CONFIG.BRAKE_DECEL * dt;
  } else if (brakeInput && state.speed <= 0.3) {
    state.speed -= CONFIG.ENGINE_ACCEL * 0.5 * dt; // reverse accel
  } else {
    // coast: rolling resistance brings speed to 0
    const dir = Math.sign(state.speed);
    state.speed -= dir * CONFIG.ROLL_RESIST * dt;
    if (Math.sign(state.speed) !== dir) state.speed = 0;
  }
  if (handbrake) state.speed -= Math.sign(state.speed) * CONFIG.BRAKE_DECEL * 0.6 * dt;

  // drag
  state.speed -= Math.sign(state.speed) * CONFIG.DRAG_COEFF * state.speed * state.speed * dt;
  state.speed = THREE.MathUtils.clamp(state.speed, -CONFIG.MAX_REVERSE_SPEED, CONFIG.MAX_SPEED);
  if (Math.abs(state.speed) < 0.02) state.speed = 0;

  // --- steering ---
  const steerTarget = steerInput * CONFIG.MAX_STEER;
  state.steer = damp(state.steer, steerTarget, CONFIG.STEER_SPEED, dt);

  const speedFactor = THREE.MathUtils.clamp(Math.abs(state.speed) / CONFIG.MAX_SPEED, 0, 1);
  const steerAuthority = 1.0 - 0.55 * speedFactor; // less twitchy at high speed
  const headingDelta = state.steer * CONFIG.TURN_RATE * steerAuthority * Math.sign(state.speed || 1) * (Math.abs(state.speed) / 12 + 0.15) * dt;
  state.heading += headingDelta;

  // --- grip / drift: blend velocity direction toward heading-forward ---
  const forward = new THREE.Vector3(Math.sin(state.heading), 0, Math.cos(state.heading));
  const grip = handbrake ? CONFIG.GRIP_HANDBRAKE : CONFIG.GRIP_NORMAL;
  const align = 1 - Math.exp(-grip * dt);
  state.velDir.lerp(forward, align).normalize();

  const slipAngle = state.velDir.angleTo(forward);
  state.slip = damp(state.slip, slipAngle, 8, dt);

  // --- integrate position ---
  // velDir is the heading-aligned travel direction; state.speed's sign already
  // encodes forward/backward, so this one line covers both without double-negating.
  carRig.position.addScaledVector(state.velDir, state.speed * dt);
  carRig.rotation.y = state.heading;

  // --- ground follow ---
  raycaster.set(
    new THREE.Vector3(carRig.position.x, carRig.position.y + CONFIG.GROUND_RAY_UP, carRig.position.z),
    DOWN
  );
  raycaster.far = CONFIG.GROUND_RAY_DOWN;
  const hits = trackMeshes.length ? raycaster.intersectObjects(trackMeshes, false) : [];
  if (hits.length) {
    carRig.position.y = hits[0].point.y + CONFIG.RIDE_HEIGHT;
  } else {
    resetCar('Off track — resetting');
    return;
  }

  // --- visual body roll / pitch (weight transfer feel) ---
  const targetRoll = THREE.MathUtils.clamp(-state.steer * speedFactor * 0.6, -0.12, 0.12);
  const longAccelSign = throttle ? 1 : (brakeInput ? -1 : 0);
  const targetPitch = THREE.MathUtils.clamp(-longAccelSign * 0.03 - (speedFactor * 0.01), -0.05, 0.05);
  state.roll = damp(state.roll, targetRoll, 6, dt);
  state.pitch = damp(state.pitch, targetPitch, 6, dt);
  carVisual.rotation.z = state.roll;
  carVisual.rotation.x = state.pitch;

  // --- gear / rpm (cosmetic virtual gearbox, drives HUD + engine pitch) ---
  const ratio = THREE.MathUtils.clamp(speedAbs / CONFIG.MAX_SPEED, 0, 0.9999);
  const scaled = ratio * CONFIG.NUM_GEARS;
  const newGear = Math.min(CONFIG.NUM_GEARS, Math.floor(scaled) + 1);
  state.rpmFrac = scaled - (newGear - 1);
  if (newGear !== state.gear && speedAbs > 0.5) playGearClick();
  state.gear = newGear;

  // --- lap timer: starts on first meaningful throttle ---
  if (!state.lapRunning && speedAbs > 0.5) {
    state.lapRunning = true;
    state.lapStart = performance.now();
  }
  if (state.lapRunning) state.lapNow = performance.now() - state.lapStart;

  // --- audio ---
  updateEngineAudio(state.rpmFrac, throttle);
  updateScreechAudio(state.slip > CONFIG.SLIP_SOUND_THRESHOLD ? Math.min(1, state.slip * 1.6) : 0);

  // --- sun follows car for tight shadow frustum ---
  sun.position.copy(carRig.position).addScaledVector(SUN_WORLD_DIR, -80);
  sun.target.position.copy(carRig.position);
}

// ============================================================================
// CAMERA
// ============================================================================
function updateCamera(dt) {
  if (!carRig) return;
  const rig = CAMERA_RIGS[cameraMode];
  const back = new THREE.Vector3(Math.sin(state.heading), 0, Math.cos(state.heading)).multiplyScalar(-rig.back);
  const desired = carRig.position.clone().add(back).add(new THREE.Vector3(0, rig.up, 0));
  const lookAt = carRig.position.clone().add(new THREE.Vector3(0, rig.look, 0));

  if (!camPosInit) {
    camPos.copy(desired);
    camLook.copy(lookAt);
    camPosInit = true;
  } else {
    const t = 1 - Math.exp(-7 * dt);
    camPos.lerp(desired, t);
    camLook.lerp(lookAt, t);
  }
  camera.position.copy(camPos);
  sky.position.copy(camera.position); // dome stays centred on the viewer
  camera.lookAt(camLook);

  const speedFactor = THREE.MathUtils.clamp(Math.abs(state.speed) / CONFIG.MAX_SPEED, 0, 1);
  const targetFov = 62 + rig.fovBoost * speedFactor;
  camera.fov = damp(camera.fov, targetFov, 4, dt);
  camera.updateProjectionMatrix();

  fxPass.uniforms.uIntensity.value = speedFactor;
}

// ============================================================================
// HUD
// ============================================================================
function formatLap(ms) {
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const cs = Math.floor((ms % 1000) / 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function updateHud() {
  const kmh = Math.round(Math.abs(state.speed) * 3.6);
  dom.speedVal.textContent = kmh;
  const frac = THREE.MathUtils.clamp(Math.abs(state.speed) / CONFIG.MAX_SPEED, 0, 1);
  dom.speedArc.setAttribute('stroke-dashoffset', String(SPEED_ARC_LEN * (1 - frac)));

  const speedAbs = Math.abs(state.speed);
  if (speedAbs < 0.5) dom.gear.textContent = 'N';
  else if (state.speed < 0) dom.gear.textContent = 'R';
  else dom.gear.textContent = String(state.gear);
  dom.gear.classList.toggle('redline', state.rpmFrac > 0.85 && state.gear === CONFIG.NUM_GEARS);

  dom.timerVal.textContent = formatLap(state.lapNow);

  // g-force dot: lateral from steer*speed, longitudinal from throttle/brake
  const lat = THREE.MathUtils.clamp(state.steer / CONFIG.MAX_STEER * (speedAbs / CONFIG.MAX_SPEED) * 1.0, -1, 1);
  const lon = keys.w ? 0.5 : (keys.s ? -0.8 : 0);
  // base centering (-50%,-50%) must stay in the same transform or the dot jumps to the corner
  dom.gdot.style.transform = `translate(calc(-50% + ${-lat * 15}px), calc(-50% + ${-lon * 15}px))`;

  if (debugOn && carRig) {
    const hdgDeg = ((state.heading * 180 / Math.PI) % 360 + 360) % 360;
    dom.debug.textContent =
      `x ${carRig.position.x.toFixed(1)}\n` +
      `y ${carRig.position.y.toFixed(1)}\n` +
      `z ${carRig.position.z.toFixed(1)}\n` +
      `heading ${hdgDeg.toFixed(1)}°\n` +
      `speed ${(state.speed * 3.6).toFixed(1)} km/h\n` +
      `slip ${state.slip.toFixed(2)} rad`;
  }
}

// ============================================================================
// MAIN LOOP
// ============================================================================
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  updatePhysics(dt);
  updateCamera(dt);
  updateHud();
  composer.render();
}
