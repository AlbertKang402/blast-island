import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GameAudio } from './audio.js';
import { Particles } from './particles.js';
import { buildLevel } from './level.js';
import { Player, TUNE } from './player.js';
import { HUD } from './hud.js';

const STEP = 1 / 60;
const IDQ = { x: 0, y: 0, z: 0, w: 1 };
const $ = (s) => document.querySelector(s);
const rnd = (a, b) => a + Math.random() * (b - a);
const wrapAngle = (a) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _n = new THREE.Vector3();

// ---------------------------------------------------------------- split-screen render pass
// Renders every active view into the composer's buffer with per-view viewport/scissor,
// so a single bloom + tone-mapping chain serves both players.
class SplitRenderPass extends Pass {
  constructor(scene, views) { super(); this.scene = scene; this.views = views; this.needsSwap = false; }
  render(renderer, writeBuffer, readBuffer) {
    const rt = readBuffer, W = rt.width, H = rt.height;
    rt.scissorTest = true;
    for (const v of this.views) {
      if (!v.active) continue;
      const x = Math.round(v.x * W), y = Math.round(v.y * H), w = Math.round(v.w * W), h = Math.round(v.h * H);
      rt.viewport.set(x, y, w, h); rt.scissor.set(x, y, w, h);
      renderer.setRenderTarget(rt);
      renderer.render(this.scene, v.camera);
    }
    rt.scissorTest = false; rt.viewport.set(0, 0, W, H); rt.scissor.set(0, 0, W, H);
  }
}

const KEYS = [
  { fwd: ['KeyW'], back: ['KeyS'], left: ['KeyA'], right: ['KeyD'], strafeL: ['KeyQ'], strafeR: ['KeyE'], jump: ['Space'], fire: ['KeyF'], dash: ['ShiftLeft'] },
  { fwd: ['ArrowUp', 'Numpad8'], back: ['ArrowDown', 'Numpad5', 'Numpad2'], left: ['ArrowLeft', 'Numpad4'], right: ['ArrowRight', 'Numpad6'], strafeL: ['Semicolon', 'Numpad7'], strafeR: ['Quote', 'Numpad9'], jump: ['Slash', 'NumpadEnter'], fire: ['Period', 'Numpad0'], dash: ['Comma', 'NumpadDecimal', 'ShiftRight'] },
];
const ACTIONS = ['fwd', 'back', 'left', 'right', 'strafeL', 'strafeR', 'jump', 'fire', 'dash'];
const newInput = () => ({ fwd: false, back: false, left: false, right: false, strafeL: false, strafeR: false, jump: false, fire: false, dash: false, jumpPressed: false, dashPressed: false, firePressed: false });

const OPTS = {
  kills: { values: [5, 10, 15, 20], i: 1, label: (v) => `${v}킬` },
  time: { values: [180, 300, 480, 0], i: 1, label: (v) => (v ? `${v / 60}분` : '무제한') },
  cpu: { values: [0, 1, 2], i: 1, label: (v) => ['쉬움', '보통', '어려움'][v] },
  sound: { values: [true, false], i: 0, label: (v) => (v ? '켜기' : '끄기') },
};
const PICKUP_DEF = {
  health: { color: 0x5dff8a, respawn: 14, label: '+50 HP' },
  overdrive: { color: 0xffd93d, respawn: 26, label: '오버드라이브!' },
  rocket: { color: 0xff7a2f, respawn: 22, label: '로켓 런처!' },
};

class Game {
  async init() {
    await RAPIER.init();
    this.RAPIER = RAPIER;
    this.audio = new GameAudio();
    this.colliderMap = new Map();
    this.register = (col, ent) => this.colliderMap.set(col.handle, ent);
    this.staticOnly = (c) => { const e = this.colliderMap.get(c.handle); return !!e && e.type === 'static' && e.surface !== 'none'; };

    // ---- renderer
    const canvas = $('#c');
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false }));
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    r.setPixelRatio(this.pixelRatio);
    r.setSize(innerWidth, innerHeight, false);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.85;

    // ---- scene, sky, lights
    const scene = (this.scene = new THREE.Scene());
    const horizon = new THREE.Color(0xffd9b0);
    scene.fog = new THREE.Fog(horizon, 70, 260);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(0x3d8fe0) }, mid: { value: new THREE.Color(0x9fd3ff) }, hor: { value: horizon }, sunDir: { value: new THREE.Vector3(0.5, 0.55, 0.35).normalize() } },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.); gl_Position = p.xyww; }`,
      fragmentShader: `uniform vec3 top, mid, hor, sunDir; varying vec3 vDir;
        void main(){ float h = vDir.y; vec3 c = mix(hor, mid, smoothstep(0.0, 0.25, h)); c = mix(c, top, smoothstep(0.25, 0.9, h));
          if (h < 0.0) c = mix(hor, vec3(0.25,0.55,0.75), smoothstep(0.0,-0.2,h));
          float s = max(dot(normalize(vDir), sunDir), 0.0); c += vec3(1.0,0.85,0.6) * (pow(s, 600.0) * 6.0 + pow(s, 12.0) * 0.25);
          gl_FragColor = vec4(c, 1.0); }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), skyMat);
    this.sky.frustumCulled = false;
    scene.add(this.sky);
    // environment map from the sky for PBR reflections
    {
      const pm = new THREE.PMREMGenerator(r);
      const envScene = new THREE.Scene();
      envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), skyMat));
      scene.environment = pm.fromScene(envScene, 0.02).texture;
      pm.dispose();
    }
    scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x8a7255, 0.35));
    const sun = (this.sun = new THREE.DirectionalLight(0xfff0d8, 2.3));
    sun.position.set(42, 58, 28); sun.target.position.set(0, 0, 0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera; sc.left = -58; sc.right = 58; sc.top = 58; sc.bottom = -58; sc.near = 10; sc.far = 160;
    sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.04;
    scene.add(sun, sun.target);
    // reusable dynamic point lights (fixed count -> no shader recompiles)
    this.flashLights = [0, 1, 2].map(() => { const l = new THREE.PointLight(0xffaa55, 0, 14, 2); scene.add(l); return { light: l, t: 1, max: 0, dur: 1 }; });

    // ---- physics + level
    this.world = new RAPIER.World({ x: 0, y: -24, z: 0 });
    this.world.timestep = STEP;
    this.level = buildLevel({ scene, world: this.world, RAPIER, register: this.register });
    this.particles = new Particles(scene);

    // ---- players
    this.players = [
      new Player(this, 0, 0xff7a4d, 0xffb066, 'P1'),
      new Player(this, 1, 0x45b7ff, 0x7ff0ff, 'P2'),
    ];
    this.players.forEach((p) => p.hide());
    this.inputs = [newInput(), newInput()];

    this.buildPickups();
    this.buildFxPools();

    // ---- cameras + views
    this.cams = [0, 1].map(() => new THREE.PerspectiveCamera(72, 1, 0.1, 900));
    this.menuCam = new THREE.PerspectiveCamera(55, 1, 0.1, 900);
    this.camBall = new RAPIER.Ball(0.4);
    this.rigs = [0, 1].map(() => ({ pos: new THREE.Vector3(), look: new THREE.Vector3(), trauma: 0, fov: 72, init: false, orbit: 0, punch: 0 }));
    this.views = [
      { camera: this.menuCam, x: 0, y: 0, w: 1, h: 1, active: true },
      { camera: this.cams[1], x: 0.5, y: 0, w: 0.5, h: 1, active: false },
    ];
    this.composer = new EffectComposer(r);
    this.composer.addPass(new SplitRenderPass(scene, this.views));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.45, 0.3, 1.15);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.scene.traverse((o) => { if (o.material && o.material.isMeshStandardMaterial) o.material.envMapIntensity = 0.5; });
    this.hud = new HUD(this);
    this.state = 'title';
    this.mode = 'pvp';
    this.timeScale = 1; this.slowmoT = 0; this.acc = 0; this.time = 0;
    this.events = [];
    this.setLayout('title');
    this.bindInput();
    this.setupMenus();
    addEventListener('resize', () => this.onResize());
    this.onResize();
    this.fpsAcc = 0; this.fpsN = 0; this.slowFrames = 0;
    this.last = performance.now();
    $('#loading').classList.add('hidden');
    // warm up shaders
    this.renderer.compile(scene, this.menuCam);
    requestAnimationFrame((t) => this.frame(t));
  }

  // ================================================================ setup helpers
  buildPickups() {
    this.pickups = [];
    const S = this.scene;
    const glowMat = (c, i = 2.6) => new THREE.MeshStandardMaterial({ color: 0x111111, emissive: c, emissiveIntensity: i, roughness: 0.3 });
    for (const def of this.level.pickups) {
      const d = PICKUP_DEF[def.kind];
      const g = new THREE.Group(); g.position.set(def.x, def.y, def.z);
      const item = new THREE.Group(); item.position.y = 1.1; g.add(item);
      if (def.kind === 'health') {
        const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
        item.add(new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.25, 0.25), m), new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.75, 0.25), m));
        const c = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.15), glowMat(d.color, 1.5)); c.position.z = -0.05; item.add(c);
      } else if (def.kind === 'rocket') {
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.8, 10), new THREE.MeshStandardMaterial({ color: 0xeeeeee, metalness: 0.6, roughness: 0.3 }));
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.35, 10), glowMat(d.color)); tip.position.y = 0.57;
        const fins = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.05), glowMat(d.color, 1.2)); fins.position.y = -0.35;
        item.add(body, tip, fins); item.rotation.z = 0.5;
      } else {
        item.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), glowMat(d.color, 2.2)));
      }
      item.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.07, 6, 28), glowMat(d.color, 2));
      ring.rotation.x = Math.PI / 2; ring.position.y = 0.08; g.add(ring);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, 7, 16, 1, true), new THREE.MeshBasicMaterial({ color: new THREE.Color(d.color).multiplyScalar(0.5), transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      beam.position.y = 3.5; g.add(beam);
      S.add(g);
      this.pickups.push({ ...def, def: d, group: g, item, ring, beam, active: true, timer: 0, pos: new THREE.Vector3(def.x, def.y, def.z) });
    }
  }

  buildFxPools() {
    // tracers
    const tracerGeo = new THREE.BoxGeometry(1, 1, 1); tracerGeo.translate(0, 0, 0.5);
    this.tracers = [];
    for (let i = 0; i < 48; i++) {
      const m = new THREE.Mesh(tracerGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.visible = false; this.scene.add(m);
      this.tracers.push({ mesh: m, t: 0, life: 0.09 });
    }
    // explosion flash spheres + shock rings
    this.blasts = [];
    for (let i = 0; i < 8; i++) {
      const s = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffc070).multiplyScalar(5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 40), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0c0).multiplyScalar(3), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      s.visible = ring.visible = false; this.scene.add(s, ring);
      this.blasts.push({ s, ring, t: 1, r: 1 });
    }
    // rockets
    this.rockets = [];
    const rGeo = new THREE.CylinderGeometry(0.12, 0.12, 0.7, 8); rGeo.rotateX(Math.PI / 2);
    const rMat = new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.5, roughness: 0.3 });
    const tGeo = new THREE.SphereGeometry(0.2, 8, 6);
    for (let i = 0; i < 10; i++) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(rGeo, rMat));
      const t = new THREE.Mesh(tGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff9a40).multiplyScalar(6) })); t.position.z = -0.4; g.add(t);
      g.visible = false; this.scene.add(g);
      this.rockets.push({ mesh: g, active: false, pos: new THREE.Vector3(), prev: new THREE.Vector3(), vel: new THREE.Vector3(), owner: null, life: 0 });
    }
    this.debris = [];
    this.debrisGeo = new THREE.BoxGeometry(1, 1, 1);
    this.pendingBlasts = [];
  }

  // ================================================================ layout / resize
  setLayout(kind) {
    this.layout = kind;
    const [a, b] = this.views;
    if (kind === 'title') { a.camera = this.menuCam; a.x = 0; a.w = 1; b.active = false; }
    else if (kind === 'split') { a.camera = this.cams[0]; a.x = 0; a.w = 0.5; b.active = true; b.x = 0.5; b.w = 0.5; }
    else { a.camera = this.cams[0]; a.x = 0; a.w = 1; b.active = false; }
    a.active = true;
    $('#divider').classList.toggle('on', kind === 'split');
    this.onResize();
  }
  onResize() {
    const W = innerWidth, H = innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(W, H, false);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(W, H);
    for (const v of this.views) { v.camera.aspect = (v.w * W) / (v.h * H); v.camera.updateProjectionMatrix(); }
    this.hud.layout(this.views, W, H, this.layout);
  }

  // ================================================================ input
  bindInput() {
    this.keys = new Set();
    const codeMap = new Map();
    KEYS.forEach((km, pi) => ACTIONS.forEach((a) => km[a].forEach((code) => {
      if (!codeMap.has(code)) codeMap.set(code, []);
      codeMap.get(code).push([pi, a]);
    })));
    this.codeMap = codeMap;
    addEventListener('keydown', (e) => {
      this.audio.init();
      if (this.audio.ctx && !this.audio._musicTimer) this.audio.startMusic();
      if (codeMap.has(e.code) || e.code === 'Space') e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (this.state === 'title' || this.state === 'result' || this.state === 'paused') { this.menuKey(e.code); return; }
      if (e.code === 'Escape' || e.code === 'KeyP') { if (this.state === 'playing' || this.state === 'countdown') this.pause(); return; }
      if (e.code === 'KeyM') { this.audio.musicOn = !this.audio.musicOn; this.hud.toast(this.audio.musicOn ? '음악 켜짐' : '음악 꺼짐'); return; }
      for (const [pi, a] of codeMap.get(e.code) || []) {
        const idx = this.mode === 'cpu' ? 0 : pi;
        if (a === 'jump') this.inputs[idx].jumpPressed = true;
        if (a === 'dash') this.inputs[idx].dashPressed = true;
        if (a === 'fire') this.inputs[idx].firePressed = true;
      }
    });
    addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    addEventListener('blur', () => { this.keys.clear(); if (this.state === 'playing') this.pause(); });
    addEventListener('pointerdown', () => { this.audio.init(); if (this.audio.ctx && !this.audio._musicTimer) this.audio.startMusic(); });
  }
  readInputs() {
    for (let pi = 0; pi < 2; pi++) {
      if (this.mode === 'cpu' && pi === 1) continue;
      const inp = this.inputs[pi];
      const maps = this.mode === 'cpu' ? KEYS : [KEYS[pi]];
      for (const a of ACTIONS) inp[a] = maps.some((km) => km[a].some((c) => this.keys.has(c)));
    }
  }

  // ================================================================ menus
  setupMenus() {
    this.menus = {};
    for (const id of ['menu-title', 'menu-pause', 'menu-result']) {
      const el = $('#' + id);
      const items = [...el.querySelectorAll('.mi')];
      const m = { el, items, i: 0 };
      items.forEach((it, k) => {
        it.addEventListener('mouseenter', () => { m.i = k; this.refreshMenu(m); });
        it.addEventListener('click', (e) => { m.i = k; this.refreshMenu(m); if (it.dataset.opt) this.changeOpt(it.dataset.opt, e.offsetX < it.clientWidth / 2 ? -1 : 1); else this.menuAction(it.dataset.act); });
      });
      this.menus[id] = m;
      this.refreshMenu(m);
    }
  }
  activeMenu() {
    if (this.state === 'title') return this.menus['menu-title'];
    if (this.state === 'paused') return this.menus['menu-pause'];
    if (this.state === 'result') return this.menus['menu-result'];
    return null;
  }
  refreshMenu(m) {
    m.items.forEach((it, k) => {
      it.classList.toggle('sel', k === m.i);
      if (it.dataset.opt) { const o = OPTS[it.dataset.opt]; it.querySelector('em').textContent = o.label(o.values[o.i]); }
    });
  }
  changeOpt(name, d) {
    const o = OPTS[name];
    o.i = (o.i + d + o.values.length) % o.values.length;
    if (name === 'sound') this.audio.setMuted(!o.values[o.i]);
    this.audio.ui(true);
    Object.values(this.menus).forEach((m) => this.refreshMenu(m));
  }
  menuKey(code) {
    const m = this.activeMenu(); if (!m) return;
    const horiz = m.el.classList.contains('row');
    const up = ['ArrowUp', 'KeyW'].includes(code), down = ['ArrowDown', 'KeyS'].includes(code);
    const left = ['ArrowLeft', 'KeyA'].includes(code), right = ['ArrowRight', 'KeyD'].includes(code);
    const ok = ['Enter', 'Space', 'KeyF', 'NumpadEnter', 'Period'].includes(code);
    const it = m.items[m.i];
    if ((up && !horiz) || (left && horiz)) { m.i = (m.i - 1 + m.items.length) % m.items.length; this.audio.ui(); }
    else if ((down && !horiz) || (right && horiz)) { m.i = (m.i + 1) % m.items.length; this.audio.ui(); }
    else if ((left || right) && it.dataset.opt) this.changeOpt(it.dataset.opt, left ? -1 : 1);
    else if (ok) { if (it.dataset.opt) this.changeOpt(it.dataset.opt, 1); else this.menuAction(it.dataset.act); }
    else if ((code === 'Escape' || code === 'KeyP') && this.state === 'paused') this.menuAction('resume');
    this.refreshMenu(m);
  }
  menuAction(act) {
    this.audio.init(); this.audio.ui(true);
    if (act === 'pvp' || act === 'cpu') { this.mode = act; this.startMatch(); }
    else if (act === 'resume') this.resume();
    else if (act === 'restart') this.startMatch();
    else if (act === 'quit') this.toTitle();
  }
  showScreen(id) {
    for (const s of ['title', 'pause', 'result']) $('#screen-' + s).classList.toggle('hidden', s !== id);
  }

  // ================================================================ match flow
  startMatch() {
    this.killLimit = OPTS.kills.values[OPTS.kills.i];
    this.timeLimit = OPTS.time.values[OPTS.time.i];
    this.cpuLevel = OPTS.cpu.values[OPTS.cpu.i];
    this.matchTime = this.timeLimit; this.overtime = false; this.firstBlood = false;
    this.timeScale = 1; this.slowmoT = 0; this.acc = 0;
    this.clearTransient();
    this.players.forEach((p, i) => {
      p.resetMatchStats();
      p.isBot = this.mode === 'cpu' && i === 1;
      p.name = p.isBot ? 'CPU' : 'P' + (i + 1);
      p.bot = null; p.lastKiller = null;
      const sp = this.level.spawns[i];
      p.spawn(sp, i === 0 ? Math.PI / 2 : -Math.PI / 2);
      p.invuln = 0;
      this.rigs[i].init = false; this.rigs[i].trauma = 0;
      this.inputs[i] = newInput();
    });
    this.pickups.forEach((pk) => { pk.active = true; pk.timer = 0; pk.group.visible = true; });
    this.level.barrels.forEach((b) => { b.pending = false; b.hp = 20; if (!b.alive) { b.mesh.visible = true; this.level.spawnBarrel(b); } this.resetBody(b.body, b.home); });
    this.level.props.forEach((pr) => this.resetBody(pr.body, pr.home));
    this.setLayout(this.mode === 'pvp' ? 'split' : 'single');
    this.hud.startMatch();
    this.showScreen(null);
    $('#hud').classList.remove('hidden');
    this.state = 'countdown'; this.cdT = 3.99; this.lastBeep = 4;
    this.audio.intensity = 0;
    this.renderer.shadowMap.needsUpdate = true;
  }
  resetBody(body, home) {
    if (!body) return;
    body.setTranslation(home, true); body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true); body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  clearTransient() {
    this.rockets.forEach((r) => { r.active = false; r.mesh.visible = false; });
    this.debris.forEach((d) => { this.world.removeRigidBody(d.body); this.scene.remove(d.mesh); });
    this.debris = [];
    this.pendingBlasts = [];
    this.tracers.forEach((t) => { t.mesh.visible = false; t.t = 1; });
  }
  pause() {
    this.state = 'paused'; this.showScreen('pause');
    this.menus['menu-pause'].i = 0; this.refreshMenu(this.menus['menu-pause']);
    this.audio.ui();
  }
  resume() { this.state = this.cdT > 0 ? 'countdown' : 'playing'; this.showScreen(null); this.last = performance.now(); }
  toTitle() {
    this.state = 'title';
    this.players.forEach((p) => p.hide());
    this.clearTransient();
    this.setLayout('title');
    $('#hud').classList.add('hidden');
    this.showScreen('title');
    this.audio.intensity = 0;
  }
  endMatch(winner) {
    if (this.state === 'ending' || this.state === 'result') return;
    this.state = 'ending'; this.endT = 2.4; this.winner = winner;
    this.slowmoT = 2.0;
    this.hud.centerMsg(winner ? `${winner.name} 승리!` : '무승부', winner ? winner.colorHex : '#fff', 2.2);
    this.audio.win();
  }
  showResult() {
    this.state = 'result';
    const w = this.winner;
    const el = $('#winner');
    el.textContent = w ? `${w.name} WINS!` : 'DRAW';
    el.style.color = w ? w.colorHex : '#fff';
    const [a, b] = this.players;
    const row = (k, fa, fb, higherBetter = true) => {
      const va = fa(a), vb = fb ? fb(b) : fa(b);
      const na = parseFloat(va), nb = parseFloat(vb);
      const ba = higherBetter ? na > nb : na < nb, bb = higherBetter ? nb > na : nb < na;
      return `<tr><td class="v ${ba ? 'best' : ''}">${va}</td><td class="k">${k}</td><td class="v ${bb ? 'best' : ''}">${vb}</td></tr>`;
    };
    const acc = (p) => (p.shots ? Math.round((p.hits / p.shots) * 100) : 0) + '%';
    $('#stats').innerHTML = `<tr><th style="color:${a.colorHex}">${a.name}</th><th></th><th style="color:${b.colorHex}">${b.name}</th></tr>` +
      row('킬', (p) => p.kills) + row('데스', (p) => p.deaths, null, false) + row('명중률', acc) +
      row('입힌 피해', (p) => Math.round(p.dmgDealt)) + row('최다 연속 킬', (p) => p.bestStreak);
    this.showScreen('result');
    this.menus['menu-result'].i = 0; this.refreshMenu(this.menus['menu-result']);
    $('#hud').classList.add('hidden');
  }

  // ================================================================ main loop
  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    const dtReal = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.time += dtReal;

    // slow motion (final kill)
    if (this.slowmoT > 0) { this.slowmoT -= dtReal; this.timeScale = 0.28; } else this.timeScale = 1;
    if (this.hitstop > 0) { this.hitstop -= dtReal; this.timeScale = 0.06; }
    const dt = dtReal * this.timeScale;

    const sim = this.state === 'playing' || this.state === 'countdown' || this.state === 'ending';
    if (sim) {
      this.readInputs();
      if (this.state === 'countdown') this.updateCountdown(dtReal);
      this.acc += dt;
      let n = 0;
      while (this.acc >= STEP && n < 5) { this.fixedUpdate(STEP); this.acc -= STEP; n++; }
      if (n === 5) this.acc = 0;
      if (this.state === 'ending') { this.endT -= dtReal; if (this.endT <= 0) this.showResult(); }
    }
    const alpha = sim ? this.acc / STEP : 1;
    const vdt = this.state === 'paused' ? 0 : dt;

    for (const p of this.players) p.animate(vdt, alpha);
    this.updateVisuals(vdt, dtReal);
    this.updateCameras(this.state === 'paused' ? 0 : dtReal);
    if (this.state !== 'title') this.hud.update(dtReal);

    // render
    const H = innerHeight * this.pixelRatio;
    const cam = this.views[0].camera;
    this.particles.setScale((H * 0.5) / Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
    this.renderer.shadowMap.needsUpdate = true;
    this.composer.render();

    // adaptive resolution for stable frame times
    this.fpsAcc += dtReal; this.fpsN++;
    if (this.fpsAcc > 1) {
      const fps = this.fpsN / this.fpsAcc;
      $('#fps').textContent = `${fps.toFixed(0)} fps · ${this.pixelRatio.toFixed(2)}x`;
      if (fps < 48 && this.pixelRatio > 0.7) { this.slowFrames++; if (this.slowFrames >= 2) { this.pixelRatio = Math.max(0.7, this.pixelRatio - 0.15); this.onResize(); this.slowFrames = 0; } }
      else if (fps > 58 && this.pixelRatio < Math.min(devicePixelRatio, 1.5) - 0.01) { this.slowFrames--; if (this.slowFrames <= -5) { this.pixelRatio = Math.min(Math.min(devicePixelRatio, 1.5), this.pixelRatio + 0.1); this.onResize(); this.slowFrames = 0; } }
      else this.slowFrames = 0;
      this.fpsAcc = 0; this.fpsN = 0;
    }
  }

  updateCountdown(dt) {
    this.cdT -= dt;
    const n = Math.ceil(this.cdT - 1);
    if (n < this.lastBeep && n >= 0) {
      this.lastBeep = n;
      if (n > 0) { this.hud.centerMsg(String(n), '#fff', 0.9); this.audio.beep(false); }
      else { this.hud.centerMsg('FIGHT!', '#ffd93d', 1.0); this.audio.beep(true); }
    }
    if (this.cdT <= 1) { this.state = 'playing'; this.cdT = 0; }
  }

  // ================================================================ simulation
  fixedUpdate(dt) {
    const playing = this.state === 'playing' || this.state === 'ending';
    if (this.state === 'playing' && this.timeLimit > 0) {
      const before = this.matchTime;
      this.matchTime = Math.max(0, this.matchTime - dt);
      if (before > 10 && this.matchTime <= 10) this.hud.toast('10초 남음!');
      if (this.matchTime <= 0 && !this.overtime) {
        const [a, b] = this.players;
        if (a.kills !== b.kills) this.endMatch(a.kills > b.kills ? a : b);
        else { this.overtime = true; this.hud.centerMsg('연장전!', '#ff6060', 1.6); this.hud.toast('다음 킬이 승리합니다'); this.audio.beep(true); }
      }
    }
    for (let i = 0; i < 2; i++) {
      const p = this.players[i];
      this.updateAim(p);
      if (p.isBot) this.botThink(p, this.inputs[i], dt);
      if (playing) p.step(dt, this.inputs[i], this.events);
      else { this.inputs[i].jumpPressed = this.inputs[i].dashPressed = false; p.prevPos.copy(p.pos); p.prevYaw = p.yaw;
        // allow aiming during countdown
        const inp = this.inputs[i]; p.yaw += ((inp.left ? 1 : 0) - (inp.right ? 1 : 0)) * TUNE.turnMax * 0.5 * dt; }
    }
    this.world.step();

    for (let i = 0; i < 2; i++) {
      const p = this.players[i], inp = this.inputs[i];
      if (!p.alive) {
        p.respawnT -= dt;
        if (p.respawnT <= 0 && this.state === 'playing') this.respawn(p);
        continue;
      }
      if (p.fallDeath) { this.kill(p, null, 'fall'); continue; }
      p.fireCd -= dt;
      p.sinceShot = (p.sinceShot || 0) + dt;
      // heat cooling
      if (p.overheated) { p.heat -= dt * 0.75; if (p.heat <= 0) { p.heat = 0; p.overheated = false; } }
      else if (p.sinceShot > 0.22) p.heat = Math.max(0, p.heat - dt * 0.6);
      if (playing && inp.fire) this.tryFire(p, inp);
      inp.firePressed = false;
      p.padCd = Math.max(0, (p.padCd || 0) - dt);
      this.checkPads(p);
      this.checkPickups(p);
      if (p.inWater && Math.hypot(p.vel.x, p.vel.z) > 2 && Math.random() < 0.3) {
        this.particles.burst(_v1.set(p.pos.x, p.pos.y - 0.9, p.pos.z), { count: 2, color: 0xbff4ff, glow: false, speed: 2, up: 3, life: [0.3, 0.6], size: [0.3, 0.1], grav: 12 });
      }
    }
    this.updateRockets(dt);
    for (let i = this.pendingBlasts.length - 1; i >= 0; i--) {
      const b = this.pendingBlasts[i];
      b.t -= dt;
      if (b.t <= 0) { this.pendingBlasts.splice(i, 1); this.explodeBarrel(b.e); }
    }
    for (const b of this.level.barrels) if (!b.alive) { b.respawn -= dt; if (b.respawn <= 0) { this.level.spawnBarrel(b); this.particles.sparkle(_v1.set(b.home.x, b.home.y, b.home.z), 0xffc23a); } }
    for (const pk of this.pickups) if (!pk.active) { pk.timer -= dt; if (pk.timer <= 0) { pk.active = true; pk.group.visible = true; this.particles.burst(_v1.copy(pk.pos).setY(pk.pos.y + 1), { count: 20, color: pk.def.color, intensity: 3, speed: 4, life: [0.3, 0.7], size: [0.3, 0.05] }); } }
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i]; d.life -= dt;
      if (d.life <= 0) { this.world.removeRigidBody(d.body); this.scene.remove(d.mesh); this.debris.splice(i, 1); }
    }
    this.processEvents();
  }

  processEvents() {
    for (const e of this.events) {
      const p = e.p, pan = this.panFor(p);
      const feet = _v1.set(p.pos.x, p.pos.y - 0.9, p.pos.z);
      if (e.type === 'jump') { this.audio.jump(pan); this.particles.dust(feet, p.inWater ? 0xbff4ff : 0xe8dcc0, 6, 2); }
      else if (e.type === 'land') {
        const v = Math.min(1.5, e.v / 15);
        p.anim.squash = 0.12 + v * 0.22;
        this.audio.land(pan, v);
        this.particles.dust(feet, p.inWater ? 0xbff4ff : 0xe8dcc0, 6 + (v * 10) | 0, 2 + v * 3);
        if (e.v > 18) this.rigs[p.idx].trauma = Math.min(1, this.rigs[p.idx].trauma + 0.25);
      } else if (e.type === 'dash') {
        this.audio.dash(pan);
        this.rigs[p.idx].punch = 1;
        this.particles.burst(_v2.copy(p.pos), { count: 14, color: p.accent, intensity: 3, speed: 4, life: [0.2, 0.4], size: [0.4, 0.05], drag: 4 });
      }
    }
    this.events.length = 0;
  }

  panFor(p) { return this.mode === 'pvp' ? (p.idx === 0 ? -0.45 : 0.45) : 0; }
  other(p) { return this.players[1 - p.idx]; }

  // ---------------------------------------------------------------- aim assist
  updateAim(p) {
    if (!p.aim) p.aim = { origin: new THREE.Vector3(), dir: new THREE.Vector3(), locked: false, target: null };
    const a = p.aim;
    a.origin.set(p.pos.x, p.pos.y + 0.4, p.pos.z);
    p.forward(a.dir);
    a.locked = false; a.target = null; p.aimFriction = false;
    const e = this.other(p);
    if (!p.alive || !e.alive) return;
    const to = _v1.set(e.pos.x - a.origin.x, e.pos.y + 0.15 - a.origin.y, e.pos.z - a.origin.z);
    const dist = to.length();
    if (dist > 80) return;
    const hAng = Math.abs(wrapAngle(Math.atan2(to.x, to.z) - p.yaw));
    const cone = 0.12 + Math.atan(1.2 / dist);
    if (hAng > cone + 0.12) return;
    const dir = _v2.copy(to).divideScalar(dist);
    const hit = this.world.castRay(new RAPIER.Ray(a.origin, dir), dist + 1, true, undefined, undefined, undefined, p.body);
    const ent = hit && this.colliderMap.get(hit.collider.handle);
    if (!ent || ent.player !== e) return;
    a.target = e;
    p.aimFriction = hAng < cone + 0.05;
    const lockCone = 0.05 + Math.atan(0.7 / dist) * (p.isBot ? [0.6, 0.9, 1.1][this.cpuLevel] : 1);
    if (hAng < lockCone) { a.dir.copy(dir); a.locked = true; }
    else { const pitch = Math.atan2(to.y, Math.hypot(to.x, to.z)); a.dir.set(Math.sin(p.yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(p.yaw) * Math.cos(pitch)); }
  }

  // ---------------------------------------------------------------- weapons
  tryFire(p, inp) {
    if (p.fireCd > 0) return;
    if (p.rockets > 0) { this.fireRocket(p); return; }
    if (p.overheated) { if (inp.firePressed) this.audio.empty(this.panFor(p)); return; }
    const od = p.overdrive > 0;
    p.fireCd = od ? 0.07 : 0.115;
    p.sinceShot = 0;
    if (!od) { p.heat += 0.068; if (p.heat >= 1) { p.heat = 1; p.overheated = true; this.audio.overheat(this.panFor(p)); this.hud.callout(p, '과열!', 0.8); } }
    p.shots++;
    const spread = (p.isBot ? [0.05, 0.03, 0.018][this.cpuLevel] : 0.016) * (od ? 0.6 : 1);
    const dir = _v3.copy(p.aim.dir);
    dir.x += rnd(-spread, spread); dir.y += rnd(-spread, spread) * 0.7; dir.z += rnd(-spread, spread); dir.normalize();
    const origin = p.aim.origin;
    const hit = this.world.castRayAndGetNormal(new RAPIER.Ray(origin, dir), 160, true, undefined, undefined, undefined, p.body);
    const end = _v1.copy(origin).addScaledVector(dir, hit ? hit.toi : 160);
    const muzzle = p.muzzle.getWorldPosition(_v2);
    this.spawnTracer(muzzle, end, od ? 0xffe066 : p.accent, od ? 0.09 : 0.07);
    this.particles.muzzle(muzzle, dir, od ? 0xffe066 : p.accent);
    this.flashLight(muzzle, p.accent, 3, 0.06);
    p.anim.recoil = 1;
    this.rigs[p.idx].trauma = Math.min(0.35, this.rigs[p.idx].trauma + 0.05);
    this.audio.shoot(this.panFor(p), od);
    if (!hit) return;
    const ent = this.colliderMap.get(hit.collider.handle);
    const n = hit.normal;
    const nrm = _n.set(n.x, n.y, n.z);
    if (ent && ent.type === 'player') {
      const v = ent.player;
      const head = end.y > v.pos.y + 0.48;
      const dmg = (od ? 11 : 9) * (head ? 1.6 : 1);
      p.hits++;
      this.damage(v, dmg, p, end, head ? 'head' : 'blaster', dir);
      this.particles.sparks(end, nrm, v.accent, 8);
    } else {
      this.particles.sparks(end, nrm, od ? 0xffe066 : p.accent, 5);
      const surf = ent ? ent.surface : 'stone';
      const dustC = { grass: 0x9fd36e, wood: 0xc99a6a, leaf: 0x6fcf6a, metal: 0xd0d8e0, stone: 0xd8cbb8 }[surf] || 0xd8cbb8;
      this.particles.dust(end, dustC, 3, 1.5);
      if (Math.random() < 0.3) this.audio.impact(this.panFor(p));
      if (ent && ent.type === 'prop') ent.body.applyImpulseAtPoint({ x: dir.x * 2.2, y: dir.y * 2.2 + 0.6, z: dir.z * 2.2 }, end, true);
      if (ent && ent.type === 'barrel' && ent.alive) {
        ent.body.applyImpulseAtPoint({ x: dir.x * 1.5, y: 0.6, z: dir.z * 1.5 }, end, true);
        ent.hp -= 9; ent.lastHitBy = p;
        this.particles.burst(end, { count: 4, color: 0xffa030, intensity: 4, speed: 3, life: [0.2, 0.4], size: [0.3, 0.05] });
        if (ent.hp <= 0 && !ent.pending) { ent.pending = true; this.pendingBlasts.push({ e: ent, t: 0.08 }); }
      }
    }
  }

  fireRocket(p) {
    const r = this.rockets.find((x) => !x.active); if (!r) return;
    p.rockets--; p.fireCd = 0.75; p.shots++;
    const muzzle = p.muzzle.getWorldPosition(_v2);
    r.active = true; r.owner = p; r.life = 3.5;
    r.pos.copy(p.aim.origin).addScaledVector(p.aim.dir, 0.6); r.prev.copy(r.pos);
    r.vel.copy(p.aim.dir).multiplyScalar(40);
    r.mesh.visible = true; r.mesh.position.copy(muzzle);
    this.particles.burst(muzzle, { count: 12, color: 0xff9a40, intensity: 4, speed: 5, dir: p.aim.dir, spread: 0.5, life: [0.1, 0.25], size: [0.6, 0.1] });
    this.flashLight(muzzle, 0xff9a40, 6, 0.1);
    p.anim.recoil = 1.4;
    p.knock.addScaledVector(_v1.copy(p.aim.dir).setY(0), -4);
    this.rigs[p.idx].trauma = Math.min(1, this.rigs[p.idx].trauma + 0.3);
    this.audio.rocket(this.panFor(p));
  }

  updateRockets(dt) {
    for (const r of this.rockets) {
      if (!r.active) continue;
      r.life -= dt;
      r.prev.copy(r.pos);
      const len = r.vel.length() * dt;
      const dir = _v1.copy(r.vel).normalize();
      const hit = this.world.castRay(new RAPIER.Ray(r.pos, dir), len, true, undefined, undefined, undefined, r.owner.body);
      if (hit || r.life <= 0) {
        const at = hit ? _v2.copy(r.pos).addScaledVector(dir, Math.max(0, hit.toi - 0.15)) : _v2.copy(r.pos);
        r.active = false; r.mesh.visible = false;
        this.explode(at.clone(), 5.5, 75, r.owner, 'rocket');
        continue;
      }
      r.pos.addScaledVector(dir, len);
    }
  }

  explode(pos, radius, maxDmg, owner, cause) {
    this.particles.explosion(pos, radius / 5.5);
    const b = this.blasts.find((x) => x.t >= 1) || this.blasts[0];
    b.t = 0; b.r = radius; b.s.position.copy(pos); b.ring.position.copy(pos);
    b.ring.position.y = this.level.heightAt(pos.x, pos.z) + 0.15;
    if (pos.y - b.ring.position.y > 3) b.ring.position.y = pos.y;
    b.s.visible = b.ring.visible = true;
    this.flashLight(pos, 0xff8a3a, 30, 0.35);
    // audio by nearest listener
    let dmin = 1e9;
    for (const p of this.players) dmin = Math.min(dmin, p.alive ? p.pos.distanceTo(pos) : 30);
    this.audio.explosion(Math.max(0.35, 1 - dmin / 60), 0);
    // camera shake for everyone
    this.players.forEach((p, i) => { const d = p.pos.distanceTo(pos); this.rigs[i].trauma = Math.min(1, this.rigs[i].trauma + Math.max(0, 1 - d / 28) * 0.9); });
    // damage + knockback
    for (const p of this.players) {
      if (!p.alive) continue;
      const c = _v1.set(p.pos.x, p.pos.y + 0.2, p.pos.z);
      const d = c.distanceTo(pos);
      if (d > radius) continue;
      const f = 1 - d / radius;
      let dmg = maxDmg * (0.3 + 0.7 * f);
      if (p === owner) dmg *= 0.45;
      const push = _v2.copy(c).sub(pos); push.y = Math.max(0.3, push.y); push.normalize();
      p.knock.x += push.x * 16 * f; p.knock.z += push.z * 16 * f;
      p.vel.y = Math.max(p.vel.y, 7 + 9 * f);
      p.grounded = false;
      this.damage(p, dmg, owner, pos, cause, push);
    }
    // physics props
    for (const e of [...this.level.props, ...this.level.barrels]) {
      if (!e.body || (e.type === 'barrel' && !e.alive)) continue;
      const t = e.body.translation();
      const d = Math.hypot(t.x - pos.x, t.y - pos.y, t.z - pos.z);
      if (d > radius * 1.4) continue;
      const f = 1 - d / (radius * 1.4);
      const k = 9 * f / Math.max(d, 0.5);
      e.body.applyImpulse({ x: (t.x - pos.x) * k, y: 4 * f + 2, z: (t.z - pos.z) * k }, true);
      e.body.applyTorqueImpulse({ x: rnd(-1, 1) * f, y: rnd(-1, 1) * f, z: rnd(-1, 1) * f }, true);
      if (e.type === 'barrel' && !e.pending) { e.lastHitBy = owner; e.pending = true; this.pendingBlasts.push({ e, t: 0.15 + Math.random() * 0.1 }); }
    }
  }

  explodeBarrel(e) {
    if (!e.alive) return;
    const t = e.body.translation();
    const pos = new THREE.Vector3(t.x, t.y, t.z);
    this.colliderMap.delete(e.collider.handle);
    this.world.removeRigidBody(e.body);
    e.body = null; e.alive = false; e.pending = false; e.mesh.visible = false; e.respawn = 20;
    this.explode(pos, 6.5, 85, e.lastHitBy, 'barrel');
  }

  // ---------------------------------------------------------------- damage / death
  damage(v, amount, attacker, at, cause, dir) {
    if (!v.alive || v.invuln > 0 || this.state === 'result') return;
    if (this.state === 'ending' && v.hp > 0 && this.winner) { /* keep feedback, no more kills */ }
    amount = Math.round(amount);
    v.hp -= amount;
    v.anim.hitFlash = 1;
    v.lastHurtT = this.time;
    if (attacker && attacker !== v) v.lastAttacker = attacker;
    const vr = this.rigs[v.idx];
    vr.trauma = Math.min(1, vr.trauma + 0.12 + amount / 120);
    this.audio.hurt(this.panFor(v));
    this.hud.damageTaken(v, attacker && attacker !== v ? attacker.pos : at, amount);
    if (attacker && attacker !== v) {
      attacker.dmgDealt += amount;
      const head = cause === 'head';
      const killing = v.hp <= 0;
      this.hud.hitMarker(attacker, head, killing);
      this.hud.damageNumber(attacker, at, amount, head);
      this.audio.hit(this.panFor(attacker), head);
    } else if (attacker === v) this.hud.damageNumber(v, at, amount, false, true);
    if (v.hp <= 0) this.kill(v, attacker && attacker !== v ? attacker : null, cause);
  }

  kill(v, killer, cause) {
    if (!v.alive) return;
    v.hp = 0;
    const deathPos = v.pos.clone();
    v.deathPos = deathPos;
    v.deaths++; v.streak = 0; v.respawnT = 3;
    v.killedBy = killer;
    const opp = this.other(v);
    const credit = killer || opp; // self-kills/falls award the opponent
    if (this.state === 'playing' || this.state === 'countdown') {
      credit.kills++;
      this.hud.scoreBump(credit.idx);
    }
    if (killer) {
      killer.streak++; killer.bestStreak = Math.max(killer.bestStreak, killer.streak);
      this.audio.kill(this.panFor(killer));
      let msg = null;
      if (!this.firstBlood) msg = '퍼스트 블러드!';
      else if (killer.lastKiller === v) msg = '복수 성공!';
      else if (cause === 'head') msg = '헤드샷!';
      else if (killer.streak === 3) msg = '도미네이팅!';
      else if (killer.streak >= 5) msg = '언스토퍼블!';
      else if (cause === 'barrel') msg = '쾅!';
      if (msg) this.hud.callout(killer, msg, 1.4);
      killer.lastKiller = null;
    }
    this.firstBlood = true;
    v.lastKiller = killer;
    this.hud.feed(killer, v, cause);
    // death FX
    this.audio.death(this.panFor(v));
    this.particles.explosion(deathPos, 0.6);
    this.particles.burst(deathPos, { count: 40, color: v.accent, intensity: 5, speed: 10, up: 3, life: [0.4, 0.9], size: [0.5, 0.05], grav: 10 });
    this.flashLight(deathPos, v.accent, 20, 0.3);
    this.spawnDebris(v, deathPos);
    this.hitstop = 0.07;
    v.hide();
    this.rigs[v.idx].trauma = 0.8;
    // match end checks
    if (this.state === 'playing') {
      if (credit.kills >= this.killLimit || this.overtime) this.endMatch(credit);
      else {
        const top = Math.max(this.players[0].kills, this.players[1].kills);
        this.audio.intensity = top >= this.killLimit - 2 ? 2 : top >= this.killLimit / 2 ? 1 : 0;
        if (credit.kills === this.killLimit - 1) this.hud.toast(`${credit.name} 매치 포인트!`);
      }
    }
  }

  spawnDebris(v, at) {
    const mats = [v.mats.main, v.mats.white, v.mats.dark, v.mats.glow];
    for (let i = 0; i < 9; i++) {
      const s = rnd(0.18, 0.38);
      const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(at.x + rnd(-0.4, 0.4), at.y + rnd(-0.3, 0.8), at.z + rnd(-0.4, 0.4))
        .setLinvel(rnd(-7, 7), rnd(5, 12), rnd(-7, 7)).setAngvel({ x: rnd(-10, 10), y: rnd(-10, 10), z: rnd(-10, 10) }));
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(s / 2, s / 2, s / 2).setDensity(1).setRestitution(0.35).setCollisionGroups(0x00020001 | 0), body);
      const mesh = new THREE.Mesh(this.debrisGeo, mats[i % mats.length]);
      mesh.scale.setScalar(s); mesh.castShadow = true;
      this.scene.add(mesh);
      this.debris.push({ body, mesh, life: 3.5 + Math.random(), s });
    }
  }

  respawn(p) {
    const e = this.other(p);
    let best = null, bestScore = -1;
    for (const s of this.level.spawns) {
      const d = e.alive ? Math.hypot(s.x - e.pos.x, s.z - e.pos.z) : 30 + Math.random() * 10;
      const score = d + Math.random() * 6;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    p.spawn(best, Math.atan2(-best.x, -best.z));
    this.rigs[p.idx].init = false;
    this.audio.respawn(this.panFor(p));
    this.particles.burst(_v1.set(best.x, best.y, best.z), { count: 30, color: p.accent, intensity: 4, speed: 6, up: 2, life: [0.3, 0.7], size: [0.5, 0.05] });
  }

  checkPads(p) {
    if (p.padCd > 0) return;
    for (const pad of this.level.pads) {
      if (Math.hypot(p.pos.x - pad.x, p.pos.z - pad.z) < 1.7 && p.pos.y - 0.95 < pad.y + 0.5 && p.pos.y - 0.95 > pad.y - 0.6) {
        p.vel.y = 19.5; p.grounded = false; p.coyoteT = 0;
        const f = p.forward(_v1);
        const hs = Math.hypot(p.vel.x, p.vel.z);
        p.knock.addScaledVector(f, 5 + hs * 0.3);
        p.padCd = 0.6;
        p.anim.squash = -0.35;
        pad.cd = 1;
        this.audio.pad(this.panFor(p));
        this.rigs[p.idx].punch = 1.3;
        this.particles.burst(_v1.set(pad.x, pad.y + 0.3, pad.z), { count: 30, color: 0x5ff6ff, intensity: 4, speed: 5, up: 8, life: [0.3, 0.7], size: [0.4, 0.05], grav: 6 });
        return;
      }
    }
  }

  checkPickups(p) {
    for (const pk of this.pickups) {
      if (!pk.active) continue;
      const dx = p.pos.x - pk.x, dz = p.pos.z - pk.z, dy = p.pos.y - (pk.y + 1);
      if (dx * dx + dz * dz > 1.8 || Math.abs(dy) > 1.6) continue;
      if (pk.kind === 'health') { if (p.hp >= 100) continue; p.hp = Math.min(100, p.hp + 50); }
      else if (pk.kind === 'rocket') p.rockets = 4;
      else if (pk.kind === 'overdrive') { p.overdrive = 9; p.heat = 0; p.overheated = false; }
      pk.active = false; pk.timer = pk.def.respawn; pk.group.visible = false;
      this.audio.pickup(this.panFor(p), pk.kind);
      this.hud.callout(p, pk.def.label, 1.1);
      this.particles.burst(_v1.set(pk.x, pk.y + 1, pk.z), { count: 30, color: pk.def.color, intensity: 4, speed: 6, life: [0.3, 0.6], size: [0.4, 0.05] });
      this.rigs[p.idx].punch = 0.6;
    }
  }

  // ---------------------------------------------------------------- CPU opponent
  botThink(p, inp, dt) {
    for (const a of ACTIONS) inp[a] = false;
    if (!p.alive) return;
    const L = this.cpuLevel;
    const b = (p.bot ||= { strafe: 1, strafeT: 0, stuckT: 0, unstuckT: 0, last: p.pos.clone(), checkT: 0, react: 0, cooling: false, goal: new THREE.Vector3(), goalT: 0, jumpT: 0 });
    const e = this.other(p);
    b.goalT -= dt; b.strafeT -= dt; b.checkT -= dt; b.unstuckT -= dt; b.jumpT -= dt;

    // choose goal
    let engage = false;
    if (b.goalT <= 0) {
      b.goalT = 0.4;
      let target = null;
      const avail = (k) => this.pickups.filter((x) => x.active && x.kind === k).sort((u, v) => p.pos.distanceTo(u.pos) - p.pos.distanceTo(v.pos))[0];
      if (p.hp < 50) target = avail('health');
      if (!target && p.rockets === 0) { const r = avail('rocket') || avail('overdrive'); if (r && p.pos.distanceTo(r.pos) < 22) target = r; }
      b.pickup = target;
      if (target) b.goal.copy(target.pos);
      else if (e.alive) b.goal.copy(e.pos);
      else b.goal.set(0, 3, 0);
    }
    // line of sight check (independent of facing) a few times per second
    b.losT = (b.losT || 0) - dt;
    if (b.losT <= 0) {
      b.losT = 0.15; b.los = false;
      if (e.alive) {
        const o = _v1.set(p.pos.x, p.pos.y + 0.4, p.pos.z), to = _v2.set(e.pos.x - o.x, e.pos.y - o.y, e.pos.z - o.z);
        const d = to.length();
        if (d < [32, 40, 50][L]) {
          const hit = this.world.castRay(new RAPIER.Ray(o, to.divideScalar(d)), d + 0.5, true, undefined, undefined, undefined, p.body);
          const ent = hit && this.colliderMap.get(hit.collider.handle);
          b.los = !!(ent && ent.player === e);
        }
      }
    }
    if ((b.los || p.aim.target === e) && !(b.pickup && p.hp < 35)) engage = true;
    const goal = engage ? e.pos : b.goal;
    const dx = goal.x - p.pos.x, dz = goal.z - p.pos.z, dist = Math.hypot(dx, dz);
    const want = Math.atan2(dx, dz);
    const diff = wrapAngle(want - p.yaw);
    const dead = engage ? 0.03 : 0.12;
    if (diff > dead) inp.left = true; else if (diff < -dead) inp.right = true;

    if (engage) {
      const pref = p.rockets > 0 ? 14 : [12, 11, 10][L];
      if (dist > pref + 4) inp.fwd = true; else if (dist < pref - 5) inp.back = true;
      if (b.strafeT <= 0) { b.strafe = Math.random() < 0.5 ? -1 : 1; b.strafeT = rnd(0.5, 1.6); }
      if (L > 0) { if (b.strafe > 0) inp.strafeR = true; else inp.strafeL = true; }
      // firing with reaction delay + heat discipline
      if (p.aim.locked) b.react += dt; else b.react = Math.max(0, b.react - dt * 2);
      if (p.heat > 0.86) b.cooling = true;
      if (p.heat < [0.5, 0.35, 0.2][L]) b.cooling = false;
      b.pauseT = (b.pauseT || 0) - dt;
      if (b.react > [0.45, 0.25, 0.12][L] && !b.cooling && !p.overheated && b.pauseT <= 0) {
        inp.fire = true;
        if (p.fireCd <= 0) { b.burst = (b.burst || 0) + 1; if (b.burst >= [4, 6, 9][L]) { b.burst = 0; b.pauseT = [0.7, 0.45, 0.25][L]; } }
      }
      if (p.rockets > 0 && p.aim.locked && b.react > 0.3) inp.fire = true;
      if (L > 0 && b.jumpT <= 0 && Math.random() < dt * [0.2, 0.6, 1.0][L]) { inp.jumpPressed = true; inp.jump = true; b.jumpT = 0.8; }
      if (L > 0 && this.time - p.lastHurtT < 0.2 && p.dashCd <= 0 && Math.random() < dt * 6) inp.dashPressed = true;
    } else {
      b.react = 0;
      if (Math.abs(diff) < 1.1) inp.fwd = true;
      if (b.pickup && dist < 1.0) inp.fwd = false;
      // obstacle probe
      const f = p.forward(_v1);
      const o = { x: p.pos.x, y: p.pos.y - 0.45, z: p.pos.z };
      const hit = this.world.castRay(new RAPIER.Ray(o, f), 1.6, true, undefined, undefined, undefined, undefined, this.staticOnly);
      if (hit && p.grounded && b.jumpT <= 0) { inp.jumpPressed = true; inp.jump = true; b.jumpT = 0.6; }
      if (p.heat > 0.5) b.cooling = true;
    }
    // stuck recovery
    if (b.checkT <= 0) {
      b.checkT = 0.8;
      if ((inp.fwd || inp.back) && p.pos.distanceTo(b.last) < 0.8) { b.unstuckT = 0.8; b.strafe = Math.random() < 0.5 ? -1 : 1; }
      b.last.copy(p.pos);
    }
    if (b.unstuckT > 0) { inp.fwd = false; inp.back = true; if (b.strafe > 0) inp.strafeR = true; else inp.strafeL = true; if (b.unstuckT < 0.5) { inp.back = false; inp.fwd = true; } if (b.jumpT <= 0) { inp.jumpPressed = true; inp.jump = true; b.jumpT = 0.7; } }
  }

  // ================================================================ visual-only updates
  spawnTracer(a, b, color, w = 0.07) {
    const t = this.tracers.find((x) => x.t >= x.life) || this.tracers[0];
    const len = a.distanceTo(b);
    t.mesh.position.copy(a); t.mesh.lookAt(b);
    t.mesh.scale.set(w, w, len);
    t.mesh.material.color.set(color).multiplyScalar(5);
    t.mesh.material.opacity = 1; t.mesh.visible = true; t.t = 0; t.w = w;
  }
  flashLight(pos, color, intensity, dur) {
    const pick = this.flashLights.find((x) => x.t >= 1) || this.flashLights.reduce((m, x) => (x.t > m.t ? x : m));
    pick.light.position.copy(pos); pick.light.color.set(color); pick.max = intensity; pick.t = 0; pick.dur = dur;
  }

  updateVisuals(dt, dtReal) {
    const T = this.time;
    this.particles.update(dt);
    for (const t of this.tracers) {
      if (t.t >= t.life) continue;
      t.t += dt;
      const k = Math.max(0, 1 - t.t / t.life);
      t.mesh.material.opacity = k; t.mesh.scale.x = t.mesh.scale.y = t.w * (0.4 + k * 0.6);
      if (t.t >= t.life) t.mesh.visible = false;
    }
    for (const b of this.blasts) {
      if (b.t >= 1) continue;
      b.t += dt / 0.45;
      const k = Math.min(1, b.t);
      b.s.scale.setScalar(b.r * (0.3 + Math.pow(k, 0.4) * 0.8));
      b.s.material.opacity = Math.max(0, 1 - k * 1.6);
      b.ring.scale.setScalar(b.r * (0.2 + k * 1.6));
      b.ring.material.opacity = Math.max(0, 1 - k);
      if (b.t >= 1) b.s.visible = b.ring.visible = false;
    }
    for (const f of this.flashLights) {
      if (f.t >= 1) { f.light.intensity = 0; continue; }
      f.t += dt / f.dur;
      f.light.intensity = f.max * Math.max(0, 1 - f.t) * 12;
    }
    for (const r of this.rockets) {
      if (!r.active) continue;
      r.mesh.position.copy(r.pos); r.mesh.lookAt(_v1.copy(r.pos).add(r.vel));
      this.particles.trail(r.pos, 0xff9a40, 0.6);
      if (Math.random() < 0.6) this.particles.smoke(r.pos, 0.35);
    }
    for (const d of this.debris) {
      const t = d.body.translation(), q = d.body.rotation();
      d.mesh.position.set(t.x, t.y, t.z); d.mesh.quaternion.set(q.x, q.y, q.z, q.w);
      d.mesh.scale.setScalar(d.s * Math.min(1, d.life * 2));
    }
    for (const e of this.level.props) {
      const t = e.body.translation(), q = e.body.rotation();
      e.mesh.position.set(t.x, t.y, t.z); e.mesh.quaternion.set(q.x, q.y, q.z, q.w);
      if (t.y < -30) this.resetBody(e.body, e.home);
    }
    for (const e of this.level.barrels) {
      if (!e.alive) continue;
      const t = e.body.translation(), q = e.body.rotation();
      e.mesh.position.set(t.x, t.y, t.z); e.mesh.quaternion.set(q.x, q.y, q.z, q.w);
      if (e.hp < 20 && Math.random() < 0.3) this.particles.trail(_v1.set(t.x, t.y + 0.6, t.z), 0xff6a20, 0.35);
      if (t.y < -30) this.resetBody(e.body, e.home);
    }
    for (const pk of this.pickups) {
      if (!pk.active) continue;
      pk.item.position.y = 1.1 + Math.sin(T * 2.5 + pk.x) * 0.15;
      pk.item.rotation.y += dt * 2;
      pk.ring.scale.setScalar(1 + Math.sin(T * 4) * 0.08);
      if (Math.random() < dt * 6) this.particles.sparkle(_v1.copy(pk.pos).setY(pk.y + 0.6), pk.def.color);
    }
    for (const pad of this.level.pads) {
      pad.cd = Math.max(0, pad.cd - dt * 2);
      const s = (T * 1.2) % 1;
      pad.ring2.scale.setScalar(0.4 + s * 0.9);
      pad.ring.position.y = 0.3 + pad.cd * 0.4;
      if (Math.random() < dt * 8) this.particles.sparkle(_v1.set(pad.x, pad.y + 0.2, pad.z), 0x5ff6ff);
    }
    const cr = this.level.crystal;
    cr.rotation.y += dtReal * 0.6; cr.position.y = 10 + Math.sin(T * 0.8) * 0.5;
    for (const c of this.level.clouds) { c.position.x += c.userData.speed * dtReal; if (c.position.x > 250) c.position.x = -250; }
    for (const w of this.level.water) w.position.y = this.level.ponds[0].level + Math.sin(T * 1.3) * 0.04;
    this.level.waterMat.emissiveIntensity = 0.35 + Math.sin(T * 2) * 0.08;
  }

  // ================================================================ cameras
  updateCameras(dt) {
    if (this.state === 'title') {
      const a = this.time * 0.07;
      this.menuCam.position.set(Math.cos(a) * 52, 24 + Math.sin(a * 1.3) * 3, Math.sin(a) * 52);
      this.menuCam.lookAt(0, 3, 0);
      return;
    }
    const filter = this.staticOnly;
    for (let i = 0; i < 2; i++) {
      const p = this.players[i], rig = this.rigs[i], cam = this.cams[i];
      let desired, look;
      if (p.alive) {
        const yaw = p.renderYaw;
        const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = -fz, rz = fx;
        const pivot = _v1.set(p.renderPos.x, p.renderPos.y + 1.15, p.renderPos.z);
        desired = _v2.set(pivot.x - fx * 5.2 + rx * 0.9, pivot.y + 0.9, pivot.z - fz * 5.2 + rz * 0.9);
        // keep camera out of walls
        const d = _v3.copy(desired).sub(pivot); const len = d.length(); d.divideScalar(len);
        const hit = this.world.castShape(pivot, IDQ, d, this.camBall, len, false, undefined, undefined, undefined, undefined, filter);
        if (hit) { const t = Math.max(0.3, hit.toi - 0.05); desired.copy(pivot).addScaledVector(d, t); desired.y += (1 - t / len) * 1.3; }
        look = new THREE.Vector3(pivot.x + fx * 9, pivot.y - 0.35, pivot.z + fz * 9);
        if (!rig.init) { rig.pos.copy(desired); rig.look.copy(look); rig.init = true; }
        const k = 1 - Math.exp(-dt * 16), kl = 1 - Math.exp(-dt * 24);
        rig.pos.lerp(desired, k);
        rig.look.lerp(look, kl);
        // hard limit lag so fast turns never lose the player
        if (rig.pos.distanceTo(desired) > 2.5) rig.pos.lerp(desired, 0.5);
      } else if (p.deathPos) {
        rig.orbit += dt * 0.5;
        const k = p.killedBy && p.killedBy.alive ? p.killedBy.renderPos : p.deathPos;
        desired = _v2.set(p.deathPos.x + Math.cos(rig.orbit) * 7, p.deathPos.y + 5, p.deathPos.z + Math.sin(rig.orbit) * 7);
        rig.pos.lerp(desired, 1 - Math.exp(-dt * 3));
        rig.look.lerp(k, 1 - Math.exp(-dt * 4));
      }
      cam.position.copy(rig.pos);
      cam.lookAt(rig.look);
      // trauma-based shake
      rig.trauma = Math.max(0, rig.trauma - dt * 1.5);
      const s = rig.trauma * rig.trauma;
      if (s > 0.0001) {
        const t = this.time * 40 + i * 10;
        cam.rotateX(Math.sin(t * 1.1) * 0.04 * s);
        cam.rotateY(Math.sin(t * 0.9 + 1) * 0.04 * s);
        cam.rotateZ(Math.sin(t * 1.3 + 2) * 0.06 * s);
        cam.position.y += Math.sin(t * 1.7) * 0.15 * s;
      }
      // FOV kick (dash / pads / overdrive)
      rig.punch = Math.max(0, rig.punch - dt * 3);
      const fov = 72 + rig.punch * 10 + (p.overdrive > 0 ? 4 : 0) + (p.dashT > 0 ? 6 : 0);
      rig.fov += (fov - rig.fov) * Math.min(1, dt * 10);
      if (Math.abs(cam.fov - rig.fov) > 0.01) { cam.fov = rig.fov; cam.updateProjectionMatrix(); }
    }
  }
}

const game = new Game();
window.__game = game;
game.init().catch((err) => {
  console.error(err);
  const l = $('#loading');
  l.classList.add('err');
  l.innerHTML = `<div>로딩 실패 — 인터넷 연결(CDN) 또는 WebGL 지원을 확인하세요.</div><pre>${String(err && err.message || err)}</pre>`;
});
