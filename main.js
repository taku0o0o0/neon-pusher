import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import RAPIER from 'rapier';

/* =========================================================
   NEON PUSHER — 3D coin pusher
   ========================================================= */

const $ = (s) => document.querySelector(s);
const rand = (a, b) => a + Math.random() * (b - a);
const randi = (a, b) => Math.floor(rand(a, b + 1));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (n) => Math.floor(n).toLocaleString('en-US');
const pickW = (arr) => { const t = arr.reduce((s, a) => s + a.w, 0); let r = Math.random() * t; for (const a of arr) { if ((r -= a.w) < 0) return a; } return arr[arr.length - 1]; };

// ---------- Machine dimensions ----------
const FIELD_W = 7.0;          // inner half width
const XR = FIELD_W - 0.6;     // usable x range for spawning
const FRONT_Z = 4.0;          // front edge
const BACK_Z = -11.5;
const PUSH_HALF_D = 2.0, PUSH_H = 1.0;
const PZ_MIN = -4.05, PZ_MAX = -2.45;
const WALL_Z = -4.3;          // front face of the upper stage block
const UPPER_Y = 2.6;          // upper stage floor height
const UPUSH_HALF_D = 1.6, UPUSH_H = 0.8;
const UPZ_MIN = -8.7, UPZ_MAX = -7.5;
const UWALL_Z = -9.0;         // upper back wall front face
const DROP_Z = -8.2, DROP_Y = 6.4;
const GATE_Y = 4.9;
const WIN_HALF = 5.9;         // centre win zone, corners = OUT
const COIN_R = 0.42, COIN_HH = 0.075;
const BIG_R = 0.64, BIG_HH = 0.11;
const BALL_R = 0.72;
const COIN_CAP = 470;
const GEM_COLORS = ['#ff3b5c', '#ffcc33', '#7cff4f', '#18e0ff', '#b46bff'];

// ---------- Save state ----------
const SAVE_KEY = 'neonpusher.v1';
const LAYOUT = 4;
const JP_BASE = { mini: 500, major: 2500, grand: 12000, sjp: 80000 };
const defaultState = () => ({
  wallet: 200, bank: 0, level: 1, exp: 0,
  jp: { ...JP_BASE }, gems: [0, 0, 0, 0, 0], gemSets: 0, stock: 0,
  totalBet: 0, totalWon: 0, bestWin: 0, jpHits: { mini: 0, major: 0, grand: 0, sjp: 0 }, missions: null,
  lastDaily: '', streak: 0, lastSeen: Date.now(), regenAcc: 0, sound: true,
  field: null, phase: 0, played: false, nets: [120, 120], pending: 0,
});
let S;
function loadState() {
  try {
    const j = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    S = Object.assign(defaultState(), j || {});
    S.jp = Object.assign({ ...JP_BASE }, S.jp || {});
    for (const k in JP_BASE) S.jp[k] = Math.max(S.jp[k], JP_BASE[k]);
    S.jpHits = Object.assign({ mini: 0, major: 0, grand: 0, sjp: 0 }, S.jpHits || {});
    if (!Array.isArray(S.gems) || S.gems.length !== 5) S.gems = [0, 0, 0, 0, 0];
    if (!Array.isArray(S.nets) || S.nets.length !== 2) S.nets = [120, 120];
    if (S.layout !== LAYOUT) { S.field = null; S.layout = LAYOUT; }
  } catch (e) { S = defaultState(); }
}
function saveState() {
  if (!S || !ready) return;
  S.lastSeen = Date.now();
  S.field = serializeField();
  S.pending = payQ.reduce((a, q) => a + q.n, 0) + flood.length + floodSrc.reduce((a, f) => a + f.n, 0);
  S.phase = pusherPhase;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { /* storage full / private */ }
}

// ---------- Audio (synth) ----------
const AC = { ctx: null, master: null };
function audioInit() {
  try {
    if (!AC.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      AC.ctx = new C();
      AC.master = AC.ctx.createGain();
      AC.master.gain.value = 0.55;
      const comp = AC.ctx.createDynamicsCompressor();
      AC.master.connect(comp).connect(AC.ctx.destination);
    }
    if (AC.ctx.state !== 'running') AC.ctx.resume();
  } catch (e) { /* no audio */ }
}
function tone(freq, dur, type = 'sine', vol = 0.2, when = 0, slide = 0) {
  if (!AC.ctx || !S.sound) return;
  const t = AC.ctx.currentTime + when;
  const o = AC.ctx.createOscillator(), g = AC.ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(AC.master); o.start(t); o.stop(t + dur + 0.03);
}
const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12);
let lastClink = 0, lastWinSnd = 0;
const sfx = {
  drop() { tone(rand(1500, 1900), 0.07, 'triangle', 0.1); },
  clink() { const n = performance.now(); if (n - lastClink < 45) return; lastClink = n; tone(rand(2600, 4200), 0.07, 'sine', 0.06); tone(rand(5000, 6500), 0.04, 'sine', 0.025, 0.01); },
  win(big) { const n = performance.now(); if (n - lastWinSnd < 70) return; lastWinSnd = n; tone(big ? 1046 : 1568, 0.09, 'square', 0.05); tone(big ? 1568 : 2093, 0.12, 'square', 0.05, 0.05); },
  out() { tone(220, 0.16, 'sawtooth', 0.04, 0, 0.6); },
  gate() { [72, 76, 79, 84].forEach((n, i) => tone(NOTE(n), 0.12, 'square', 0.07, i * 0.05)); },
  tick() { tone(900, 0.025, 'square', 0.03); },
  stop() { tone(330, 0.07, 'square', 0.08); tone(165, 0.1, 'triangle', 0.1); },
  reach() { for (let i = 0; i < 8; i++) tone(NOTE(76 + (i % 2) * 5), 0.08, 'square', 0.06, i * 0.09); },
  bonus() { [72, 76, 79, 84, 79, 84, 88].forEach((n, i) => tone(NOTE(n), 0.16, 'square', 0.07, i * 0.08)); },
  miss() { tone(NOTE(60), 0.12, 'triangle', 0.06); tone(NOTE(55), 0.2, 'triangle', 0.06, 0.1); },
  level() { [67, 72, 76, 79, 84].forEach((n, i) => tone(NOTE(n), 0.2, 'triangle', 0.1, i * 0.07)); },
  jp() {
    const seq = [72, 76, 79, 84, 84, 83, 84, 88, 91, 96];
    seq.forEach((n, i) => { tone(NOTE(n), 0.22, 'square', 0.07, i * 0.11); tone(NOTE(n - 12), 0.22, 'triangle', 0.08, i * 0.11); });
  },
  wheelTick() { tone(1400, 0.02, 'square', 0.04); },
  crash(n) {
    if (!AC.ctx || !S.sound) return;
    const dur = Math.min(2.2, 0.6 + n / 200);
    const buf = AC.ctx.createBuffer(1, AC.ctx.sampleRate * dur, AC.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) { const k = i / d.length; d[i] = (Math.random() * 2 - 1) * Math.pow(1 - k, 2) * (0.5 + 0.5 * Math.sin(i * 0.02 * (1 + Math.random()))); }
    const src = AC.ctx.createBufferSource(); src.buffer = buf;
    const f = AC.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 3200; f.Q.value = 0.7;
    const g = AC.ctx.createGain(); g.gain.value = Math.min(0.5, 0.15 + n / 800);
    src.connect(f).connect(g).connect(AC.master); src.start();
    for (let i = 0; i < Math.min(30, 6 + n / 10); i++) tone(rand(2500, 6000), 0.06, 'sine', 0.04, rand(0, dur * 0.8));
    tone(80, 0.4, 'sine', 0.25, 0, 0.5);
  },
};

// ---------- Renderer / scene ----------
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05010d);
scene.fog = new THREE.Fog(0x05010d, 30, 70);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.45;

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
const camTarget = new THREE.Vector3(0, 4.3, -2.4);
const camDir = new THREE.Vector3(0, 0.72, 1).normalize();

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.45, 0.92);
composer.addPass(bloom);
composer.addPass(new OutputPass());

let shakeT = 0, shakeAmp = 0;
const _jt = new THREE.Vector3(), _jp = new THREE.Vector3(), _jl = new THREE.Vector3();
function frameCamera() {
  const portrait = camera.aspect < 0.9;
  camTarget.y = portrait ? 5.0 : 4.4;
  const vf = THREE.MathUtils.degToRad(camera.fov);
  const hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
  const dW = (portrait ? 10.2 : 9.6) / Math.tan(hf / 2);
  const dH = (portrait ? 10.5 : 9.3) / Math.tan(vf / 2);
  const d = Math.max(dW, dH);
  camera.position.copy(camTarget).addScaledVector(camDir, d);
  if (camBlend > 0.001) {
    const jt = _jt.set(0, jpCamY - 0.3 * jpCamK, TOWER_Z + 0.4);
    const jp = _jp.set(0, jpCamY + (portrait ? 9.5 : 6.8) * jpCamK, TOWER_Z + (portrait ? 10.5 : 7.8) * jpCamK);
    camera.position.lerp(jp, camBlend);
    _jl.copy(camTarget).lerp(jt, camBlend);
    camera.lookAt(_jl);
  } else camera.lookAt(camTarget);
  camera.updateProjectionMatrix();
}
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, true);
  composer.setSize(w, h);
  camera.aspect = w / h;
  frameCamera();
}
window.addEventListener('resize', resize);

// ---------- Canvas textures ----------
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function starPath(g, cx, cy, ro, ri, n = 5, rot = -Math.PI / 2) {
  g.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? ri : ro, a = rot + (i * Math.PI) / n;
    g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  g.closePath();
}
function coinFace(g, w, h, opts) {
  const cx = w / 2, cy = h / 2, R = w / 2;
  const gr = g.createRadialGradient(cx * 0.8, cy * 0.7, 10, cx, cy, R);
  gr.addColorStop(0, opts.c0); gr.addColorStop(0.55, opts.c1); gr.addColorStop(1, opts.c2);
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.strokeStyle = opts.c2; g.lineWidth = w * 0.035;
  g.beginPath(); g.arc(cx, cy, R * 0.9, 0, Math.PI * 2); g.stroke();
  g.lineWidth = w * 0.015;
  g.beginPath(); g.arc(cx, cy, R * 0.74, 0, Math.PI * 2); g.stroke();
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    g.fillStyle = opts.c2;
    g.beginPath(); g.arc(cx + Math.cos(a) * R * 0.82, cy + Math.sin(a) * R * 0.82, w * 0.012, 0, Math.PI * 2); g.fill();
  }
  if (opts.text) {
    g.fillStyle = opts.c2; g.font = `900 ${w * 0.36}px Orbitron, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(opts.text, cx, cy + w * 0.02);
    g.fillStyle = opts.c0; g.fillText(opts.text, cx - w * 0.01, cy);
  } else {
    starPath(g, cx + 3, cy + 4, R * 0.5, R * 0.22); g.fillStyle = opts.c2; g.fill();
    starPath(g, cx, cy, R * 0.5, R * 0.22);
    const sg = g.createLinearGradient(cx - R * 0.5, cy - R * 0.5, cx + R * 0.5, cy + R * 0.5);
    sg.addColorStop(0, '#fffbe0'); sg.addColorStop(1, opts.c1); g.fillStyle = sg; g.fill();
  }
}
function ridgeTex(col1, col2) {
  return canvasTex(256, 16, (g, w, h) => {
    for (let x = 0; x < w; x += 4) { g.fillStyle = (x / 4) % 2 ? col1 : col2; g.fillRect(x, 0, 4, h); }
  });
}
const goldFace = canvasTex(256, 256, (g, w, h) => coinFace(g, w, h, { c0: '#fff4b8', c1: '#f0b52e', c2: '#8b5a0c' }));
const bigFace = canvasTex(256, 256, (g, w, h) => coinFace(g, w, h, { c0: '#ffd9e8', c1: '#ff4f9a', c2: '#6d0a33', text: '10' }));
const goldSideMat = new THREE.MeshStandardMaterial({ map: ridgeTex('#c98f1f', '#ffe08a'), metalness: 1, roughness: 0.32 });
const goldFaceMat = new THREE.MeshStandardMaterial({ map: goldFace, metalness: 1, roughness: 0.28 });
const bigSideMat = new THREE.MeshStandardMaterial({ map: ridgeTex('#b3205e', '#ff9cc6'), metalness: 1, roughness: 0.3 });
const bigFaceMat = new THREE.MeshStandardMaterial({ map: bigFace, metalness: 0.9, roughness: 0.28, emissive: 0x330011 });

// ---------- Lights ----------
scene.add(new THREE.HemisphereLight(0x8a5cff, 0x100018, 0.35));
const sun = new THREE.DirectionalLight(0xfff1dd, 1.5);
sun.position.set(3, 14, 8);
sun.target.position.set(0, 0, -3);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 13, bottom: -13, near: 2, far: 50 });
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0006;
scene.add(sun, sun.target);
const pinkLight = new THREE.PointLight(0xff2fa8, 40, 18, 1.6); pinkLight.position.set(-5, 5, 2); scene.add(pinkLight);
const cyanLight = new THREE.PointLight(0x18e0ff, 40, 18, 1.6); cyanLight.position.set(5, 5, 2); scene.add(cyanLight);
const frontLight = new THREE.PointLight(0xffd58a, 25, 14, 1.6); frontLight.position.set(0, 3, 6); scene.add(frontLight);

// ---------- Cabinet visuals ----------
const neonMat = (hex, k = 3) => new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), toneMapped: false });
const chrome = new THREE.MeshStandardMaterial({ color: 0xdfe3ff, metalness: 1, roughness: 0.12 });
const darkMetal = new THREE.MeshStandardMaterial({ color: 0x140a28, metalness: 0.35, roughness: 0.55 });
const cabinet = new THREE.Group(); scene.add(cabinet);

function box(w, h, d, mat, x, y, z, parent = cabinet) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z); parent.add(m); return m;
}
function tube(len, r, mat, x, y, z, axis = 'x', parent = cabinet) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), mat);
  m.position.set(x, y, z);
  if (axis === 'x') m.rotation.z = Math.PI / 2;
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  parent.add(m); return m;
}

// Playfield floor
const floorTex = canvasTex(512, 1024, (g, w, h) => {
  const gr = g.createLinearGradient(0, 0, 0, h);
  gr.addColorStop(0, '#120628'); gr.addColorStop(1, '#2a0f4e');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(24,224,255,.22)'; g.lineWidth = 2;
  for (let x = 0; x <= w; x += 64) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
  for (let y = 0; y <= h; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
  g.globalAlpha = 0.25;
  for (let i = 0; i < 9; i++) { starPath(g, rand(40, w - 40), rand(40, h - 40), 18, 8); g.fillStyle = '#ff2fa8'; g.fill(); }
  g.globalAlpha = 1;
});
const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, metalness: 0.75, roughness: 0.22 });
const floorMesh = box(FIELD_W * 2, 0.5, FRONT_Z - BACK_Z, floorMat, 0, -0.25, (FRONT_Z + BACK_Z) / 2);
floorMesh.receiveShadow = true;

// Front lip: gold WIN zone & red OUT corners
const winLip = box(WIN_HALF * 2, 0.08, 0.12, neonMat('#ffcc33', 2.2), 0, 0.0, FRONT_Z - 0.06);
const outL = box(FIELD_W - WIN_HALF, 0.08, 0.12, neonMat('#ff3b5c', 2.4), -(WIN_HALF + FIELD_W) / 2, 0.0, FRONT_Z - 0.06);
const outR = outL.clone(); outR.position.x *= -1; cabinet.add(outR);
const outLabelTex = canvasTex(256, 128, (g, w, h) => {
  g.fillStyle = '#ff3b5c'; g.font = '900 64px Orbitron, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('OUT', w / 2, h / 2);
});
for (const s of [-1, 1]) {
  const p = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.4), new THREE.MeshBasicMaterial({ map: outLabelTex, transparent: true, toneMapped: false, opacity: 0.85 }));
  p.rotation.x = -Math.PI / 2; p.position.set(s * (WIN_HALF + FIELD_W) / 2, 0.012, FRONT_Z - 0.45); cabinet.add(p);
}

// Wall guards (bonus)
const guardMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#18e0ff').multiplyScalar(2), transparent: true, opacity: 0.0, toneMapped: false, depthWrite: false });
const guards = [-1, 1].map((s) => box(FIELD_W - WIN_HALF + 0.05, 0.9, 0.08, guardMat, s * (WIN_HALF + FIELD_W) / 2, 0.45, FRONT_Z + 0.05));

// Front tray (catch)
const tray = box(FIELD_W * 2 + 1.6, 0.3, 2.2, darkMetal, 0, -2.2, FRONT_Z + 1.2);
tray.receiveShadow = true;
const trayGlow = box(WIN_HALF * 2, 0.04, 1.6, neonMat('#ffcc33', 0.9), 0, -2.03, FRONT_Z + 1.0);

// Side cabinets
for (const s of [-1, 1]) {
  const side = box(1.0, 13, FRONT_Z - BACK_Z + 1, darkMetal, s * (FIELD_W + 0.5), 4.7, (FRONT_Z + BACK_Z) / 2);
  side.receiveShadow = true;
  tube(FRONT_Z - BACK_Z + 1, 0.06, neonMat(s < 0 ? '#ff2fa8' : '#18e0ff'), s * (FIELD_W + 0.02), 0.35, (FRONT_Z + BACK_Z) / 2, 'z');
  tube(WALL_Z - BACK_Z, 0.06, neonMat(s < 0 ? '#ff2fa8' : '#18e0ff'), s * (FIELD_W + 0.02), UPPER_Y + 0.35, (WALL_Z + BACK_Z) / 2, 'z');
  // JP payout chutes
  const ch = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 2.2, 20, 1, true), chrome);
  ch.position.set(s * (FIELD_W - 0.45), 4.6, -1.6); ch.rotation.z = s * 0.5; cabinet.add(ch);
  const chr = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.06, 8, 24), neonMat('#ffcc33', 3));
  chr.position.set(s * (FIELD_W - 0.95), 3.7, -1.6); chr.rotation.set(Math.PI / 2, 0, s * 0.5); chr.userData.chute = s; cabinet.add(chr);
  tube(9.5, 0.08, neonMat(s < 0 ? '#ff2fa8' : '#18e0ff'), s * (FIELD_W + 0.98), 3.0, FRONT_Z + 0.5, 'y');
  tube(9.5, 0.06, neonMat('#ffcc33', 2), s * (FIELD_W + 0.02), 3.0, FRONT_Z + 0.5, 'y');
  // light bulbs column
  for (let i = 0; i < 9; i++) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8), neonMat('#ffcc33', 2.5));
    b.position.set(s * (FIELD_W + 0.5), -0.9 + i * 1.0, FRONT_Z + 0.52);
    b.userData.bulb = i; cabinet.add(b);
  }
}
const bulbs = []; cabinet.traverse((o) => { if (o.userData.bulb !== undefined) bulbs.push(o); });

// Back wall + screen
box(FIELD_W * 2, UPPER_Y - 1.06, WALL_Z - BACK_Z, darkMetal, 0, (UPPER_Y + 1.06) / 2, (WALL_Z + BACK_Z) / 2);
const upFloor = box(FIELD_W * 2, 0.06, WALL_Z - BACK_Z, floorMat, 0, UPPER_Y - 0.03, (WALL_Z + BACK_Z) / 2); upFloor.receiveShadow = true;
tube(FIELD_W * 2, 0.06, neonMat('#18e0ff'), 0, 1.1, WALL_Z + 0.02, 'x');
tube(FIELD_W * 2, 0.07, neonMat('#ff2fa8'), 0, UPPER_Y - 0.02, WALL_Z + 0.03, 'x');
tube(FIELD_W * 2, 0.05, neonMat('#ffcc33', 2), 0, UPPER_Y - 0.4, WALL_Z + 0.02, 'x');
box(FIELD_W * 2, 9, 0.3, darkMetal, 0, UPPER_Y + UPUSH_H + 0.05 + 4.5, UWALL_Z - 0.15);
tube(FIELD_W * 2, 0.06, neonMat('#18e0ff'), 0, UPPER_Y + UPUSH_H + 0.1, UWALL_Z + 0.02, 'x');
tube(FIELD_W * 2 + 2, 0.09, neonMat('#ff2fa8'), 0, 11.4, UWALL_Z + 0.1, 'x');

const SLOT_W = 1024, SLOT_H = 440;
const slotCanvas = document.createElement('canvas'); slotCanvas.width = SLOT_W; slotCanvas.height = SLOT_H;
const slotCtx = slotCanvas.getContext('2d');
const slotTex = new THREE.CanvasTexture(slotCanvas); slotTex.colorSpace = THREE.SRGBColorSpace; slotTex.anisotropy = 4;
const screenMat = new THREE.MeshBasicMaterial({ map: slotTex, toneMapped: false, color: new THREE.Color(0.8, 0.8, 0.8) });
const screen = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 6.6 * SLOT_H / SLOT_W), screenMat);
screen.position.set(0, 8.0, UWALL_Z + 0.07); cabinet.add(screen);
const screenFrame = box(6.9, 6.9 * SLOT_H / SLOT_W + 0.3, 0.1, chrome, 0, 8.0, UWALL_Z - 0.03);

const logoTex = canvasTex(1024, 192, (g, w, h) => {
  g.font = '900 128px Orbitron, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = '#ff2fa8'; g.shadowBlur = 30; g.fillStyle = '#ffd6f0'; g.fillText('NEON PUSHER', w / 2, h / 2 + 6);
});
const logo = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 1.35), new THREE.MeshBasicMaterial({ map: logoTex, transparent: true, toneMapped: false, color: new THREE.Color(1.6, 1.6, 1.6) }));
logo.position.set(0, 10.35, UWALL_Z + 0.12); cabinet.add(logo);

// Pusher
const pusherGroup = new THREE.Group(); scene.add(pusherGroup);
const pusherTopTex = canvasTex(512, 256, (g, w, h) => {
  g.fillStyle = '#1a0a34'; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(255,47,168,.45)'; g.lineWidth = 6;
  for (let x = -h; x < w; x += 48) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + h, 0); g.stroke(); }
});
const pusherMats = [chrome, chrome, new THREE.MeshStandardMaterial({ map: pusherTopTex, metalness: 0.6, roughness: 0.25 }), chrome, chrome, chrome];
const pusherMesh = new THREE.Mesh(new THREE.BoxGeometry(FIELD_W * 2 - 0.04, PUSH_H, PUSH_HALF_D * 2), pusherMats);
pusherMesh.castShadow = true; pusherMesh.receiveShadow = true;
pusherGroup.add(pusherMesh);
const pusherStrip = box(FIELD_W * 2 - 0.1, 0.12, 0.04, neonMat('#ff2fa8', 3), 0, 0.15, PUSH_HALF_D + 0.01, pusherGroup);
const pusherStrip2 = box(FIELD_W * 2 - 0.1, 0.05, 0.04, neonMat('#18e0ff', 3), 0, -0.3, PUSH_HALF_D + 0.01, pusherGroup);

const upperGroup = new THREE.Group(); scene.add(upperGroup);
const upperMesh = new THREE.Mesh(new THREE.BoxGeometry(FIELD_W * 2 - 0.04, UPUSH_H, UPUSH_HALF_D * 2), pusherMats);
upperMesh.castShadow = true; upperMesh.receiveShadow = true; upperGroup.add(upperMesh);
box(FIELD_W * 2 - 0.1, 0.1, 0.04, neonMat('#18e0ff', 3), 0, 0.12, UPUSH_HALF_D + 0.01, upperGroup);
box(FIELD_W * 2 - 0.1, 0.05, 0.04, neonMat('#ffcc33', 3), 0, -0.22, UPUSH_HALF_D + 0.01, upperGroup);

// Launcher & aim guide
const launcher = new THREE.Group(); scene.add(launcher);
const lBody = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.38, 0.5, 24, 1, true), chrome); launcher.add(lBody);
const lRing = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.05, 8, 32), neonMat('#18e0ff', 3)); lRing.rotation.x = Math.PI / 2; lRing.position.y = 0.25; launcher.add(lRing);
const guideMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#18e0ff').multiplyScalar(1.5), transparent: true, opacity: 0.25, toneMapped: false, depthWrite: false });
const GUIDE_L = DROP_Y - (UPPER_Y + UPUSH_H);
const guide = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, GUIDE_L, 6), guideMat);
guide.position.y = -GUIDE_L / 2; launcher.add(guide);
launcher.position.set(0, DROP_Y + 0.3, DROP_Z);

// Chance gate
const gate = new THREE.Group(); scene.add(gate);
const gateMat = neonMat('#ffcc33', 3);
const gateRing = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.06, 10, 40), gateMat); gateRing.rotation.x = Math.PI / 2; gate.add(gateRing);
const gateLabelTex = canvasTex(256, 64, (g, w, h) => {
  g.font = '900 40px Orbitron, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = '#ffcc33'; g.shadowBlur = 12; g.fillStyle = '#fff2b0'; g.fillText('CHANCE', w / 2, h / 2);
});
const gateLabel = new THREE.Sprite(new THREE.SpriteMaterial({ map: gateLabelTex, transparent: true, toneMapped: false, depthWrite: false }));
gateLabel.scale.set(1.5, 0.375, 1); gateLabel.position.y = 0.45; gate.add(gateLabel);
gate.position.set(0, GATE_Y, DROP_Z);

// ---------- TRAY: won coins clatter into a growing pile ----------
const TRAY_SHOW = 900;
const trayPts = [];
for (let i = 0; i < TRAY_SHOW; i++) {
  const x = rand(-FIELD_W + 0.4, FIELD_W - 0.4), z = rand(FRONT_Z + 0.4, FRONT_Z + 1.9);
  trayPts.push({ x, z, y: -2.03 + COIN_HH + Math.floor(i / 160) * 0.1 + rand(0, 0.06), q: new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(-0.4, 0.4), rand(0, 6), rand(-0.4, 0.4))) });
}
let trayPile = 0;
const fallers = [];
function trayDrop(x, z) {
  if (fallers.length > 260) { trayPile++; return; }
  fallers.push({ x, y: -0.7, z, vx: rand(-0.4, 0.4), vy: rand(-1, 0), vz: rand(0.8, 2.2), q: new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(0, 6), rand(0, 6), rand(0, 6))), w: rand(5, 12) });
}
const _fq = new THREE.Quaternion(), _fe = new THREE.Euler(), _nv = new THREE.Vector3();
function updateTray(dt, ci) {
  for (let i = fallers.length - 1; i >= 0; i--) {
    const f = fallers[i];
    f.vy -= 24 * dt; f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
    if (f.z > FRONT_Z + 1.9) { f.z = FRONT_Z + 1.9; f.vz *= -0.3; }
    _fq.setFromEuler(_fe.set(f.w * dt, f.w * dt * 0.7, 0)); f.q.multiply(_fq);
    const floor = -2.03 + COIN_HH + Math.min(1, trayPile / TRAY_SHOW) * 0.5;
    if (f.y < floor) { fallers.splice(i, 1); trayPile++; continue; }
    _nv.set(f.x, f.y, f.z); _m.compose(_nv, f.q, _one); coinMesh.setMatrixAt(ci++, _m);
  }
  trayPile = Math.max(0, trayPile - dt * (trayPile > 600 ? 30 : 6));
  const show = Math.min(TRAY_SHOW, Math.floor(trayPile));
  for (let k = 0; k < show; k++) { const p = trayPts[k]; _nv.set(p.x, p.y, p.z); _m.compose(_nv, p.q, _one); coinMesh.setMatrixAt(ci++, _m); }
  return ci;
}

// ---------- COIN FLOOD: collapsed towers gush a wave of coins across the field and over the edge ----------
// (cheap kinematic coins so thousands can flow without loading the physics engine)
const FLOOD_MAX = 1600;
const flood = [], floodSrc = [];
let floodPopAcc = 0, floodPopT = 0, floodClinkT = 0;
function surfY(z) {
  if (z < WALL_Z) return UPPER_Y;
  if (z < pusherZ + PUSH_HALF_D) return PUSH_H;
  return 0;
}
// src: { n, x, y, z, ax, ay, az (axis to spread along), vx, vz, rate }
function floodFrom(n, src) { if (n > 0) floodSrc.push({ n, rate: Math.min(1100, 160 + n * 1.1), acc: 0, ...src }); }
function floodEmit(x, y, z, vx, vy, vz) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(0, 6), rand(0, 6), rand(0, 6)));
  const flat = new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(-0.35, 0.35), rand(0, 6), rand(-0.35, 0.35)));
  flood.push({ x, y, z, vx, vy, vz, q, flat, h: 0.1 + Math.random() * Math.random() * 0.55, drift: rand(1.2, 2.6), w: rand(6, 14), g: false });
}
const _fq2 = new THREE.Quaternion(), _fe2 = new THREE.Euler(), _fv = new THREE.Vector3();
function updateFlood(dt, ci) {
  dt = Math.min(dt, 0.05);
  // emit from active sources
  for (let s = floodSrc.length - 1; s >= 0; s--) {
    const f = floodSrc[s];
    f.acc += f.rate * dt;
    while (f.acc >= 1 && f.n > 0 && flood.length < FLOOD_MAX) {
      f.acc -= 1; f.n--;
      const k = Math.random();
      const x = f.x + (f.ax || 0) * k + rand(-1.1, 1.1), z = f.z + (f.az || 0) * k + rand(-0.9, 0.9);
      const y = Math.max(f.y + (f.ay || 0) * k + rand(0, 0.6), surfY(z) + 0.15);
      floodEmit(x, y, z, (f.vx || 0) + rand(-3.2, 3.2), rand(0.5, 4.5), (f.vz || 0) + rand(0.6, 3.8));
    }
    if (f.acc > 2) f.acc = 2;
    if (f.n <= 0) floodSrc.splice(s, 1);
  }
  const mul = timers.x2 > 0 ? 2 : 1;
  for (let i = flood.length - 1; i >= 0; i--) {
    const p = flood[i];
    p.vy -= 24 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
    if (p.x > FIELD_W - 0.35) { p.x = FIELD_W - 0.35; p.vx = -Math.abs(p.vx) * 0.4; }
    if (p.x < -FIELD_W + 0.35) { p.x = -FIELD_W + 0.35; p.vx = Math.abs(p.vx) * 0.4; }
    if (p.z < UWALL_Z + 0.3) { p.z = UWALL_Z + 0.3; p.vz = Math.abs(p.vz); }
    if (p.z <= FRONT_Z) {
      const fy = surfY(p.z) + COIN_HH + p.h;
      if (p.y < fy) {
        if (p.y < fy - 0.6) { p.y = fy - 0.6; } // dropped off a ledge: settle quickly
        p.y = fy; p.vy = p.vy < -3 ? -p.vy * 0.22 : 0;
        p.vx *= Math.max(0, 1 - 2.2 * dt);
        p.vz += (p.drift - p.vz) * Math.min(1, 1.4 * dt);
        p.g = true;
      } else p.g = false;
    } else p.g = false;
    if (p.g) p.q.slerp(p.flat, Math.min(1, dt * 7));
    else { _fq2.setFromEuler(_fe2.set(p.w * dt, p.w * dt * 0.6, 0)); p.q.multiply(_fq2); }
    if (p.y < -0.7) {
      flood.splice(i, 1);
      const win = Math.abs(p.x) < WIN_HALF || timers.wall > 0;
      if (win) { credit(mul); mission('win', 1); floodPopAcc += mul; trayDrop(p.x, p.z); }
      continue;
    }
    if (ci < COIN_INST - 2) { _fv.set(p.x, p.y, p.z); _m.compose(_fv, p.q, _one); coinMesh.setMatrixAt(ci++, _m); }
  }
  floodPopT -= dt; floodClinkT -= dt;
  if (floodPopAcc > 0 && floodPopT <= 0) {
    _fv.set(rand(-3, 3), -0.3, FRONT_Z + 0.4);
    popAt(_fv, '+' + floodPopAcc, floodPopAcc >= 20 ? 'big' : '');
    burst(_fv.x, _fv.y, _fv.z, Math.min(30, 4 + floodPopAcc), '#ffcc33', 3, 3);
    floodPopAcc = 0; floodPopT = 0.18;
  }
  if (flood.length > 20 && floodClinkT <= 0) { sfx.clink(); floodClinkT = 0.05; }
  return ci;
}

// ---------- NEON JP TOWER: 3-stage ball roulette ----------
const TOWER_Z = UWALL_Z - 3.1;
const TOWER_BASE = 10.4, DISC_Y = 15.6, DISC_R = 2.8;
const tower = new THREE.Group(); tower.position.set(0, 0, TOWER_Z); scene.add(tower);
const UPP = { l: '▲UP', k: 'up', c: '#7a2bff' };
const STAGES = [
  { y: DISC_Y, r: 2.8, name: 'STAGE 1', col: '#18e0ff', dur: 5.2, pockets: [
    { ...UPP, w: 10 }, { l: 'MINI', k: 'mini', c: '#0fb6d6', w: 10 }, { l: '+300', k: 'coins', a: 300, c: '#3b2a6e', w: 6 },
    { l: 'MAJOR', k: 'major', c: '#e0158a', w: 7 }, { ...UPP, w: 10 }, { l: 'MINI', k: 'mini', c: '#0fb6d6', w: 10 },
    { l: 'TOWER', k: 'tower', c: '#1f6fff', w: 7 }, { l: '+500', k: 'coins', a: 500, c: '#3b2a6e', w: 5 }, { ...UPP, w: 10 },
    { l: 'MAJOR', k: 'major', c: '#e0158a', w: 7 }, { l: 'BALL×2', k: 'ball', n: 2, c: '#3fa82a', w: 6 }, { l: 'MINI', k: 'mini', c: '#0fb6d6', w: 10 },
  ] },
  { y: DISC_Y + 2.9, r: 2.25, name: 'STAGE 2', col: '#ff2fa8', dur: 5.8, pockets: [
    { ...UPP, w: 12 }, { l: 'MAJOR', k: 'major', c: '#e0158a', w: 10 }, { l: '+2000', k: 'coins', a: 2000, c: '#3b2a6e', w: 7 },
    { l: 'GRAND', k: 'grand', c: '#ffb800', w: 7 }, { ...UPP, w: 12 }, { l: 'MAJOR', k: 'major', c: '#e0158a', w: 10 },
    { l: 'MEGA×3', k: 'mega', n: 3, c: '#1f6fff', w: 7 }, { l: 'GRAND', k: 'grand', c: '#ffb800', w: 7 }, { ...UPP, w: 12 },
    { l: '+3000', k: 'coins', a: 3000, c: '#3b2a6e', w: 6 },
  ] },
  { y: DISC_Y + 5.6, r: 2.0, name: 'FINAL', col: '#ffcc33', dur: 7.2, pockets: [
    { l: 'SJP', k: 'sjp', c: '#ff5a1f', w: 13 }, { l: 'GRAND', k: 'grand', c: '#ffb800', w: 12 }, { l: 'ALL JP', k: 'alljp', c: '#c21bff', w: 8 },
    { l: 'SJP', k: 'sjp', c: '#ff5a1f', w: 13 }, { l: 'GRAND', k: 'grand', c: '#ffb800', w: 12 }, { l: 'SJP', k: 'sjp', c: '#ff5a1f', w: 13 },
    { l: 'GRAND', k: 'grand', c: '#ffb800', w: 12 }, { l: 'ALL JP', k: 'alljp', c: '#c21bff', w: 8 },
  ] },
];
const towerBulbs = [];
{
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 2.6, 1.4, 40), darkMetal); ped.position.y = TOWER_BASE; tower.add(ped);
  const pedRing = new THREE.Mesh(new THREE.TorusGeometry(2.62, 0.07, 8, 64), neonMat('#ff2fa8', 3)); pedRing.rotation.x = Math.PI / 2; pedRing.position.y = TOWER_BASE - 0.68; tower.add(pedRing);
  const pedRing2 = new THREE.Mesh(new THREE.TorusGeometry(1.72, 0.06, 8, 64), neonMat('#18e0ff', 3)); pedRing2.rotation.x = Math.PI / 2; pedRing2.position.y = TOWER_BASE + 0.7; tower.add(pedRing2);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    const pl = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, DISC_Y - TOWER_BASE - 0.4, 10), chrome);
    pl.position.set(Math.cos(a) * 1.55, (DISC_Y + TOWER_BASE) / 2 - 0.1, Math.sin(a) * 1.55); tower.add(pl);
  }
  class Helix extends THREE.Curve {
    constructor(ph, r, y0, y1, turns) { super(); Object.assign(this, { ph, r, y0, y1, turns }); }
    getPoint(t, v = new THREE.Vector3()) { const a = this.ph + t * Math.PI * 2 * this.turns; return v.set(Math.cos(a) * this.r, this.y0 + t * (this.y1 - this.y0), Math.sin(a) * this.r); }
  }
  tower.add(new THREE.Mesh(new THREE.TubeGeometry(new Helix(0, 1.5, TOWER_BASE + 0.8, DISC_Y - 0.6, 3.2), 320, 0.07, 8, false), neonMat('#18e0ff', 3)));
  tower.add(new THREE.Mesh(new THREE.TubeGeometry(new Helix(Math.PI, 1.5, TOWER_BASE + 0.8, DISC_Y - 0.6, 3.2), 320, 0.07, 8, false), neonMat('#ff2fa8', 3)));
  // central spindle joining the stages, wrapped in a neon spiral (the ball's lift between stages)
  const topY = STAGES[2].y;
  const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.34, topY - DISC_Y, 20), chrome); sp.position.y = (topY + DISC_Y) / 2; tower.add(sp);
  tower.add(new THREE.Mesh(new THREE.TubeGeometry(new Helix(0, 0.6, DISC_Y + 0.4, topY - 0.3, 4), 300, 0.05, 6, false), neonMat('#ffcc33', 3)));
  tower.add(new THREE.Mesh(new THREE.TubeGeometry(new Helix(Math.PI, 0.6, DISC_Y + 0.4, topY - 0.3, 4), 300, 0.05, 6, false), neonMat('#b46bff', 3)));
}
const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#8a2bff').multiplyScalar(1.4), transparent: true, opacity: 0.35, toneMapped: false, depthWrite: false });
const towerCore = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, DISC_Y - TOWER_BASE, 24, 1, true), coreMat);
towerCore.position.y = (DISC_Y + TOWER_BASE) / 2; tower.add(towerCore);
const trackMat = new THREE.MeshStandardMaterial({ color: 0x2a1650, metalness: 0.85, roughness: 0.22, side: THREE.DoubleSide });
function buildStage(st, idx) {
  const R = st.r, n = st.pockets.length, seg = (Math.PI * 2) / n, IN = 0.66;
  const g = new THREE.Group(); g.position.y = st.y; tower.add(g);
  Object.assign(st, { g, seg, mats: [], idx, trackR: R + 0.3, pocketR: R * 0.83 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.05, R - 0.3, 0.35, 64), chrome); base.position.y = -0.2; g.add(base);
  st.pockets.forEach((w, i) => {
    const c = new THREE.Color(w.c);
    const m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.6, metalness: 0.3, roughness: 0.35 });
    st.mats.push(m);
    const dim = new THREE.MeshStandardMaterial({ color: c.clone().multiplyScalar(0.45), emissive: c, emissiveIntensity: 0.12, metalness: 0.5, roughness: 0.4 });
    const inner = new THREE.Mesh(new THREE.CircleGeometry(R * IN, 8, i * seg, seg), dim); inner.rotation.x = -Math.PI / 2; inner.position.y = 0.002; g.add(inner);
    const band = new THREE.Mesh(new THREE.RingGeometry(R * IN, R, 8, 1, i * seg, seg), m); band.rotation.x = -Math.PI / 2; g.add(band);
    // pocket label, written along the pocket like a real roulette
    const th = (i + 0.5) * seg;
    const lw = Math.min(1.3, ((Math.PI * 2 * st.pocketR) / n) * 0.92), lh = lw * 0.26;
    const lt = canvasTex(256, 64, (cx, W, H) => { cx.font = `900 ${w.l.length > 5 ? 38 : 46}px Orbitron, sans-serif`; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillStyle = '#fff'; cx.shadowColor = '#000'; cx.shadowBlur = 8; cx.fillText(w.l, W / 2, H / 2); });
    const lbl = new THREE.Mesh(new THREE.PlaneGeometry(lw, lh), new THREE.MeshBasicMaterial({ map: lt, transparent: true, toneMapped: false, depthWrite: false }));
    lbl.position.set(Math.cos(th) * st.pocketR, 0.015, -Math.sin(th) * st.pocketR); lbl.rotation.set(-Math.PI / 2, 0, th - Math.PI / 2); g.add(lbl);
    // divider (fret) between pockets
    const pa = i * seg;
    const fret = new THREE.Mesh(new THREE.BoxGeometry(R * (1 - IN), 0.17, 0.06), chrome);
    fret.position.set(Math.cos(pa) * R * (1 + IN) / 2, 0.085, -Math.sin(pa) * R * (1 + IN) / 2); fret.rotation.y = pa; g.add(fret);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), neonMat(st.col, 2.5)); cap.position.set(Math.cos(pa) * (R - 0.04), 0.19, -Math.sin(pa) * (R - 0.04)); g.add(cap);
  });
  const wallI = new THREE.Mesh(new THREE.CylinderGeometry(R * IN, R * IN, 0.16, 64, 1, true), chrome); wallI.position.y = 0.08; g.add(wallI);
  const wallO = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.2, 64, 1, true), chrome); wallO.position.y = 0.1; g.add(wallO);
  const ringI = new THREE.Mesh(new THREE.TorusGeometry(R * IN, 0.035, 6, 64), neonMat(st.col, 3)); ringI.rotation.x = Math.PI / 2; ringI.position.y = 0.17; g.add(ringI);
  const hub = new THREE.Mesh(new THREE.ConeGeometry(R * 0.3, 0.55, 32), chrome); hub.position.y = 0.27; g.add(hub);
  // static bowl track the ball races around before it drops into a pocket
  const track = new THREE.Mesh(new THREE.LatheGeometry([new THREE.Vector2(R + 0.02, 0.2), new THREE.Vector2(R + 0.3, 0.26), new THREE.Vector2(R + 0.6, 0.5), new THREE.Vector2(R + 0.66, 0.62)], 96), trackMat);
  track.position.y = st.y; tower.add(track);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.66, 0.08, 10, 96), neonMat(st.col, 2.6)); rim.rotation.x = Math.PI / 2; rim.position.y = st.y + 0.62; tower.add(rim);
  const nb = Math.round(14 + R * 4);
  for (let k = 0; k < nb; k++) {
    const a = (k / nb) * Math.PI * 2;
    const bb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), neonMat('#ffcc33', 2.5));
    bb.position.set(Math.cos(a) * (R + 0.8), st.y + 0.5, Math.sin(a) * (R + 0.8)); tower.add(bb); towerBulbs.push(bb);
  }
}
STAGES.forEach(buildStage);
const DISC = STAGES[0];
// crown + spinning SJP gem on top
const topGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), new THREE.MeshStandardMaterial({ color: '#ffcc33', emissive: '#ff8a00', emissiveIntensity: 1.4, metalness: 0.9, roughness: 0.15 }));
topGem.position.y = STAGES[2].y + 2.0; tower.add(topGem);
{
  const crown = canvasTex(1024, 160, (g, W, H) => { g.font = '900 110px Orbitron, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.shadowColor = '#ffcc33'; g.shadowBlur = 30; g.fillStyle = '#fff4c2'; g.fillText('JP TOWER', W / 2, H / 2); });
  const cr = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 0.8), new THREE.MeshBasicMaterial({ map: crown, transparent: true, toneMapped: false, depthWrite: false, color: new THREE.Color(1.5, 1.5, 1.5) }));
  cr.position.set(0, STAGES[2].y + 3.0, -1.2); tower.add(cr);
}
// sweeping laser beams (lit during the JP sequence and fever)
const lasers = new THREE.Group(); lasers.position.y = STAGES[2].y + 1.25; tower.add(lasers);
const laserMats = [];
for (let k = 0; k < 12; k++) {
  const piv = new THREE.Object3D(); piv.rotation.y = (k / 12) * Math.PI * 2; lasers.add(piv);
  const geo = new THREE.CylinderGeometry(0.7, 0.03, 45, 10, 1, true); geo.translate(0, 22.5, 0);
  const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(`hsl(${k * 30},100%,60%)`), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide });
  laserMats.push(m);
  const beam = new THREE.Mesh(geo, m); beam.rotation.x = Math.PI / 2 + 0.35; piv.add(beam); piv.userData.beam = beam;
}

// Background ambience
{
  const bgTex = canvasTex(1024, 512, (g, w, h) => {
    const gr = g.createRadialGradient(w / 2, h * 0.55, 20, w / 2, h * 0.55, w * 0.6);
    gr.addColorStop(0, '#3a0d63'); gr.addColorStop(0.5, '#14052b'); gr.addColorStop(1, '#05010d');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 60; i++) {
      g.fillStyle = `hsla(${randi(280, 340)},100%,70%,${rand(0.05, 0.25)})`;
      g.beginPath(); g.arc(rand(0, w), rand(0, h), rand(8, 40), 0, Math.PI * 2); g.fill();
    }
  });
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(90, 45), new THREE.MeshBasicMaterial({ map: bgTex, fog: false }));
  bg.position.set(0, 6, -30); scene.add(bg);
  const n = 300, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pos[i * 3] = rand(-40, 40); pos[i * 3 + 1] = rand(-10, 30); pos[i * 3 + 2] = rand(-28, -12); }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffb3ee, size: 0.18, transparent: true, opacity: 0.8, fog: false }));
  scene.add(stars);
}

// ---------- Particles ----------
const PCOUNT = 700;
const pPos = new Float32Array(PCOUNT * 3), pCol = new Float32Array(PCOUNT * 3);
const pVel = new Float32Array(PCOUNT * 3), pLife = new Float32Array(PCOUNT);
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const sparkTex = canvasTex(64, 64, (g, w, h) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(255,255,255,.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
});
const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({ size: 0.32, map: sparkTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
particles.frustumCulled = false; scene.add(particles);
for (let i = 0; i < PCOUNT; i++) pPos[i * 3 + 1] = -999;
let pNext = 0;
const _c = new THREE.Color();
function burst(x, y, z, n, color, speed = 4, up = 4) {
  _c.set(color).multiplyScalar(2.5);
  for (let k = 0; k < n; k++) {
    const i = pNext; pNext = (pNext + 1) % PCOUNT;
    pPos[i * 3] = x; pPos[i * 3 + 1] = y; pPos[i * 3 + 2] = z;
    const a = Math.random() * Math.PI * 2, s = Math.random() * speed;
    pVel[i * 3] = Math.cos(a) * s; pVel[i * 3 + 1] = rand(0.3, 1) * up; pVel[i * 3 + 2] = Math.sin(a) * s;
    pLife[i] = rand(0.5, 1.2);
    pCol[i * 3] = _c.r; pCol[i * 3 + 1] = _c.g; pCol[i * 3 + 2] = _c.b;
  }
}
function updateParticles(dt) {
  for (let i = 0; i < PCOUNT; i++) {
    if (pLife[i] <= 0) continue;
    pLife[i] -= dt;
    if (pLife[i] <= 0) { pPos[i * 3 + 1] = -999; continue; }
    pVel[i * 3 + 1] -= 9 * dt;
    pPos[i * 3] += pVel[i * 3] * dt; pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt; pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
    const f = Math.min(1, pLife[i] * 2);
    pCol[i * 3] *= 0.985 + 0.015 * f; pCol[i * 3 + 1] *= 0.985 + 0.015 * f; pCol[i * 3 + 2] *= 0.985 + 0.015 * f;
  }
  pGeo.attributes.position.needsUpdate = true; pGeo.attributes.color.needsUpdate = true;
}

// ---------- Instanced coin meshes ----------
const coinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_HH * 2, 32);
const bigGeo = new THREE.CylinderGeometry(BIG_R, BIG_R, BIG_HH * 2, 36);
const COIN_INST = 9000;
const coinMesh = new THREE.InstancedMesh(coinGeo, [goldSideMat, goldFaceMat, goldFaceMat], COIN_INST);
const bigMesh = new THREE.InstancedMesh(bigGeo, [bigSideMat, bigFaceMat, bigFaceMat], 80);
for (const m of [coinMesh, bigMesh]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.count = 0; scene.add(m); }

const gemGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.3, 6);
const gemMats = GEM_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.9, metalness: 0.3, roughness: 0.08 }));
const ballTex = canvasTex(512, 256, (g, w, h) => {
  const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#fff7c2'); gr.addColorStop(0.5, '#ffcc33'); gr.addColorStop(1, '#b06d00');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.fillStyle = '#ff2fa8'; g.fillRect(0, h * 0.42, w, h * 0.16);
  g.font = '900 72px Orbitron, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const x of [w * 0.25, w * 0.75]) { g.fillStyle = '#5a0030'; g.fillText('JP', x + 3, h * 0.27 + 3); g.fillStyle = '#fff'; g.fillText('JP', x, h * 0.27); }
});
const ballMat = new THREE.MeshStandardMaterial({ map: ballTex, metalness: 0.6, roughness: 0.18, emissive: 0x442200, emissiveIntensity: 0.6 });
const ballGeo = new THREE.SphereGeometry(BALL_R, 32, 20);

// ---------- Physics ----------
let world, pusherBody, upperBody;
const objs = [];
let pusherPhase = 0, pusherZ = (PZ_MIN + PZ_MAX) / 2, upperZ = (UPZ_MIN + UPZ_MAX) / 2;
let silent = false;
const KINDS = ['coin', 'big', 'gem', 'ball', 'tower'];

function initPhysics() {
  world = new RAPIER.World({ x: 0, y: -24, z: 0 });
  world.timestep = 1 / 50;
  const fixed = (hx, hy, hz, x, y, z, fr = 0.3) =>
    world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(fr).setRestitution(0.05));
  const midZ = (FRONT_Z + BACK_Z) / 2, halfL = (FRONT_Z - BACK_Z) / 2;
  fixed(FIELD_W, 0.5, halfL, 0, -0.5, midZ, 0.28);                       // floor
  fixed(0.25, 8, halfL, -(FIELD_W + 0.25), 7.5, midZ);                    // left wall
  fixed(0.25, 8, halfL, FIELD_W + 0.25, 7.5, midZ);                       // right wall
  fixed(FIELD_W, (UPPER_Y - 1.06) / 2, (WALL_Z - BACK_Z) / 2, 0, (UPPER_Y + 1.06) / 2, (WALL_Z + BACK_Z) / 2, 0.28); // upper stage
  fixed(FIELD_W, 5, 0.15, 0, UPPER_Y + UPUSH_H + 0.05 + 5, UWALL_Z - 0.15, 0.1);  // upper back wall
  upperBody = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, UPPER_Y + UPUSH_H / 2, upperZ));
  world.createCollider(RAPIER.ColliderDesc.cuboid(FIELD_W - 0.02, UPUSH_H / 2, UPUSH_HALF_D).setFriction(0.55).setRestitution(0.02), upperBody);
  pusherBody = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, PUSH_H / 2, pusherZ));
  world.createCollider(RAPIER.ColliderDesc.cuboid(FIELD_W - 0.02, PUSH_H / 2, PUSH_HALF_D).setFriction(0.55).setRestitution(0.02), pusherBody);
}

const _q = new THREE.Quaternion(), _e = new THREE.Euler();
function spawn(kind, x, y, z, o = {}) {
  let q = o.q;
  if (!q) { _e.set(rand(-0.25, 0.25), rand(0, 6.28), rand(-0.25, 0.25)); _q.setFromEuler(_e); q = { x: _q.x, y: _q.y, z: _q.z, w: _q.w }; }
  const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation(q)
    .setLinearDamping(0.15).setAngularDamping(0.4).setCcdEnabled(!!(o.fresh || o.v));
  if (o.v) bd.setLinvel(o.v.x, o.v.y, o.v.z);
  const body = world.createRigidBody(bd);
  let cd;
  if (kind === 'coin') cd = RAPIER.ColliderDesc.cylinder(COIN_HH, COIN_R).setDensity(3).setFriction(0.35);
  else if (kind === 'big') cd = RAPIER.ColliderDesc.cylinder(BIG_HH, BIG_R).setDensity(3).setFriction(0.35);
  else if (kind === 'gem') cd = RAPIER.ColliderDesc.cylinder(0.15, 0.32).setDensity(2).setFriction(0.4);
  else cd = RAPIER.ColliderDesc.ball(BALL_R).setDensity(0.55).setFriction(0.5);
  cd.setRestitution(0.06);
  world.createCollider(cd, body);
  const ob = { kind, body, fresh: !!o.fresh, prevY: y, landed: !o.fresh, ccd: !!(o.fresh || o.v), gem: o.gem || 0, mesh: null };
  if (kind === 'gem') { ob.mesh = new THREE.Mesh(gemGeo, gemMats[ob.gem]); ob.mesh.castShadow = true; scene.add(ob.mesh); }
  if (kind === 'ball') { ob.mesh = new THREE.Mesh(ballGeo, ballMat); ob.mesh.castShadow = true; scene.add(ob.mesh); }
  objs.push(ob);
  return ob;
}
// ---------- Coin towers ----------
const HD = COIN_R * 1.98;
const HEX7 = [[0, 0]].concat([0, 1, 2, 3, 4, 5].map((k) => [Math.cos(k * Math.PI / 3) * HD, Math.sin(k * Math.PI / 3) * HD]));
const HEX19 = HEX7.concat([0, 1, 2, 3, 4, 5].map((k) => [Math.cos(k * Math.PI / 3) * HD * 2, Math.sin(k * Math.PI / 3) * HD * 2]))
  .concat([0, 1, 2, 3, 4, 5].map((k) => [Math.cos(k * Math.PI / 3 + Math.PI / 6) * HD * 1.732, Math.sin(k * Math.PI / 3 + Math.PI / 6) * HD * 1.732]));
const towerR = (cols) => (cols === 1 ? COIN_R : cols === 7 ? COIN_R * 2.85 : HD * 2 + COIN_R * 0.9);
const LAYER_H = COIN_HH * 2 + 0.004;
function towerCollider(o) {
  const h = o.layers * LAYER_H;
  const r = towerR(o.cols);
  const cd = RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(0, h / 2, 0).setDensity(o.cols === 1 ? 1.2 : o.cols === 7 ? 0.7 : 0.9).setFriction(0.4).setRestitution(0.02);
  if (o.col) world.removeCollider(o.col, true);
  o.col = world.createCollider(cd, o.body);
}
function spawnTower(x, z, baseY, layers, cols = 7, q = null, exact = false) {
  if (!exact) {
    // clear coins under the footprint so the tower stands flat (they go back into the payout queue)
    const rr = towerR(cols) + 0.35; let cleared = 0;
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i]; if (o.kind !== 'coin' && o.kind !== 'big') continue;
      const t = o.body.translation();
      if (Math.hypot(t.x - x, t.z - z) < rr && t.y < baseY + 2.5 && t.y > baseY - 0.5) { cleared += o.kind === 'big' ? 10 : 1; removeObj(i); }
    }
    if (cleared) queuePay(cleared, chuteSrc(x < 0 ? -1 : 1));
  }
  const y0 = exact ? baseY : baseY + 0.01;
  const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y0, z).setRotation(q || { x: 0, y: 0, z: 0, w: 1 })
    .setLinearDamping(0.2).setAngularDamping(0.5);
  const body = world.createRigidBody(bd);
  const o = { kind: 'tower', body, layers, cols, col: null, born: gameT, twist: Math.random() * 10, gem: 0, mesh: null, fresh: false, landed: true };
  towerCollider(o);
  objs.push(o);
  if (!silent) { burst(x, y0 + layers * LAYER_H * 0.5, z, 30, '#ffcc33', 2, 4); sfx.clink(); }
  return o;
}
function growTower(o, n) { o.layers = Math.min(110, o.layers + n); towerCollider(o); }
const hexOf = (cols) => (cols === 19 ? HEX19 : HEX7);
const _tq = new THREE.Quaternion(), _tv = new THREE.Vector3(), _tw = new THREE.Vector3(), _tl = new THREE.Vector3();
function collapseTower(i) {
  const o = objs[i];
  const t = o.body.translation(), r = o.body.rotation(), lv = o.body.linvel(), av = o.body.angvel();
  _tq.set(r.x, r.y, r.z, r.w);
  const total = o.layers * o.cols;
  const room = Math.max(0, COIN_CAP + 80 - countCoins());
  const phys = Math.min(total, room + 60, 240);
  const leftover = total - phys;
  world.removeRigidBody(o.body); objs.splice(i, 1);
  const HX = hexOf(o.cols);
  const step = total / Math.max(1, phys);
  let acc = 0, made = 0;
  for (let l = 0; l < o.layers; l++) {
    for (let c = 0; c < o.cols; c++) {
      acc += 1; if (acc < step) continue; acc -= step; if (made >= phys) break;
      const off = HX[c];
      _tl.set(off[0], COIN_HH + l * LAYER_H, off[1]).applyQuaternion(_tq);
      const px = t.x + _tl.x, py = t.y + _tl.y, pz = t.z + _tl.z;
      // velocity = linear + angular x r, plus a little scatter
      const vx = lv.x + (av.y * _tl.z - av.z * _tl.y) + rand(-0.6, 0.6);
      const vy = lv.y + (av.z * _tl.x - av.x * _tl.z) + rand(-0.2, 0.4);
      const vz = lv.z + (av.x * _tl.y - av.y * _tl.x) + rand(-0.6, 0.6);
      spawn('coin', px, py, pz, { q: { x: r.x, y: r.y, z: r.z, w: r.w }, v: { x: vx, y: vy, z: vz } });
      made++;
    }
  }
  // the rest keeps pouring out of the wreck over the next seconds
  if (leftover > 0) {
    _tl.set(0, o.layers * LAYER_H, 0).applyQuaternion(_tq);
    floodFrom(leftover, { x: t.x, y: t.y, z: t.z, ax: _tl.x, ay: _tl.y, az: _tl.z, vx: lv.x * 0.6, vz: Math.max(0, lv.z) });
    if (!silent && total >= 250) showBanner('COIN FLOOD!!', 'タワー崩壊！コインが溢れ出す！', '#ffcc33', 1.8);
  }
  sfx.crash(total);
  shake(Math.min(1.2, 0.3 + total / 300), Math.min(0.4, 0.08 + total / 1200));
  burst(t.x, t.y + 1, t.z, Math.min(160, 30 + total / 3), '#ffcc33', 6, 6);
  if (!silent && total >= 25) popCenter(`TOWER CRASH!!  ${total}枚`, 'combo');
}

function removeObj(i) {
  const ob = objs[i];
  world.removeRigidBody(ob.body);
  if (ob.mesh) scene.remove(ob.mesh);
  objs.splice(i, 1);
}
function countCoins() { let n = 0; for (const o of objs) if (o.kind === 'coin' || o.kind === 'big') n++; return n; }

function serializeField() {
  return objs.map((o) => {
    const t = o.body.translation(), r = o.body.rotation();
    return [KINDS.indexOf(o.kind), +t.x.toFixed(3), +t.y.toFixed(3), +t.z.toFixed(3), +r.x.toFixed(4), +r.y.toFixed(4), +r.z.toFixed(4), +r.w.toFixed(4), o.gem, o.layers || 0, o.cols || 0];
  });
}
function restoreField(arr) {
  for (const a of arr) {
    const kind = KINDS[a[0]]; if (!kind) continue;
    if (a[2] < -0.5) continue;
    if (kind === 'tower') { spawnTower(a[1], a[3], a[2], a[9], a[10], { x: a[4], y: a[5], z: a[6], w: a[7] }, true); continue; }
    spawn(kind, a[1], a[2], a[3], { q: { x: a[4], y: a[5], z: a[6], w: a[7] }, gem: a[8] || 0 });
  }
}
function buildFreshField() {
  for (let x = -XR; x <= XR + 0.01; x += 0.86)
    for (let z = -0.2; z <= 3.3; z += 0.86)
      spawn('coin', x + rand(-0.1, 0.1), 0.1, z + rand(-0.1, 0.1));
  for (let k = 0; k < 40; k++) spawn('coin', rand(-XR, XR), 0.35, rand(0, 3.2));
  for (let x = -XR; x <= XR + 0.01; x += 0.9) for (let z = -4.0; z <= -2.6; z += 0.9) spawn('coin', x + rand(-0.1, 0.1), 1.2, z);
  for (let x = -XR; x <= XR + 0.01; x += 0.87) for (let z = -5.8; z <= -4.6; z += 0.87) spawn('coin', x + rand(-0.1, 0.1), UPPER_Y + 0.12, z);
  for (let x = -XR; x <= XR + 0.01; x += 0.9) for (let z = -8.7; z <= -7.4; z += 0.9) spawn('coin', x + rand(-0.1, 0.1), UPPER_Y + UPUSH_H + 0.2, z);
  spawn('big', -3.6, 0.6, 1.4); spawn('big', 3.8, 0.6, 2.0);
  spawn('gem', 0.4, 0.6, 2.6, { gem: 0 });
  pendingTowers.push([0, 1.7, 0, 40, 19], [-4.6, 1.2, 0, 30, 7], [4.8, 0.9, 0, 40, 1], [2.6, -5.2, UPPER_Y, 26, 7]);
}
const pendingTowers = [];

// ---------- Game runtime state ----------
let ready = false, started = false;
let aimX = 0, holding = false, autoOn = false, lastDropT = 0;
let gameT = 0;
const timers = { wall: 0, rush: 0, fever: 0, x2: 0, build: 0 };
let towerClock = 0, towerNext = rand(100, 170);
let feverAcc = 0;
const later = [];
function after(sec, fn) { later.push({ t: gameT + sec, fn }); }
let rouletteQueue = 0, rouletteOpen = false;
let walletShown = 0;

const pusherSpeed = () => (timers.rush > 0 ? 2.6 : 1.35);
const gateHalf = () => (timers.fever > 0 || timers.rush > 0 ? 0.85 : 0.58);

function stepPhysics() {
  pusherPhase += world.timestep * pusherSpeed();
  pusherZ = (PZ_MIN + PZ_MAX) / 2 + ((PZ_MAX - PZ_MIN) / 2) * Math.sin(pusherPhase);
  pusherBody.setNextKinematicTranslation({ x: 0, y: PUSH_H / 2, z: pusherZ });
  upperZ = (UPZ_MIN + UPZ_MAX) / 2 + ((UPZ_MAX - UPZ_MIN) / 2) * Math.sin(pusherPhase * 0.83 + 1.7);
  upperBody.setNextKinematicTranslation({ x: 0, y: UPPER_Y + UPUSH_H / 2, z: upperZ });
  world.step();

  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    const t = o.body.translation();
    if (o.kind === 'tower') {
      const r = o.body.rotation();
      const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
      const age = gameT - o.born;
      const tall = o.cols === 1 ? 0.97 : o.cols === 7 ? 0.95 : 0.93;
      const R_ = towerR(o.cols);
      let ballHit = false;
      for (const b of objs) if (b.kind === 'ball') { const bt = b.body.translation(); if (Math.hypot(bt.x - t.x, bt.z - t.z) < R_ + BALL_R + 0.05 && bt.y < t.y + o.layers * LAYER_H) ballHit = true; }
      if ((age > 1.5 && upY < tall) || t.z > FRONT_Z - R_ * 0.6 || t.y < -0.3 || ballHit || (age > 1.2 && o.cols === 1 && upY < 0.985 && o.layers > 20)) {
        if (ballHit && !silent) showBanner('BALL CRUSH!!', 'JPボールがタワーを粉砕！', '#ffcc33', 1.8);
        if (silent && t.z > FRONT_Z - 0.5) { removeObj(i); continue; }
        collapseTower(i); continue;
      }
      continue;
    }
    if (o.fresh) {
      if (o.prevY > GATE_Y && t.y <= GATE_Y) {
        if (Math.abs(t.x - gate.position.x) < gateHalf() && Math.abs(t.z - DROP_Z) < 0.9) { o.fresh = false; gateHit(t.x); }
      }
      if (t.y < GATE_Y - 0.4) o.fresh = false;
      o.prevY = t.y;
    }
    if (!o.landed && t.y < UPPER_Y + UPUSH_H + 0.35) { o.landed = true; if (!silent) sfx.clink(); }
    if (o.ccd && !o.fresh && t.y < UPPER_Y + 1.2) { o.ccd = false; o.body.enableCcd(false); }
    if (t.y < -0.7) {
      if (!silent) resolveFall(o, t);
      removeObj(i);
    } else if (t.y > 40 || Math.abs(t.x) > 9 || t.z < BACK_Z - 2) {
      removeObj(i);
    }
  }
}

function resolveFall(o, t) {
  if (t.z < FRONT_Z - 0.6) return;
  if (o.kind === 'tower') return;
  const win = Math.abs(t.x) < WIN_HALF || timers.wall > 0;
  const p = new THREE.Vector3(t.x, -0.3, FRONT_Z + 0.4);
  if (!win) {
    if (o.kind === 'ball') { showBanner('BALL OUT…', 'JPボールが外に落ちた', '#ff3b5c', 1.6); }
    popAt(p, o.kind === 'gem' ? 'GEM OUT' : 'OUT', 'out');
    sfx.out();
    return;
  }
  if (o.kind === 'coin' || o.kind === 'big') { mission('win', o.kind === 'big' ? 10 : 1); comboTick(); }
  const mul = timers.x2 > 0 ? 2 : 1;
  if (o.kind === 'coin' || o.kind === 'big') { trayDrop(t.x, t.z); if (o.kind === 'big') for (let k = 0; k < 4; k++) trayDrop(t.x + rand(-0.3, 0.3), t.z); }
  if (o.kind === 'coin') { credit(mul); popAt(p, '+' + mul); burst(p.x, p.y, p.z, 6, '#ffcc33', 2, 3); sfx.win(false); }
  else if (o.kind === 'big') { credit(10 * mul); popAt(p, '+' + 10 * mul, 'big'); burst(p.x, p.y, p.z, 26, '#ff2fa8', 4, 5); sfx.win(true); }
  else if (o.kind === 'gem') {
    S.gems[o.gem]++; credit(5); mission('gem', 1);
    popAt(p, 'GEM +5', 'gem'); burst(p.x, p.y, p.z, 30, GEM_COLORS[o.gem], 4, 5); sfx.bonus();
    checkGems();
  } else if (o.kind === 'ball') {
    burst(p.x, p.y, p.z, 80, '#ffcc33', 6, 7);
    rouletteQueue++; mission('jp', 1); showBanner('JACKPOT CHANCE!', 'ルーレットで運命が決まる', '#ffcc33', 1.8);
    sfx.jp(); shake(0.4, 0.25);
    after(1.6, openRouletteIfQueued);
  }
  updateHud();
}

const meter = { amt: 0, t: -9 };
function credit(v) {
  S.wallet += v; S.totalWon += v;
  if (started) { if (gameT - meter.t > 3) meter.amt = 0; meter.amt += v; meter.t = gameT; }
  if (v > S.bestWin) S.bestWin = v;
}

function checkGems() {
  if (S.gems.every((g) => g > 0)) {
    S.gems = S.gems.map((g) => g - 1); S.gemSets++;
    after(0.8, () => {
      showBanner('GEM COMPLETE!', '+300 COIN & JPボール', '#7cff4f', 2.4);
      sfx.jp(); payCoins(300); dropBall();
    });
  }
}

// ---------- Combo ----------
const winTimes = []; let lastCombo = -10;
function comboTick() {
  winTimes.push(gameT);
  while (winTimes.length && winTimes[0] < gameT - 1.4) winTimes.shift();
  const n = winTimes.length;
  if (n >= 12 && gameT - lastCombo > 4) {
    lastCombo = gameT;
    const bonus = n >= 25 ? 50 : n >= 18 ? 25 : 10;
    credit(bonus);
    popCenter(`JARA JARA COMBO ×${n}  +${bonus}`, 'combo');
    sfx.bonus(); shake(0.2, 0.08);
  }
}

// ---------- Daily missions ----------
const MISSION_POOL = [
  { id: 'bet', txt: (n) => `コインを${n}枚投入する`, n: [150, 300, 500], r: [80, 150, 250] },
  { id: 'chance', txt: (n) => `CHANCEリングを${n}回通す`, n: [8, 15, 25], r: [100, 180, 300] },
  { id: 'win', txt: (n) => `落としてコインを${n}枚獲得`, n: [100, 250, 500], r: [80, 150, 250] },
  { id: 'bonus', txt: (n) => `スロットのボーナスを${n}回当てる`, n: [3, 6, 10], r: [100, 200, 320] },
  { id: 'gem', txt: (n) => `GEMを${n}個集める`, n: [2, 4, 6], r: [120, 220, 350] },
  { id: 'jp', txt: (n) => `JACKPOT CHANCEに${n}回挑戦`, n: [1, 2, 3], r: [200, 400, 600] },
];
function ensureMissions() {
  const today = todayStr();
  if (S.missions && S.missions.date === today) return;
  const pool = [...MISSION_POOL].sort(() => Math.random() - 0.5).slice(0, 3);
  S.missions = { date: today, allDone: false, list: pool.map((m) => { const k = randi(0, 2); return { id: m.id, n: m.n[k], r: m.r[k], p: 0, done: false }; }) };
}
function mission(id, amt) {
  if (!S.missions || !started) return;
  for (const m of S.missions.list) {
    if (m.id !== id || m.done) continue;
    m.p = Math.min(m.n, m.p + amt);
    if (m.p >= m.n) {
      m.done = true;
      const def = MISSION_POOL.find((d) => d.id === m.id);
      after(0.6, () => {
        credit(m.r); S.stock = Math.min(5, S.stock + 1);
        showBanner('MISSION CLEAR', `${def.txt(m.n)}　+${m.r} COIN ＆ スロット+1`, '#7cff4f', 2.4); sfx.level();
        if (!S.missions.allDone && S.missions.list.every((x) => x.done)) {
          S.missions.allDone = true;
          after(2.6, () => { showBanner('ALL CLEAR!!', '本日のミッション全達成 → JPボール投入', '#ffcc33', 2.6); sfx.jp(); dropBall(); });
        }
        updateHud();
      });
    }
  }
}
function openMissions() {
  holding = false; ensureMissions();
  const rows = S.missions.list.map((m) => {
    const def = MISSION_POOL.find((d) => d.id === m.id);
    return `<div class="mis ${m.done ? 'done' : ''}"><div class="mt"><span>${def.txt(m.n)}</span><b>+${m.r}</b></div>
      <div class="bar"><i style="width:${(m.p / m.n) * 100}%"></i></div><div class="mp">${m.done ? 'CLEAR' : `${m.p} / ${m.n}`}</div></div>`;
  }).join('');
  openModal(`<h2>MISSION</h2><div class="sub">毎日3つのミッション。全部クリアでJPボール！</div>${rows}<button class="cta" id="misClose">CLOSE</button>`);
  $('#misClose').onclick = closeModal;
}

// ---------- Player actions ----------
function canPlay() { return ready && started && !rouletteOpen && $('#modal').classList.contains('hidden'); }
function dropCoin() {
  if (S.wallet < 1) { noCoins(); return false; }
  S.wallet -= 1; S.totalBet++;
  S.jp.mini += 0.2; S.jp.major += 0.12; S.jp.grand += 0.08; S.jp.sjp += 0.05;
  mission('bet', 1);
  addExp(1);
  spawn('coin', aimX + rand(-0.04, 0.04), DROP_Y, DROP_Z, { fresh: true, v: { x: 0, y: -2, z: 0 } });
  sfx.drop();
  lRing.scale.setScalar(1.4);
  if (!S.played) { S.played = true; setTimeout(() => $('#hint').classList.add('hide'), 3000); }
  return true;
}
let noCoinT = 0;
function noCoins() {
  if (gameT - noCoinT < 3) return;
  noCoinT = gameT;
  if (autoOn) toggleAuto(false);
  showBanner('NO COIN', S.bank >= 1 ? 'BANKから引き出せます' : '20秒ごとに無料コインが補充されます', '#18e0ff', 2);
}
function addExp(n) {
  S.exp += n;
  let need = 40 + S.level * 20;
  while (S.exp >= need) {
    S.exp -= need; S.level++;
    const reward = 20 * S.level;
    credit(reward);
    S.stock = Math.min(5, S.stock + 1);
    showBanner(`LEVEL ${S.level}`, `レベルアップ！ +${reward} COIN ＆ スロット+1`, '#18e0ff', 2.2);
    sfx.level();
    need = 40 + S.level * 20;
  }
}

// ---------- Payout queue: coins pour out over time, never exceeding the physics cap ----------
const payQ = [];
let payAcc = 0, payIdx = 0, overAcc = 0;
function queuePay(n, src) { if (n > 0) payQ.push({ n, ...src, made: 0 }); }
function chuteSrc(side) {
  return { x: [side * (FIELD_W - 0.95), side * (FIELD_W - 0.95)], y: [3.6, 3.6], z: [-1.6, -1.6], v: { x: -side * 4.5, z: 1.8 }, chute: side };
}
function processPayQ(dt) {
  if (!payQ.length) return;
  payAcc += dt * 60;
  let room = COIN_CAP + 60 - countCoins();
  while (payAcc >= 1 && payQ.length && room > 0) {
    payAcc -= 1; room--;
    payIdx = payIdx % payQ.length;
    const q = payQ[payIdx];
    const bigOne = q.big && q.n >= 10 && q.made % q.big === q.big - 1;
    const x = rand(q.x[0], q.x[1]), y = rand(q.y[0], q.y[1]), z = rand(q.z[0], q.z[1]);
    const v = q.v ? { x: q.v.x * rand(0.6, 1.3) + rand(-0.8, 0.8), y: rand(-1, 0.5), z: (q.v.z || 0) * rand(0.6, 1.3) + rand(-0.5, 0.5) } : { x: rand(-0.5, 0.5), y: -1, z: rand(-0.3, 0.6) };
    spawn(bigOne ? 'big' : 'coin', x, y, z, { v });
    q.n -= bigOne ? 10 : 1; q.made++;
    if (q.chute) { chuteGlow = 0.4; if (q.made % 4 === 0) burst(x, y, z, 3, '#ffcc33', 2, 1); }
    if (q.made % 7 === 0) sfx.clink();
    if (q.n <= 0) payQ.splice(payIdx, 1); else payIdx++;
  }
  if (room <= 0) {
    payAcc = Math.min(payAcc, 1);
    // field is full: overflow pours straight into the tray (direct credit) so big wins never stall
    const total = payQ.reduce((a, q) => a + q.n, 0);
    overAcc += dt * Math.min(650, 30 + total * 0.12);
    let k = 0;
    while (overAcc >= 1 && payQ.length) {
      overAcc -= 1; k++;
      if (flood.length >= FLOOD_MAX) { overAcc = 0; break; }
      const q = payQ[payQ.length - 1]; q.n--; if (q.n <= 0) payQ.pop();
      const v = q.v || { x: 0, z: 1 };
      floodEmit(rand(q.x[0], q.x[1]), rand(q.y[0], q.y[1]), rand(q.z[0], q.z[1]), v.x * rand(0.5, 1.2) + rand(-1, 1), rand(0, 1.5), (v.z || 1) * rand(0.6, 1.4) + rand(0, 1));
    }
    if (k) { if (Math.random() < 0.5) sfx.clink(); chuteGlow = 0.4; }
  } else overAcc = 0;
}
function payCoins(amount, asTowers = amount >= 400) {
  if (asTowers) {
    const n = Math.min(3, 1 + Math.floor(amount / 1500));
    for (let k = 0; k < n; k++) {
      const cols = amount >= 1500 && k === 0 ? 19 : 7;
      const per = Math.min(cols === 19 ? 60 : 70, Math.floor((amount * 0.5) / n / cols));
      if (per < 6) continue;
      amount -= per * cols;
      const upper = k % 2 === 1;
      after(0.4 + k * 0.7, () => { spawnTower(rand(-XR + 2.5, XR - 2.5), upper ? -5.1 : rand(1.2, 1.8), upper ? UPPER_Y : 0, per, cols); sfx.bonus(); shake(0.3, 0.1); });
    }
  }
  const half = Math.floor(amount / 2);
  queuePay(half, { ...chuteSrc(-1), big: amount > 400 ? 12 : 0 });
  queuePay(amount - half, { ...chuteSrc(1), big: amount > 400 ? 12 : 0 });
  updateHud();
}
let chuteGlow = 0;
function surfaceY(x, z, base) {
  let y = base;
  for (const o of objs) { const t = o.body.translation(); if (Math.abs(t.x - x) < 0.95 && Math.abs(t.z - z) < 0.95 && t.y > y - 0.3) y = Math.max(y, t.y + 0.18); }
  return y;
}
function buildTower(x, z, base, h) {
  const y0 = surfaceY(x, z, base) + 0.02;
  for (let i = 0; i < h; i++) spawn('coin', x + rand(-0.015, 0.015), y0 + COIN_HH + i * (COIN_HH * 2 + 0.006), z, { q: { x: 0, y: 0, z: 0, w: 1 } });
  burst(x, y0 + h * 0.08, z, 25, '#ffcc33', 2, 4);
}
function dropBall() { spawn('ball', rand(-2.5, 2.5), DROP_Y + 1, DROP_Z + 0.2); }
function dropGems(n) { for (let i = 0; i < n; i++) after(i * 0.25, () => spawn('gem', rand(-XR, XR), DROP_Y, DROP_Z, { gem: randi(0, 4) })); }
let building = null;
function towerRush() {
  // TOWER BUILD: a hex tower rises in front of you and keeps growing for 10s
  const x = rand(-XR + 2, XR - 2);
  const big = Math.random() < 0.35;
  const o = spawnTower(x, rand(1.2, 1.9), 0, 8, big ? 19 : 7);
  building = { o, until: gameT + 12, acc: 0 };
  timers.build = 12;
  // plus two tall single stacks
  after(0.6, () => spawnTower(rand(-XR, XR), rand(0.2, 2.6), 0, randi(26, 36), 1));
  after(1.0, () => spawnTower(rand(-XR, XR), rand(0.2, 2.6), 0, randi(26, 36), 1));
}
function megaTowerEvent() {
  showBanner('MEGA TOWER', '超巨大コインタワー出現！ 押し出して潰せ（20秒 獲得×2）', '#ffcc33', 3);
  sfx.jp(); shake(0.5, 0.18);
  timers.x2 = Math.max(timers.x2, 20);
  after(0.5, () => { spawnTower(rand(-3, 3), 1.7, 0, randi(48, 64), 19); sfx.jp(); shake(0.6, 0.2); });
  after(1.0, () => { spawnTower(rand(-2, 2), -5.0, UPPER_Y, 48, 7); sfx.bonus(); });
  after(1.3, () => spawnTower(rand(-XR + 1, -2.5), -5.3, UPPER_Y, 30, 1));
  after(1.6, () => spawnTower(rand(2.5, XR - 1), -5.3, UPPER_Y, 30, 1));

}
// ---------- Chance gate & slot ----------
function gateHit(x) {
  burst(x, GATE_Y, DROP_Z, 40, '#ffcc33', 3, 3);
  sfx.gate();
  gateRing.scale.setScalar(1.6);
  if (Math.random() < 0.06) dropGems(1);
  if (S.stock >= 5) { credit(3); popAt(new THREE.Vector3(x, GATE_Y + 0.6, DROP_Z), 'STOCK MAX +3'); }
  else { S.stock++; popAt(new THREE.Vector3(x, GATE_Y + 0.6, DROP_Z), 'CHANCE!'); }
  mission('chance', 1);
  updateHud();
}

const SYMS = ['SEVEN', 'CHERRY', 'BELL', 'BAR', 'CLOVER', 'STAR', 'GEM', 'COIN'];
const OUTCOMES = [
  { id: 'MISS', w: 50 },
  { id: 'CHERRY', w: 14 },
  { id: 'BELL', w: 8 },
  { id: 'CLOVER', w: 7 },
  { id: 'COIN', w: 6 },
  { id: 'BAR', w: 6 },
  { id: 'STAR', w: 4.5 },
  { id: 'GEM', w: 4 },
  { id: 'SEVEN', w: 2.5 },
];
const reels = [0, 1, 2].map((i) => {
  const strip = [...SYMS].sort(() => Math.random() - 0.5);
  return { strip, pos: randi(0, 7), spinning: false, stopping: false, from: 0, to: 0, st: 0, dur: 0.7 };
});
const slot = { busy: false, result: null, reach: false, flash: 0, msg: '', msgT: 0, dirty: true };

function trySpin() {
  if (slot.busy || S.stock <= 0 || !started) return;
  S.stock--; updateHud();
  slot.busy = true; slot.reach = false; slot.msg = '';
  const boost = timers.fever > 0 ? 1.6 : 1;
  const table = OUTCOMES.map((o) => ({ ...o, w: o.id === 'MISS' ? o.w : o.w * boost }));
  const out = pickW(table).id;
  let target;
  if (out === 'MISS') {
    const a = SYMS[randi(0, 7)];
    if (Math.random() < 0.3) { let c; do { c = SYMS[randi(0, 7)]; } while (c === a); target = [a, a, c]; }
    else { let b, c; do { b = SYMS[randi(0, 7)]; c = SYMS[randi(0, 7)]; } while (b === a && c === a); if (a === b) { while (c === a) c = SYMS[randi(0, 7)]; } target = [a, b, c]; }
  } else target = [out, out, out];
  slot.result = out; slot.target = target;
  reels.forEach((r) => { r.spinning = true; r.stopping = false; });
  const t0 = gameT;
  after(0.9, () => stopReel(0));
  after(1.35, () => stopReel(1));
  after(1.8, () => {
    if (target[0] === target[1]) {
      slot.reach = true; slot.msg = 'REACH!'; sfx.reach();
      showBanner('REACH!', '', '#ff2fa8', 1.4);
      after(1.9, () => stopReel(2));
    } else stopReel(2);
  });
}
function stopReel(i) {
  const r = reels[i];
  const symIdx = r.strip.indexOf(slot.target[i]);
  const N = r.strip.length;
  const base = Math.ceil(r.pos);
  const to = base + ((symIdx - (base % N) + N * 10) % N) + N;
  r.spinning = false; r.stopping = true; r.from = r.pos; r.to = to; r.st = gameT; r.dur = slot.reach && i === 2 ? 1.2 : 0.65;
  after(r.dur, () => { r.stopping = false; r.pos = to % N; sfx.stop(); if (i === 2) finishSpin(); });
}
function finishSpin() {
  const out = slot.result;
  slot.reach = false;
  if (out === 'MISS') { slot.msg = ''; sfx.miss(); }
  else { slot.flash = 2.5; applyBonus(out); }
  after(out === 'MISS' ? 0.5 : 1.8, () => { slot.busy = false; });
}
function applyBonus(id) {
  sfx.bonus(); shake(0.25, 0.12); mission('bonus', 1);
  switch (id) {
    case 'CHERRY': slot.msg = 'COIN SHOWER'; showBanner('COIN SHOWER', '+60 COIN が降ってくる', '#ff3b5c'); payCoins(60); break;
    case 'BELL': slot.msg = 'GUARD WALL'; timers.wall = 20; showBanner('GUARD WALL', '20秒間 OUTゾーンもすべてWIN', '#18e0ff'); break;
    case 'CLOVER': slot.msg = 'PUSHER RUSH'; timers.rush = 15; showBanner('PUSHER RUSH', 'プッシャー高速 ＆ リング拡大 15秒', '#7cff4f'); break;
    case 'COIN': slot.msg = 'BIG COIN'; showBanner('BIG COIN ×3', '10枚分のビッグコイン', '#ff2fa8');
      for (let i = 0; i < 3; i++) after(i * 0.3, () => spawn('big', rand(-XR, XR), DROP_Y, DROP_Z)); break;
    case 'BAR': slot.msg = 'TOWER BUILD'; showBanner('TOWER BUILD', 'コインタワーがどんどん伸びる！', '#ffcc33'); towerRush(); break;
    case 'STAR': slot.msg = 'FEVER!!'; timers.fever = 12; feverAcc = 0; showBanner('FEVER!!', '12秒間コインの雨＆当選率UP', '#ffcc33', 2.6); break;
    case 'GEM': slot.msg = 'GEM DROP'; showBanner('GEM DROP', '5色そろえてボーナス', '#b46bff'); dropGems(2); break;
    case 'SEVEN': slot.msg = 'JACKPOT BALL'; showBanner('7 7 7', 'JPボール投入 ＋500 COIN', '#ffcc33', 2.8); sfx.jp(); dropBall(); payCoins(500); break;
  }
  updateHud();
}

// Slot screen drawing
function drawSymbol(g, id, cx, cy, s) {
  g.save(); g.translate(cx, cy);
  g.shadowBlur = 18;
  switch (id) {
    case 'SEVEN':
      g.shadowColor = '#ff2a4d'; g.font = `italic 900 ${s * 1.0}px Orbitron, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = s * 0.08; g.strokeStyle = '#fff'; g.strokeText('7', 0, s * 0.04); g.fillStyle = '#ff2a4d'; g.fillText('7', 0, s * 0.04); break;
    case 'BAR':
      g.shadowColor = '#ffcc33'; g.fillStyle = '#111'; g.strokeStyle = '#ffcc33'; g.lineWidth = s * 0.05;
      roundRect(g, -s * 0.48, -s * 0.24, s * 0.96, s * 0.48, s * 0.08); g.fill(); g.stroke();
      g.fillStyle = '#ffcc33'; g.font = `900 ${s * 0.34}px Orbitron, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('BAR', 0, s * 0.02); break;
    case 'CHERRY':
      g.shadowColor = '#ff3b5c'; g.strokeStyle = '#4cff6a'; g.lineWidth = s * 0.05;
      g.beginPath(); g.moveTo(-s * 0.2, s * 0.1); g.quadraticCurveTo(-s * 0.05, -s * 0.3, s * 0.12, -s * 0.38); g.moveTo(s * 0.22, s * 0.16); g.quadraticCurveTo(s * 0.15, -s * 0.2, s * 0.12, -s * 0.38); g.stroke();
      for (const [x, y] of [[-s * 0.22, s * 0.2], [s * 0.22, s * 0.26]]) {
        const gr = g.createRadialGradient(x - s * 0.06, y - s * 0.06, 2, x, y, s * 0.2); gr.addColorStop(0, '#ffb3c0'); gr.addColorStop(1, '#d4002a');
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, s * 0.19, 0, Math.PI * 2); g.fill();
      } break;
    case 'BELL': {
      g.shadowColor = '#ffcc33';
      const gr = g.createLinearGradient(-s * 0.4, 0, s * 0.4, 0); gr.addColorStop(0, '#b77900'); gr.addColorStop(0.4, '#fff1a0'); gr.addColorStop(1, '#c58a00');
      g.fillStyle = gr; g.beginPath(); g.moveTo(0, -s * 0.4); g.bezierCurveTo(s * 0.3, -s * 0.4, s * 0.28, s * 0.05, s * 0.42, s * 0.25); g.lineTo(-s * 0.42, s * 0.25); g.bezierCurveTo(-s * 0.28, s * 0.05, -s * 0.3, -s * 0.4, 0, -s * 0.4); g.fill();
      g.beginPath(); g.arc(0, s * 0.3, s * 0.09, 0, Math.PI * 2); g.fill(); break; }
    case 'CLOVER':
      g.shadowColor = '#7cff4f'; g.fillStyle = '#3ee05a';
      for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 2 + Math.PI / 4; g.beginPath(); g.arc(Math.cos(a) * s * 0.17, Math.sin(a) * s * 0.17 - s * 0.05, s * 0.16, 0, Math.PI * 2); g.fill(); }
      g.strokeStyle = '#3ee05a'; g.lineWidth = s * 0.05; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(s * 0.05, s * 0.3, s * 0.15, s * 0.42); g.stroke(); break;
    case 'STAR': {
      g.shadowColor = '#ffee55'; starPath(g, 0, 0, s * 0.44, s * 0.19);
      const gr = g.createLinearGradient(0, -s * 0.4, 0, s * 0.4); gr.addColorStop(0, '#fffbd0'); gr.addColorStop(1, '#ffb800'); g.fillStyle = gr; g.fill(); break; }
    case 'GEM':
      g.shadowColor = '#18e0ff';
      g.fillStyle = '#18e0ff'; g.beginPath(); g.moveTo(-s * 0.38, -s * 0.12); g.lineTo(-s * 0.2, -s * 0.34); g.lineTo(s * 0.2, -s * 0.34); g.lineTo(s * 0.38, -s * 0.12); g.lineTo(0, s * 0.4); g.closePath(); g.fill();
      g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.moveTo(-s * 0.38, -s * 0.12); g.lineTo(s * 0.38, -s * 0.12); g.lineTo(0, s * 0.4); g.closePath(); g.fill(); break;
    case 'COIN': {
      g.shadowColor = '#ff2fa8';
      const gr = g.createRadialGradient(-s * 0.1, -s * 0.1, 4, 0, 0, s * 0.4); gr.addColorStop(0, '#ffd9e8'); gr.addColorStop(1, '#d1166a');
      g.fillStyle = gr; g.beginPath(); g.arc(0, 0, s * 0.38, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#5a0026'; g.font = `900 ${s * 0.3}px Orbitron, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('10', 0, s * 0.02); break; }
  }
  g.restore();
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

const easeOutBack = (t) => { const c1 = 1.4, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
let slotDrawAcc = 0;
function updateSlot(dt) {
  for (const r of reels) {
    if (r.spinning) r.pos += dt * 16;
    else if (r.stopping) { const k = clamp((gameT - r.st) / r.dur, 0, 1); r.pos = r.from + (r.to - r.from) * easeOutBack(k); }
  }
  if (slot.flash > 0) slot.flash -= dt;
  if (!slot.busy && S.stock > 0 && started && canPlay()) trySpin();
  slotDrawAcc += dt;
  const active = slot.busy || slot.flash > 0 || reels.some((r) => r.spinning || r.stopping);
  if (active || slotDrawAcc > 0.25) { slotDrawAcc = 0; drawSlot(); }
}
function drawSlot() {
  const g = slotCtx, W = SLOT_W, H = SLOT_H;
  const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, '#1c0838'); gr.addColorStop(1, '#09021a');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  const reelW = 270, reelH = 300, gap = 30, x0 = (W - reelW * 3 - gap * 2) / 2, y0 = 62, S_ = 230;
  const hue = (gameT * 200) % 360;
  for (let i = 0; i < 3; i++) {
    const x = x0 + i * (reelW + gap), r = reels[i], N = r.strip.length;
    g.save();
    roundRect(g, x, y0, reelW, reelH, 22); g.clip();
    const rg = g.createLinearGradient(0, y0, 0, y0 + reelH); rg.addColorStop(0, '#0d0620'); rg.addColorStop(0.5, '#3a2a63'); rg.addColorStop(1, '#0d0620');
    g.fillStyle = rg; g.fillRect(x, y0, reelW, reelH);
    const base = Math.floor(r.pos), frac = r.pos - base;
    for (let k = -1; k <= 2; k++) {
      const idx = (((base + k) % N) + N) % N;
      drawSymbol(g, r.strip[idx], x + reelW / 2, y0 + reelH / 2 - (k - frac) * S_, S_ * 0.82);
    }
    if (r.spinning) { g.fillStyle = 'rgba(20,8,40,.35)'; g.fillRect(x, y0, reelW, reelH); }
    g.restore();
    g.lineWidth = 6;
    g.strokeStyle = slot.reach && i < 2 ? `hsl(${hue},100%,60%)` : '#ff2fa8';
    g.shadowColor = g.strokeStyle; g.shadowBlur = 16;
    roundRect(g, x, y0, reelW, reelH, 22); g.stroke(); g.shadowBlur = 0;
  }
  // header
  g.font = '900 34px Orbitron, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = slot.flash > 0 ? `hsl(${hue},100%,70%)` : '#18e0ff'; g.shadowColor = g.fillStyle; g.shadowBlur = 14;
  g.fillText(slot.msg || (slot.busy ? 'SPINNING…' : 'CHANCE SLOT'), W / 2, 34);
  g.shadowBlur = 0;
  // stock lamps
  for (let i = 0; i < 5; i++) {
    const cx = W / 2 - 100 + i * 50, cy = H - 36, on = i < S.stock;
    g.beginPath(); g.arc(cx, cy, 14, 0, Math.PI * 2);
    g.fillStyle = on ? '#ffcc33' : 'rgba(255,255,255,.12)'; g.shadowColor = '#ffcc33'; g.shadowBlur = on ? 18 : 0; g.fill();
  }
  g.shadowBlur = 0;
  if (slot.flash > 0 && Math.floor(gameT * 8) % 2) { g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(0, 0, W, H); }
  slotTex.needsUpdate = true;
}

// ---------- JP TOWER sequence: ball climbs through 3 roulette stages ----------
const flashEl = document.createElement('div'); flashEl.id = 'flash'; document.body.appendChild(flashEl);
function screenFlash(col = '#ffffff', a = 0.8) {
  flashEl.style.transition = 'none'; flashEl.style.background = col; flashEl.style.opacity = a;
  void flashEl.offsetWidth; flashEl.style.transition = 'opacity .8s ease-out'; flashEl.style.opacity = 0;
}
const stageEl = document.createElement('div'); stageEl.id = 'jpStages';
stageEl.innerHTML = STAGES.map((s, i) => `<i style="--c:${s.col}">${s.name}</i>`).join('<b>▸</b>');
document.body.appendChild(stageEl);
function showStages(cur) {
  stageEl.classList.toggle('on', cur >= 0);
  [...stageEl.querySelectorAll('i')].forEach((el, i) => { el.className = i < cur ? 'done' : i === cur ? 'cur' : ''; });
}
function openRouletteIfQueued() {
  if (rouletteOpen || rouletteQueue <= 0) return;
  if (!$('#modal').classList.contains('hidden')) { after(1, openRouletteIfQueued); return; }
  rouletteQueue--; rouletteOpen = true; holding = false;
  startJpSeq();
}
let jpSeq = null, camBlend = 0, jpBallMesh = null, jpCamY = DISC_Y, jpCamK = 1, laserLvl = 0, laserPulse = 0;
const jpRig = []; // debug: force pocket kinds
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const JPB = 0.32; // tower ball scale
const trackY = (st, br) => st.y + 0.26 + br;
function startJpSeq() {
  if (!jpBallMesh) {
    jpBallMesh = new THREE.Mesh(ballGeo, ballMat); jpBallMesh.scale.setScalar(JPB); tower.add(jpBallMesh);
  }
  jpBallMesh.visible = true;
  jpSeq = { stage: 0, phase: 'lift', t: 0 };
  showStages(0); document.body.classList.add('jpmode');
  showBanner('JP TOWER', 'ボールがタワーを昇っていく…', '#ffcc33', 1.6);
  sfx.reach();
}
const wShape = (t, T1) => { const u = Math.min(1, t / T1), ramp = Math.min(1, t / 0.6); return (0.14 + Math.pow(1 - u, 1.6)) * (0.2 + 0.8 * ramp * ramp); };
function beginSpin(q) {
  const st = STAGES[q.stage];
  let pick = null;
  if (jpRig.length) { const k = jpRig.shift(); const i = st.pockets.findIndex((p) => p.k === k); if (i >= 0) pick = { ...st.pockets[i], i }; }
  if (!pick) pick = pickW(st.pockets.map((p, i) => ({ ...p, i })));
  const T1 = st.dur * 0.62, Tcd = 2.2 + q.stage * 0.5, Tland = T1 + Tcd, Ttot = Tland + 1.0;
  const th0 = st.g.rotation.y, vd0 = -rand(1.3, 1.8);
  const thD = (t) => { const x = Math.min(t, Ttot); return th0 + vd0 * (x - (x * x) / (2 * Ttot)); };
  // integrate the ball's speed profile (kick → top speed → slowing down)
  const N = Math.ceil(T1 * 120), F = new Float32Array(N + 2);
  for (let i = 1; i <= N + 1; i++) F[i] = F[i - 1] + wShape((i - 0.5) / 120, T1) / 120;
  const Ftot = F[N] + (F[N + 1] - F[N]) * (T1 * 120 - N);
  const Fat = (t) => { const x = Math.min(t, T1) * 120, i = Math.floor(x); return F[i] + (F[Math.min(N + 1, i + 1)] - F[i]) * (x - i); };
  const target = (pick.i + 0.5) * st.seg;
  const delta = rand(1.7, 2.8) * st.seg; // how far it rattles across pockets after dropping
  const want = Math.PI * 2 * (3.2 + q.stage * 0.6);
  let A = target - delta + thD(T1) - q.ballA;
  A = A - Math.PI * 2 * Math.round((A - want) / (Math.PI * 2));
  q.sp = { T1, Tcd, Tland, Ttot, thD, Fat, s: A / Ftot, a0: q.ballA, delta, target, rho1: target - delta };
  Object.assign(q, { phase: 'spin', t: 0, pick, lastSeg: null, reached: false, rollAcc: 0 });
  sfx.gate(); tone(180, 0.5, 'sawtooth', 0.06, 0, 4);
}
function updateJpSeq(dt) {
  const target = jpSeq ? 1 : 0;
  camBlend += (target - camBlend) * Math.min(1, dt * 2.2);
  const camStage = jpSeq ? (jpSeq.phase === 'climb' ? jpSeq.stage + 1 : jpSeq.stage) : 0;
  jpCamY += (STAGES[camStage].y - jpCamY) * Math.min(1, dt * 2.2);
  const dropping = jpSeq && jpSeq.phase === 'spin' && jpSeq.t > jpSeq.sp.T1 - 0.6;
  jpCamK += ([1, 0.92, 0.86][camStage] * (dropping ? 0.82 : 1) - jpCamK) * Math.min(1, dt * 1.6);
  coreMat.opacity = 0.3 + (jpSeq && jpSeq.phase === 'lift' ? 0.35 + Math.sin(gameT * 30) * 0.15 : Math.sin(gameT * 2) * 0.08);
  const fast = !!jpSeq || timers.fever > 0;
  towerBulbs.forEach((b, i) => {
    const on = fast ? Math.floor(gameT * 16 + i) % 3 === 0 : Math.floor(gameT * 4 + i) % 5 === 0;
    b.material.color.copy(_c.set(fast ? `hsl(${(gameT * 200 + i * 18) % 360},100%,60%)` : '#ffcc33').multiplyScalar(on ? 3 : 0.4));
  });
  // lasers + top gem
  const lt = jpSeq ? (jpSeq.stage === 2 ? 1 : 0.65) : timers.fever > 0 ? 0.35 : 0;
  laserLvl += (lt - laserLvl) * Math.min(1, dt * 3); laserPulse = Math.max(0, laserPulse - dt * 1.5);
  lasers.visible = laserLvl > 0.01 || laserPulse > 0.01;
  if (lasers.visible) {
    lasers.rotation.y += dt * (0.6 + laserLvl * 1.6 + laserPulse * 4);
    lasers.children.forEach((p, k) => {
      p.userData.beam.rotation.x = Math.PI / 2 + 0.3 + Math.sin(gameT * 1.7 + k * 1.3) * 0.25;
      laserMats[k].opacity = (laserLvl * 0.22 + laserPulse * 0.35) * (0.6 + 0.4 * Math.sin(gameT * 9 + k));
      laserMats[k].color.setHSL(((gameT * 0.15 + k / 12) % 1), 1, 0.6);
    });
  }
  topGem.rotation.y += dt * (jpSeq ? 3 : 0.8); topGem.scale.setScalar(1 + (jpSeq && jpSeq.stage === 2 ? 0.25 + Math.sin(gameT * 12) * 0.12 : 0));
  STAGES.forEach((st, i) => { if (!jpSeq || jpSeq.stage !== i || jpSeq.phase === 'lift' || jpSeq.phase === 'climb') st.g.rotation.y += dt * (i % 2 ? -0.3 : 0.25); });
  if (!jpSeq) return;
  const q = jpSeq;
  const st = STAGES[q.stage];
  const inDrop = q.phase === 'spin' && q.t > q.sp.T1 - 0.4 && q.t < q.sp.Tland;
  q.t += dt * (inDrop && q.stage === 2 ? 0.5 : inDrop ? 0.8 : 1);
  const B = jpBallMesh.position, br = BALL_R * JPB;
  _prevB.copy(B);
  if (Math.random() < 0.5) burst(B.x, B.y, B.z + TOWER_Z, 1, q.stage === 2 ? '#ffcc33' : '#b46bff', 0.6, 0.4);
  if (q.phase === 'lift') {
    // ride the outer helix up to stage 1 and roll out onto its track
    const k = Math.min(1, q.t / 2.0), e = easeOut(k);
    const ang = -Math.PI / 2 + e * Math.PI * 5;
    const r = k < 0.75 ? 1.5 : THREE.MathUtils.lerp(1.5, st.trackR, (k - 0.75) / 0.25);
    B.set(Math.cos(ang) * r, TOWER_BASE + 0.8 + (trackY(st, br) - TOWER_BASE - 0.8) * e, -Math.sin(ang) * r);
    if (k >= 1) { q.ballA = ang; beginSpin(q); }
  } else if (q.phase === 'spin') {
    const sp = q.sp, t = q.t;
    const th = sp.thD(t); st.g.rotation.y = th;
    let ang, r, y;
    if (t < sp.T1) {
      // racing around the bowl: kick, top speed, then losing speed
      ang = sp.a0 + sp.s * sp.Fat(t);
      const u = t / sp.T1, w = sp.s * wShape(t, sp.T1);
      r = st.trackR + Math.min(0.18, w * 0.012) - (u > 0.85 ? (u - 0.85) / 0.15 * 0.12 : 0);
      y = trackY(st, br) + Math.min(0.12, w * 0.008);
      q.rollAcc += w * dt;
      if (q.rollAcc > 1.1) { q.rollAcc = 0; tone(rand(220, 300) + w * 12, 0.05, 'triangle', 0.035); }
      if (u > 0.78 && !q.reached) { q.reached = true; sfx.reach(); if (q.stage === 2) { showBanner('LAST CHANCE', '', '#ffcc33', 1.2); laserPulse = 1; } }
    } else if (t < sp.Tland) {
      // drop off the track into the pocket ring and rattle over the frets
      const x = (t - sp.T1) / sp.Tcd;
      const rho = sp.rho1 + sp.delta * (1 - Math.pow(1 - x, 4)) + st.seg * 0.38 * Math.sin(x * Math.PI * 3) * Math.pow(1 - x, 2);
      ang = th + rho;
      const xd = Math.min(1, x / 0.16);
      r = THREE.MathUtils.lerp(st.trackR, st.pocketR, easeOut(xd));
      const f = (((rho % st.seg) + st.seg) % st.seg) / st.seg, nearFret = Math.min(f, 1 - f);
      const hop = 0.3 * Math.pow(1 - x, 1.5) * Math.max(0, 1 - nearFret / 0.28);
      y = st.y + br + (xd < 1 ? 0.26 * (1 - xd * xd) + Math.sin(xd * Math.PI) * 0.3 : 0) + hop;
      const fi = Math.floor(rho / st.seg);
      if (q.lastSeg !== null && fi !== q.lastSeg) { tone(rand(1700, 2300), 0.035, 'square', 0.06 * (1 - x) + 0.02); tone(rand(500, 700), 0.05, 'triangle', 0.05); }
      q.lastSeg = fi;
      if (xd < 1 && x + 0.02 > 0.16 && !q.landedSnd) { q.landedSnd = true; tone(900, 0.06, 'square', 0.07); }
    } else {
      ang = th + sp.target; r = st.pocketR; y = st.y + br;
      if (!q.settled) { q.settled = true; tone(NOTE(84), 0.12, 'square', 0.07); shake(0.15, 0.06); }
    }
    B.set(Math.cos(ang) * r, y, -Math.sin(ang) * r);
    if (t >= sp.Ttot) { q.phase = 'result'; q.t = 0; q.settled = false; q.landedSnd = false; resultFlash(q.pick, st); }
  } else if (q.phase === 'result') {
    const m = st.mats[q.pick.i]; m.emissiveIntensity = Math.floor(q.t * 10) % 2 ? 2.8 : 0.5;
    if (q.pick.k === 'up' && q.t > 1.3) { m.emissiveIntensity = 0.6; q.phase = 'climb'; q.t = 0; }
    else if (q.pick.k !== 'up' && q.t > 2.4) {
      m.emissiveIntensity = 0.6; jpBallMesh.visible = false;
      const w = q.pick; jpSeq = null; showStages(-1); document.body.classList.remove('jpmode');
      applyJpResult(w);
    }
  } else if (q.phase === 'climb') {
    const nx = STAGES[q.stage + 1];
    if (q.climbA === undefined) q.climbA = Math.atan2(-B.z, B.x);
    const k = Math.min(1, q.t / 1.9), e = 0.5 - Math.cos(k * Math.PI) / 2;
    const ang = q.climbA + e * Math.PI * 5;
    const r = k < 0.5 ? THREE.MathUtils.lerp(st.pocketR, 0.62, k * 2) : THREE.MathUtils.lerp(0.62, nx.trackR, (k - 0.5) * 2);
    B.set(Math.cos(ang) * r, st.y + br + (trackY(nx, br) - st.y - br) * e, -Math.sin(ang) * r);
    if (Math.random() < 0.6) burst(B.x, B.y, B.z + TOWER_Z, 2, nx.col, 1.2, 1);
    if (k >= 1) { q.stage++; q.ballA = ang; q.climbA = undefined; showStages(q.stage); beginSpin(q); }
  }
  // roll the ball
  const dist = B.distanceTo(_prevB); if (dist > 0 && dist < 2) { jpBallMesh.rotation.x += dist / br; jpBallMesh.rotation.z += dist / br * 0.3; }
}
const _prevB = new THREE.Vector3();
const JP_COL = { grand: '#ffcc33', major: '#ff2fa8', mini: '#18e0ff', sjp: '#ff5a1f', ball: '#7cff4f', coins: '#ffffff', tower: '#1f6fff', mega: '#1f6fff', up: '#b46bff', alljp: '#c21bff' };
function resultFlash(w, st) {
  const col = JP_COL[w.k];
  const big = w.k === 'sjp' || w.k === 'grand' || w.k === 'alljp';
  if (w.k === 'up') {
    const nx = st.idx + 1;
    if (nx === 2) showBanner('FINAL STAGE!!', 'SUPER JACKPOT 射程圏内！！', '#ffcc33', 2.0);
    else showBanner('STAGE UP!!', 'GRAND のチャンス！', '#ff2fa8', 1.8);
    [72, 76, 79, 84, 88, 91].forEach((n, i) => tone(NOTE(n + nx * 2), 0.14, 'square', 0.07, i * 0.06));
    screenFlash(STAGES[nx].col, 0.35); laserPulse = 1; shake(0.3, 0.12);
  } else {
    const title = w.k === 'coins' ? `+${fmt(w.a)} COIN` : w.k === 'ball' ? 'BALL ×2' : w.k === 'tower' ? 'MEGA TOWER!!' : w.k === 'mega' ? 'MEGA TOWER ×3!!' : w.k === 'alljp' ? 'ALL JACKPOT!!!' : w.k === 'sjp' ? 'SUPER JACKPOT!!!' : `${w.l}!!`;
    showBanner(title, w.k === 'alljp' ? 'MINI + MAJOR + GRAND 総取り！' : '', col, 2.4);
    if (w.k === 'coins' || w.k === 'ball') sfx.bonus(); else sfx.jp();
    shake(big ? 0.9 : 0.4, big ? 0.3 : 0.15);
    if (big) { screenFlash('#fff6d0', 0.9); laserPulse = 1.5; for (let i = 0; i < 14; i++) after(i * 0.16, () => burst(rand(-5, 5), st.y + rand(-3, 3), TOWER_Z + rand(-2, 3), 60, [col, '#ffffff', '#ffcc33'][i % 3], 7, 7)); }
  }
  for (let i = 0; i < 6; i++) after(i * 0.12, () => burst(rand(-2, 2), st.y + 0.5, TOWER_Z + rand(-2, 2), 40, col, 5, 5));
}
function applyJpResult(w) {
  rouletteOpen = false;
  let wait = 3;
  if (w.k === 'coins') payCoins(w.a);
  else if (w.k === 'ball') for (let i = 0; i < (w.n || 1); i++) after(0.4 + i * 1.4, dropBall);
  else if (w.k === 'tower') after(0.5, () => { showBanner('MEGA TOWER', '超巨大タワー降臨！', '#1f6fff', 2.2); spawnTower(rand(-3, 3), 1.7, 0, randi(55, 75), 19); sfx.jp(); shake(0.6, 0.2); });
  else if (w.k === 'mega') {
    showBanner('MEGA TOWER ×3', '超巨大タワーが3本降臨！！', '#1f6fff', 2.4);
    [-4.3, 0, 4.3].forEach((x, i) => after(0.5 + i * 0.7, () => { spawnTower(x, 1.6, 0, randi(55, 75), 19); sfx.jp(); shake(0.6, 0.2); }));
    wait = 4;
  } else if (w.k === 'alljp') {
    ['mini', 'major', 'grand'].forEach((k, i) => after(0.6 + i * 2.4, () => jackpotWin(k)));
    wait = 8;
  } else after(0.6, () => jackpotWin(w.k));
  after(wait, openRouletteIfQueued);
}
function jackpotWin(kind) {
  const amt = Math.floor(S.jp[kind]);
  S.jp[kind] = JP_BASE[kind]; S.jpHits[kind]++;
  const col = { mini: '#18e0ff', major: '#ff2fa8', grand: '#ffcc33', sjp: '#ff5a1f' }[kind];
  showBanner(kind === 'sjp' ? 'SUPER JACKPOT!!!' : `${kind.toUpperCase()} JACKPOT!!`, `${fmt(amt)} COIN 獲得`, col, kind === 'sjp' ? 5 : 3.4);
  if (kind === 'sjp' || kind === 'grand') { timers.fever = Math.max(timers.fever, kind === 'sjp' ? 30 : 15); feverAcc = 0; screenFlash(col, 0.6); laserPulse = 1.5; }
  sfx.jp(); setTimeout(() => sfx.jp(), 1200);
  shake(1.2, 0.35);
  const el = $(`.jp.${kind}`); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  for (let i = 0; i < 10; i++) after(i * 0.15, () => burst(rand(-3, 3), rand(3, 7), rand(-3, 2), 60, [col, '#ffffff', '#ffcc33'][i % 3], 7, 8));
  payCoins(amt);
}

// ---------- UI ----------
const popsEl = $('#pops');
const _pv = new THREE.Vector3();
function popAt(v, text, cls = '') {
  if (popsEl.childElementCount > 40) return;
  _pv.copy(v).project(camera);
  const x = (_pv.x * 0.5 + 0.5) * window.innerWidth, y = (-_pv.y * 0.5 + 0.5) * window.innerHeight;
  const d = document.createElement('div'); d.className = 'pop ' + cls; d.textContent = text;
  d.style.left = x + 'px'; d.style.top = y + 'px';
  popsEl.appendChild(d); setTimeout(() => d.remove(), 1000);
}
function popCenter(text, cls = 'big') {
  const d = document.createElement('div'); d.className = 'pop ' + cls; d.textContent = text;
  d.style.left = '50%'; d.style.top = '55%'; popsEl.appendChild(d); setTimeout(() => d.remove(), 1000);
}
let bannerTO = 0;
function showBanner(t, s = '', color = '#ff2fa8', dur = 2.2) {
  const b = $('#banner');
  b.querySelector('.t').textContent = t; b.querySelector('.s').textContent = s;
  b.style.setProperty('--c', color); b.style.setProperty('--d', dur + 's');
  b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
  clearTimeout(bannerTO); bannerTO = setTimeout(() => b.classList.remove('show'), dur * 1000);
}
function shake(dur, amp) { shakeT = Math.max(shakeT, dur); shakeAmp = Math.max(shakeAmp, amp); }

function openModal(html, closable = true) {
  const m = $('#modal'); m.querySelector('.box').innerHTML = html; m.classList.remove('hidden');
  holding = false;
  m.onclick = closable ? (e) => { if (e.target === m) closeModal(); } : null;
}
function closeModal() { $('#modal').classList.add('hidden'); saveState(); }

const gemsEl = $('#gems');
GEM_COLORS.forEach((c, i) => { const g = document.createElement('div'); g.className = 'g'; g.style.background = c; g.style.color = c; g.dataset.i = i; gemsEl.appendChild(g); });
const gemCount = document.createElement('span'); gemCount.className = 'n'; gemsEl.appendChild(gemCount);

function updateHud() {
  $('#bankVal').textContent = fmt(S.bank);
  $('#lv').textContent = S.level;
  $('#expBar').style.width = (S.exp / (40 + S.level * 20)) * 100 + '%';
  $('#jpGrand').textContent = fmt(S.jp.grand);
  $('#jpMajor').textContent = fmt(S.jp.major);
  $('#jpMini').textContent = fmt(S.jp.mini);
  $('#jpSjp').textContent = fmt(S.jp.sjp);
  if (S.missions) { const d = S.missions.list.filter((m) => m.done).length; $('#misBadge').textContent = `${d}/3`; $('#misBtn').classList.toggle('on', d === 3); }
  document.querySelectorAll('#stock i').forEach((el, i) => el.classList.toggle('on', i < S.stock));
  gemsEl.querySelectorAll('.g').forEach((el, i) => el.classList.toggle('on', S.gems[i] > 0));
  gemCount.textContent = S.gemSets ? `×${S.gemSets}` : '';
  $('#soundBtn').classList.toggle('off', !S.sound);
}
const statusEl = $('#status');
let statusKey = '';
function updateStatus() {
  const chips = [];
  if (timers.fever > 0) chips.push(['FEVER', timers.fever, '#ffcc33']);
  if (timers.wall > 0) chips.push(['WALL', timers.wall, '#18e0ff']);
  if (timers.rush > 0) chips.push(['RUSH', timers.rush, '#7cff4f']);
  if (timers.x2 > 0) chips.push(['×2', timers.x2, '#ff2fa8']);
  if (timers.build > 0) chips.push(['TOWER BUILD', timers.build, '#ffcc33']);
  const key = chips.map((c) => c[0] + Math.ceil(c[1])).join('|');
  if (key === statusKey) return; statusKey = key;
  statusEl.innerHTML = chips.map(([n, t, c]) => `<div class="chip" style="color:${c}">${n} ${Math.ceil(t)}</div>`).join('');
}

function openBank() {
  holding = false;
  const render = () => {
    openModal(`
      <h2>BANK</h2>
      <div class="sub">預けたコインは時給 0.2% の利息で増えていく（オフライン中も最大72時間）</div>
      <div class="kv"><span>手持ちコイン</span><b style="color:var(--gold)">${fmt(S.wallet)}</b></div>
      <div class="kv"><span>バンク残高</span><b style="color:var(--cyan)">${fmt(S.bank)}</b></div>
      <div class="kv"><span>利息（1時間あたり）</span><b style="font-size:16px">+${(S.bank * 0.002).toFixed(1)}</b></div>
      <div class="sec">DEPOSIT 預ける</div>
      <div class="grid">${[10, 100, 1000].map((v) => `<button class="nbtn dep" data-d="${v}">${v}</button>`).join('')}<button class="nbtn dep" data-d="all">ALL</button></div>
      <div class="sec">WITHDRAW 引き出す</div>
      <div class="grid">${[10, 100, 1000].map((v) => `<button class="nbtn wd" data-w="${v}">${v}</button>`).join('')}<button class="nbtn wd" data-w="all">ALL</button></div>
      <button class="cta" id="bankClose">CLOSE</button>`);
    document.querySelectorAll('[data-d]').forEach((b) => b.onclick = () => {
      const v = b.dataset.d === 'all' ? S.wallet : Math.min(+b.dataset.d, S.wallet);
      if (v > 0) { S.wallet -= v; S.bank += v; tone(880, 0.08, 'square', 0.06); tone(1320, 0.1, 'square', 0.06, 0.05); }
      render(); updateHud();
    });
    document.querySelectorAll('[data-w]').forEach((b) => b.onclick = () => {
      const v = b.dataset.w === 'all' ? Math.floor(S.bank) : Math.min(+b.dataset.w, Math.floor(S.bank));
      if (v > 0) { S.bank -= v; S.wallet += v; tone(1320, 0.08, 'square', 0.06); tone(880, 0.1, 'square', 0.06, 0.05); }
      render(); updateHud();
    });
    $('#bankClose').onclick = closeModal;
  };
  render();
}
function openMenu() {
  holding = false;
  openModal(`
    <h2>MENU</h2>
    <div class="sec">RECORD</div>
    <div class="kv"><span>総投入枚数</span><b style="font-size:18px">${fmt(S.totalBet)}</b></div>
    <div class="kv"><span>総獲得枚数</span><b style="font-size:18px">${fmt(S.totalWon)}</b></div>
    <div class="kv"><span>最高獲得（1回）</span><b style="font-size:18px">${fmt(S.bestWin)}</b></div>
    <div class="kv"><span>JACKPOT  GRAND / MAJOR / MINI</span><b style="font-size:18px">${S.jpHits.grand} / ${S.jpHits.major} / ${S.jpHits.mini}</b></div>
    <div class="kv"><span>SUPER JACKPOT</span><b style="font-size:18px;color:#ff8a4f">${S.jpHits.sjp}</b></div>
    <div class="kv"><span>GEMコンプリート</span><b style="font-size:18px">${S.gemSets}</b></div>
    <div class="kv"><span>連続ログイン</span><b style="font-size:18px">${S.streak}日</b></div>
    <div class="sec">HOW TO PLAY</div>
    <ul class="help">
      <li>画面タップで落とす位置を決めてコイン投入。長押し or AUTO で連射。</li>
      <li>左右に動く <b>CHANCEリング</b> を通過するとスロットのストック＋1。</li>
      <li>2段式プッシャー。上段から下段へコインがなだれ落ちる。</li>
      <li>スロット：CHERRY=コインシャワー / BELL=ガード壁 / CLOVER=高速ラッシュ / BAR=タワーラッシュ / STAR=フィーバー / GEM=ジェム / 10=ビッグコイン / 777=JPボール。</li>
      <li>コインタワーは押されて傾くと崩壊してコインがなだれ落ちる！ BAR=TOWER BUILD、数分おきに <b>MEGA TOWER</b>。大きなJPもタワーで払い出し。</li>
      <li>中央の金色ゾーンに落ちればWIN、両端の赤いOUTゾーンはハズレ。</li>
      <li><b>JPボール</b>を落とすとジャックポットルーレット！ MINI / MAJOR / GRAND。</li>
      <li>ルーレットで <b>SJP</b> に止まると SJPチャレンジ！ 5段階突破で SUPER JACKPOT。</li>
      <li>5色の<b>GEM</b>をそろえると +300枚＆JPボール。</li>
      <li>一気に大量に落ちると <b>JARA JARA COMBO</b> ボーナス。毎日の <b>MISSION</b> もチェック。</li>
      <li>コインと盤面は自動セーブ。BANKに預ければ利息で増える。毎日ログインボーナスあり。</li>
    </ul>
    <button class="cta" id="mClose">CLOSE</button>
    <button class="cta danger" id="mReset">データをリセット</button>`);
  $('#mClose').onclick = closeModal;
  $('#mReset').onclick = () => {
    if (confirm('すべてのコイン・バンク・記録を消して最初からやり直しますか？（元に戻せません）')) {
      localStorage.removeItem(SAVE_KEY); ready = false; location.reload();
    }
  };
}
function toggleAuto(v) { autoOn = v ?? !autoOn; $('#autoBtn').classList.toggle('on', autoOn); }

$('#bankBtn').onclick = () => { audioInit(); openBank(); };
$('#menuBtn').onclick = () => { audioInit(); openMenu(); };
$('#misBtn').onclick = () => { audioInit(); openMissions(); };
$('#soundBtn').onclick = () => { audioInit(); S.sound = !S.sound; updateHud(); saveState(); };
$('#autoBtn').onclick = () => { audioInit(); toggleAuto(); };

// Pointer input on canvas
const raycaster = new THREE.Raycaster();
const dropPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -DROP_Z);
const _ndc = new THREE.Vector2(), _hit = new THREE.Vector3();
function aimFromEvent(e) {
  _ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(_ndc, camera);
  if (raycaster.ray.intersectPlane(dropPlane, _hit)) aimX = clamp(_hit.x, -XR, XR);
}
canvas.addEventListener('pointerdown', (e) => {
  audioInit();
  if (!canPlay()) return;
  aimFromEvent(e); holding = true; canvas.setPointerCapture(e.pointerId);
  if (gameT - lastDropT > 0.07) { if (dropCoin()) lastDropT = gameT; }
});
canvas.addEventListener('pointermove', (e) => { if (holding || e.pointerType === 'mouse') aimFromEvent(e); });
const endHold = () => { holding = false; };
canvas.addEventListener('pointerup', endHold);
canvas.addEventListener('pointercancel', endHold);
document.addEventListener('gesturestart', (e) => e.preventDefault());

// ---------- Main loop ----------
const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _qq = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1);
let acc = 0, lastT = performance.now(), saveAcc = 0, perfAcc = 0, perfFrames = 0, qualityLevel = 0, lastDt = 0.016;

function syncMeshes() {
  let ci = 0, bi = 0;
  for (const o of objs) {
    const t = o.body.translation(), r = o.body.rotation();
    _v.set(t.x, t.y, t.z); _qq.set(r.x, r.y, r.z, r.w);
    if (o.kind === 'tower') {
      const HX = hexOf(o.cols);
      for (let l = 0; l < o.layers; l++) for (let c = 0; c < o.cols; c++) {
        if (ci >= COIN_INST - 1400) break;
        const off = HX[c];
        const wob = Math.sin(o.twist + l * 0.7) * 0.025;
        _tl.set(off[0] + wob, COIN_HH + l * LAYER_H, off[1] + Math.cos(o.twist + l * 0.9) * 0.025).applyQuaternion(_qq);
        _tw.set(t.x + _tl.x, t.y + _tl.y, t.z + _tl.z);
        _m.compose(_tw, _qq, _one); coinMesh.setMatrixAt(ci++, _m);
      }
      continue;
    }
    if (o.kind === 'coin') { _m.compose(_v, _qq, _one); coinMesh.setMatrixAt(ci++, _m); }
    else if (o.kind === 'big') { _m.compose(_v, _qq, _one); bigMesh.setMatrixAt(bi++, _m); }
    else { o.mesh.position.copy(_v); o.mesh.quaternion.copy(_qq); }
  }
  ci = updateFlood(lastDt, ci);
  ci = updateTray(lastDt, ci);
  coinMesh.count = ci; bigMesh.count = bi;
  coinMesh.instanceMatrix.needsUpdate = true; bigMesh.instanceMatrix.needsUpdate = true;
}

function loop(now) {
  requestAnimationFrame(loop);
  let dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
  if (!ready) return;
  gameT += dt; lastDt = dt;

  // physics fixed step
  acc += dt; let steps = 0;
  while (acc >= 1 / 50 && steps < 2) { stepPhysics(); acc -= 1 / 50; steps++; }
  if (steps === 2) acc = 0;

  // timers
  for (const k in timers) if (timers[k] > 0) timers[k] = Math.max(0, timers[k] - dt);
  for (let i = later.length - 1; i >= 0; i--) if (later[i].t <= gameT) { const f = later[i].fn; later.splice(i, 1); f(); }

  if (started) {
    // hold / auto drop
    if ((holding || autoOn) && canPlay() && gameT - lastDropT > (autoOn && !holding ? 0.26 : 0.18)) { if (dropCoin()) lastDropT = gameT; }
    // fever rain
    if (timers.fever > 0) {
      feverAcc += dt;
      while (feverAcc > 0.2) { feverAcc -= 0.2; spawn('coin', rand(-XR, XR), DROP_Y, DROP_Z, { fresh: true }); }
    }
    if (building) {
      if (!objs.includes(building.o) || gameT > building.until) building = null;
      else { building.acc += dt; while (building.acc > 0.16) { building.acc -= 0.16; growTower(building.o, 1); if (Math.random() < 0.4) sfx.clink(); } }
    }
    // coin tower event clock (counts only while playing)
    if (gameT - lastDropT < 8) { towerClock += dt; if (towerClock > towerNext && canPlay()) { towerClock = 0; towerNext = rand(100, 170); megaTowerEvent(); } }
    // free regen & bank interest
    if (S.wallet < 30) { S.regenAcc += dt; if (S.regenAcc >= 20) { S.regenAcc = 0; S.wallet++; } }
    else S.regenAcc = 0;
    S.bank *= Math.pow(1.002, dt / 3600);
  }

  // visuals
  syncMeshes();
  pusherGroup.position.set(0, PUSH_H / 2, pusherZ);
  upperGroup.position.set(0, UPPER_Y + UPUSH_H / 2, upperZ);
  if (chuteGlow > 0) chuteGlow -= dt;
  cabinet.children.forEach((c) => { if (c.userData.chute) c.material.color.setScalar(0).add(_c.set(chuteGlow > 0 && Math.floor(gameT * 12) % 2 ? '#ffffff' : '#ffcc33').multiplyScalar(3)); });
  const mEl = $('#winMeter');
  if (meter.amt >= 15 && gameT - meter.t < 2.5) { mEl.classList.add('on'); mEl.querySelector('b').textContent = fmt(meter.amt); }
  else mEl.classList.remove('on');
  launcher.position.x += (aimX - launcher.position.x) * Math.min(1, dt * 18);
  lRing.scale.lerp(_one, Math.min(1, dt * 8));
  gate.position.x = Math.sin(gameT * 0.9) * (FIELD_W - 1.4);
  const gh = gateHalf() / 0.58;
  gateRing.scale.lerp(_v.set(gh, gh, gh), Math.min(1, dt * 6));
  gateRing.rotation.z += dt * 2;
  gateMat.color.setHSL(timers.fever > 0 ? (gameT * 0.8) % 1 : 0.13, 1, 0.5).multiplyScalar(3);
  const wallOn = timers.wall > 0;
  guardMat.opacity += ((wallOn ? 0.55 + Math.sin(gameT * 10) * 0.15 : 0) - guardMat.opacity) * Math.min(1, dt * 8);
  bulbs.forEach((b, i) => {
    const on = timers.fever > 0 ? Math.floor(gameT * 14 + i) % 2 : Math.floor(gameT * 3 - i * 0.5) % 9 === i % 9 ? 0 : 1;
    b.material.color.setScalar(0).add(_c.set(timers.fever > 0 ? `hsl(${(gameT * 300 + i * 40) % 360},100%,60%)` : '#ffcc33').multiplyScalar(on ? 2.5 : 0.25));
  });
  pinkLight.intensity = 40 + Math.sin(gameT * 2) * 8 + (timers.fever > 0 ? 30 : 0);
  cyanLight.intensity = 40 + Math.cos(gameT * 2) * 8 + (timers.fever > 0 ? 30 : 0);
  updateParticles(dt);
  processPayQ(dt);
  updateJpSeq(dt);
  updateSlot(dt);
  updateStatus();

  // wallet counter
  walletShown += (S.wallet - walletShown) * Math.min(1, dt * 10);
  if (Math.abs(S.wallet - walletShown) < 0.5) walletShown = S.wallet;
  $('#wallet').textContent = fmt(Math.round(walletShown));
  $('#regen').textContent = S.wallet < 30 ? `FREE +1 in ${Math.ceil(20 - S.regenAcc)}s` : '';
  if (Math.floor(gameT * 4) !== Math.floor((gameT - dt) * 4)) updateHud();

  // camera shake
  frameCamera();
  if (shakeT > 0) { shakeT -= dt; const a = shakeAmp * Math.min(1, shakeT * 3); camera.position.x += rand(-a, a); camera.position.y += rand(-a, a); }
  else shakeAmp = 0;

  composer.render();

  // adaptive quality: if frames are consistently slow, lower resolution / shadows
  perfAcc += dt; perfFrames++;
  if (perfAcc > 2.5) {
    const avg = perfAcc / perfFrames; perfAcc = 0; perfFrames = 0;
    if (avg > 1 / 38 && !document.hidden) {
      if (qualityLevel === 0) { renderer.setPixelRatio(1); resize(); qualityLevel = 1; }
      else if (qualityLevel === 1) { sun.castShadow = false; bloom.enabled = false; qualityLevel = 2; }
    }
  }

  saveAcc += dt; if (saveAcc > 4) { saveAcc = 0; saveState(); }
}

// ---------- Boot ----------
function todayStr(d = new Date()) { return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }

async function boot() {
  loadState();
  resize();
  try {
    await RAPIER.init();
  } catch (e) {
    $('#loadMsg').textContent = 'LOAD ERROR — 再読み込みしてください'; console.error(e); return;
  }
  initPhysics();
  pusherPhase = S.phase || 0;

  // offline progress
  const now = Date.now();
  const awayMs = Math.max(0, now - (S.lastSeen || now));
  const hours = Math.min(awayMs / 3600000, 72);
  const interest = S.bank * (Math.pow(1.002, hours) - 1);
  S.bank += interest;
  let regenAdd = 0;
  if (S.wallet < 30) { regenAdd = Math.min(30 - S.wallet, Math.floor(awayMs / 20000)); S.wallet += regenAdd; }

  silent = true;
  if (S.field && S.field.length) restoreField(S.field);
  else {
    buildFreshField(); for (let i = 0; i < 240; i++) stepPhysics();
    for (const tw of pendingTowers) spawnTower(...tw);
    pendingTowers.length = 0;
    for (let i = 0; i < 30; i++) stepPhysics();
  }
  for (let i = 0; i < 30; i++) stepPhysics();
  silent = false;

  if (S.pending > 0) { payCoins(S.pending, false); S.pending = 0; }
  walletShown = S.wallet;
  updateHud(); drawSlot();
  if (S.played) $('#hint').classList.add('hide');
  ready = true;
  $('#loadMsg').textContent = 'TAP TO START'; $('#loadMsg').classList.add('blink');

  const start = () => {
    audioInit();
    $('#loading').classList.add('fade');
    setTimeout(() => $('#loading').remove(), 700);
    started = true;
    camBlend = 1; // intro: start at the tower top and swoop down to the field
    const msgs = [];
    if (interest >= 1) msgs.push(`バンク利息 <b style="color:var(--cyan)">+${fmt(interest)}</b>`);
    if (regenAdd > 0) msgs.push(`無料コイン補充 <b style="color:var(--gold)">+${regenAdd}</b>`);
    const today = todayStr();
    if (S.lastDaily !== today) {
      const y = new Date(); y.setDate(y.getDate() - 1);
      S.streak = S.lastDaily === todayStr(y) ? S.streak + 1 : 1;
      S.lastDaily = today;
      const bonus = 100 + 50 * Math.min(S.streak - 1, 6);
      credit(bonus);
      msgs.unshift(`デイリーボーナス（${S.streak}日連続）<b style="color:var(--gold)">+${bonus}</b>`);
      sfx.level();
    }
    if (msgs.length) {
      openModal(`<h2>WELCOME</h2><div class="sub">NEON PUSHER へようこそ</div>${msgs.map((m) => `<div class="kv"><span>${m.split('<b')[0]}</span>${'<b' + m.split('<b')[1]}</div>`).join('')}<button class="cta" id="wOk">PLAY</button>`);
      $('#wOk').onclick = closeModal;
    }
    ensureMissions(); updateHud(); saveState();
  };
  $('#loading').addEventListener('pointerdown', start, { once: true });
}

document.addEventListener('visibilitychange', () => { if (document.hidden) saveState(); });
window.addEventListener('pagehide', saveState);
window.NP = { get payQ() { return payQ; }, stepPhysics: () => stepPhysics(), syncMeshes: () => syncMeshes(), scene, camera, THREE, jpTest: () => { rouletteQueue++; openRouletteIfQueued(); }, get world() { return world; }, render: () => composer.render(), megaTowerEvent: () => megaTowerEvent(), towerRush: () => towerRush(), get S() { return S; }, objs, gate, timers, reels, slot, applyBonus: (id) => applyBonus(id), jpRig, STAGES, dropBall, payCoins, jackpotWin, get aim() { return aimX; }, set aim(v) { aimX = v; } };
requestAnimationFrame(loop);
boot();
