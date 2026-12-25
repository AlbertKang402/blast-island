import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

function mulberry(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------------- terrain height field (analytic) ----------------
const FLATS = [
  { x: 0, z: 0, r: 9, f: 5, h: 0 },          // center core
  { x: -34, z: 0, r: 7, f: 5, h: 0.4 },      // P1 base
  { x: 34, z: 0, r: 7, f: 5, h: 0.4 },       // P2 base
  { x: 0, z: 30, r: 6, f: 4, h: 1.0 },       // tower N
  { x: 0, z: -30, r: 6, f: 4, h: 1.0 },      // tower S
];
export const PONDS = [{ x: -22, z: 16, r: 7, level: -0.9 }, { x: 22, z: -16, r: 7, level: -0.9 }];

export function heightAt(x, z) {
  let h = Math.sin(x * 0.08) * Math.cos(z * 0.07) * 1.5 + Math.sin(x * 0.17 + 1.3) * Math.sin(z * 0.13 + 0.7) * 0.7 + Math.sin((x + z) * 0.045) * 1.1;
  h += 0.6;
  // hills near the corners for verticality
  for (const c of [[-26, -24], [26, 24]]) {
    const d = Math.hypot(x - c[0], z - c[1]);
    h += (1 - smooth(0, 11, d)) * 4.2;
  }
  for (const f of FLATS) {
    const d = Math.hypot(x - f.x, z - f.z);
    h = lerp(h, f.h, 1 - smooth(f.r, f.r + f.f, d));
  }
  for (const p of PONDS) {
    const d = Math.hypot(x - p.x, z - p.z);
    h -= (1 - smooth(p.r * 0.3, p.r + 2, d)) * 2.6;
  }
  // rising cliff rim
  const ex = Math.max(Math.abs(x) - 41, 0), ez = Math.max(Math.abs(z) - 41, 0);
  const d = Math.hypot(ex, ez);
  if (d > 0) {
    h += smooth(0, 8, d) * 15 + Math.sin(x * 0.45) * Math.cos(z * 0.5) * smooth(0, 8, d) * 2.5;
    h -= smooth(13, 20, d) * 22;
  }
  return h;
}

// ---------------- level builder ----------------
export function buildLevel({ scene, world, RAPIER, register }) {
  const rand = mulberry(1337);
  const level = { spawns: [], pickups: [], pads: [], barrels: [], props: [], heightAt, ponds: PONDS, water: [] };

  const M = {
    stone: new THREE.MeshStandardMaterial({ color: 0xd8cbb8, roughness: 0.85, flatShading: true }),
    stoneDark: new THREE.MeshStandardMaterial({ color: 0x9a90a8, roughness: 0.8, flatShading: true }),
    wood: new THREE.MeshStandardMaterial({ color: 0xc07b45, roughness: 0.75, flatShading: true }),
    metal: new THREE.MeshStandardMaterial({ color: 0x75839a, roughness: 0.35, metalness: 0.75, flatShading: true }),
    teamA: new THREE.MeshStandardMaterial({ color: 0xff7a4d, roughness: 0.55, flatShading: true }),
    teamB: new THREE.MeshStandardMaterial({ color: 0x45b7ff, roughness: 0.55, flatShading: true }),
    neon: new THREE.MeshStandardMaterial({ color: 0x223344, emissive: 0x6ff7ff, emissiveIntensity: 2.2, roughness: 0.4 }),
    neonA: new THREE.MeshStandardMaterial({ color: 0x331100, emissive: 0xff8a50, emissiveIntensity: 2.4 }),
    neonB: new THREE.MeshStandardMaterial({ color: 0x001133, emissive: 0x50b8ff, emissiveIntensity: 2.4 }),
  };
  level.materials = M;

  // ---- static geometry is batched per material to keep draw calls low
  const buckets = new Map();
  const pushGeo = (geo, mesh, mat) => {
    mesh.updateMatrix();
    geo.applyMatrix4(mesh.matrix);
    if (!buckets.has(mat)) buckets.set(mat, []);
    buckets.get(mat).push(geo);
  };
  const tmp = new THREE.Object3D();
  const addBox = (size, pos, mat, rot = [0, 0, 0], opts = {}) => {
    tmp.position.set(...pos); tmp.rotation.set(...rot); tmp.scale.set(1, 1, 1);
    pushGeo(new THREE.BoxGeometry(...size), tmp, mat);
    if (opts.collide !== false) {
      tmp.updateMatrix();
      const q = tmp.quaternion;
      const c = world.createCollider(RAPIER.ColliderDesc.cuboid(size[0] / 2, size[1] / 2, size[2] / 2)
        .setTranslation(...pos).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.6));
      register(c, { type: 'static', surface: opts.surface || 'stone' });
    }
  };
  const addCyl = (r, h, pos, mat, seg = 10, opts = {}) => {
    tmp.position.set(...pos); tmp.rotation.set(0, opts.rotY || 0, 0); tmp.scale.set(1, 1, 1);
    pushGeo(new THREE.CylinderGeometry(opts.rTop ?? r, r, h, seg), tmp, mat);
    if (opts.collide !== false) {
      const c = world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(...pos));
      register(c, { type: 'static', surface: opts.surface || 'stone' });
    }
  };
  // point-symmetric placement helper (fairness for 1v1)
  const sym = (fn) => { fn(1); fn(-1); };

  // ================= TERRAIN =================
  const SIZE = 124, SEG = 124;
  const tg = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
  tg.rotateX(-Math.PI / 2);
  const tp = tg.attributes.position;
  for (let i = 0; i < tp.count; i++) tp.setY(i, heightAt(tp.getX(i), tp.getZ(i)));
  tg.computeVertexNormals();
  const cols = new Float32Array(tp.count * 3);
  const cGrass = new THREE.Color(0x8fd16a), cGrass2 = new THREE.Color(0x5fae5a), cSand = new THREE.Color(0xf0d9a0),
    cRock = new THREE.Color(0xa99a8c), cRockD = new THREE.Color(0x7c7088), cTop = new THREE.Color(0xf6efe6), cPath = new THREE.Color(0xd9b98a);
  const c = new THREE.Color();
  for (let i = 0; i < tp.count; i++) {
    const x = tp.getX(i), y = tp.getY(i), z = tp.getZ(i), ny = tg.attributes.normal.getY(i);
    const n = Math.sin(x * 0.31) * Math.cos(z * 0.27) * 0.5 + 0.5;
    c.copy(cGrass).lerp(cGrass2, n * 0.8);
    // dirt paths toward center
    const path = Math.min(Math.abs(z) - 1.6 - Math.sin(x * 0.2) * 1.2, Math.abs(x) - 1.6 - Math.sin(z * 0.2) * 1.2);
    if (path < 0 && Math.abs(x) < 38 && Math.abs(z) < 38) c.lerp(cPath, 0.75);
    if (y < -0.4) c.lerp(cSand, smooth(-0.4, -1.2, y));
    if (ny < 0.82) c.lerp(cRock, smooth(0.82, 0.62, ny));
    if (ny < 0.6) c.lerp(cRockD, 0.5);
    if (y > 10) c.lerp(cTop, smooth(10, 15, y) * 0.8);
    cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
  }
  tg.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const terrain = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }));
  terrain.receiveShadow = true;
  scene.add(terrain);
  {
    const verts = new Float32Array(tp.array);
    const idx = new Uint32Array(tg.index.array);
    const col = world.createCollider(RAPIER.ColliderDesc.trimesh(verts, idx).setFriction(0.8));
    register(col, { type: 'static', surface: 'grass' });
  }
  // invisible arena walls
  for (const [x, z, w, d] of [[0, 46.5, 100, 1], [0, -46.5, 100, 1], [46.5, 0, 1, 100], [-46.5, 0, 1, 100]]) {
    const cc = world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, 30, d / 2).setTranslation(x, 20, z));
    register(cc, { type: 'static', surface: 'none' });
  }

  // ocean + ponds
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200), new THREE.MeshStandardMaterial({ color: 0x2b8fb8, roughness: 0.15, metalness: 0.2 }));
  ocean.rotation.x = -Math.PI / 2; ocean.position.y = -5; scene.add(ocean);
  level.ocean = ocean;
  const waterMat = new THREE.MeshStandardMaterial({ color: 0x3fc6e0, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.72, emissive: 0x0a4a66, emissiveIntensity: 0.4 });
  for (const p of PONDS) {
    const w = new THREE.Mesh(new THREE.CircleGeometry(p.r + 2.2, 28), waterMat);
    w.rotation.x = -Math.PI / 2; w.position.set(p.x, p.level, p.z);
    w.receiveShadow = true;
    scene.add(w); level.water.push(w);
  }
  level.waterMat = waterMat;

  // ================= CENTER CORE =================
  addCyl(6.2, 3, [0, 1.5, 0], M.stone, 16, { rTop: 6 });
  addCyl(6.35, 0.25, [0, 3.0, 0], M.stoneDark, 16, { collide: false });
  addCyl(1.2, 0.3, [0, 3.1, 0], M.neon, 16, { collide: false });
  for (const s of [1, -1]) {
    const L = 7.6, ang = Math.atan2(3, 7);
    addBox([3.2, 0.4, L], [0, 1.35, s * 9.6], M.stoneDark, [s * ang, 0, 0]);
    addBox([0.3, 0.8, L], [1.75, 1.75, s * 9.6], M.metal, [s * ang, 0, 0], { surface: 'metal' });
    addBox([0.3, 0.8, L], [-1.75, 1.75, s * 9.6], M.metal, [s * ang, 0, 0], { surface: 'metal' });
  }
  // low cover on top
  sym((s) => { addBox([2.4, 1.0, 0.5], [s * 3.6, 3.5, s * 1.6], M.metal, [0, s * 0.6, 0], { surface: 'metal' }); });
  // floating crystal landmark
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.4, 0), new THREE.MeshStandardMaterial({ color: 0x55ffee, emissive: 0x3fffe0, emissiveIntensity: 1.8, roughness: 0.2, metalness: 0.3, flatShading: true }));
  crystal.position.set(0, 10, 0); crystal.scale.y = 1.7; crystal.castShadow = true;
  scene.add(crystal);
  level.crystal = crystal;

  // ================= BASES =================
  const baseH = 2.6;
  sym((s) => {
    const bx = -34 * s, matT = s > 0 ? M.teamA : M.teamB, neon = s > 0 ? M.neonA : M.neonB;
    addBox([8, baseH, 11], [bx, 0.4 + baseH / 2 - 0.3, 0], M.stone);
    addBox([8.3, 0.3, 11.3], [bx, 0.4 + baseH - 0.3, 0], matT, [0, 0, 0], { collide: false });
    // ramp toward center
    const L = 7.5, ang = Math.atan2(baseH, 7);
    addBox([L, 0.4, 3.6], [bx + s * 7.4, 0.4 + baseH / 2 - 0.4, 0], M.stoneDark, [0, 0, s * -ang]);
    // side ramps
    for (const zz of [1, -1]) addBox([3, 0.4, L], [bx - s * 1.2, 0.4 + baseH / 2 - 0.4, zz * 9.1], M.stoneDark, [zz * ang, 0, 0]);
    const top = 0.4 + baseH - 0.15;
    // cover walls on deck
    addBox([0.6, 1.3, 3.2], [bx + s * 3.2, top + 0.65, 3.2], matT);
    addBox([0.6, 1.3, 3.2], [bx + s * 3.2, top + 0.65, -3.2], matT);
    addBox([5, 4, 0.6], [bx - s * 1.0, top + 2, 5.2], M.stone);
    addBox([5, 4, 0.6], [bx - s * 1.0, top + 2, -5.2], M.stone);
    addBox([0.6, 5, 11], [bx - s * 3.9, top + 2.5, 0], M.stone);
    addBox([0.2, 0.25, 10], [bx - s * 3.55, top + 4.2, 0], neon, [0, 0, 0], { collide: false });
    addBox([0.2, 0.25, 4.8], [bx - s * 1.0, top + 3.6, 4.85 * 1], neon, [0, Math.PI / 2, 0], { collide: false });
    addBox([0.2, 0.25, 4.8], [bx - s * 1.0, top + 3.6, -4.85], neon, [0, Math.PI / 2, 0], { collide: false });
    level.spawns.push({ x: bx + s * 0.8, y: top + 1.2, z: 0 });
  });

  // ================= WATCH TOWERS =================
  sym((s) => {
    const tz = 30 * s, ground = 1.0, ph = 4.6;
    for (const [px, pz] of [[-2.6, -2.6], [2.6, -2.6], [-2.6, 2.6], [2.6, 2.6]]) addBox([0.6, ph, 0.6], [px, ground + ph / 2, tz + pz], M.wood, [0, 0, 0], { surface: 'wood' });
    addBox([6.4, 0.4, 6.4], [0, ground + ph + 0.2, tz], M.wood, [0, 0, 0], { surface: 'wood' });
    addBox([6.6, 0.15, 6.6], [0, ground + ph + 0.45, tz], s > 0 ? M.teamB : M.teamA, [0, 0, 0], { collide: false });
    // railings (cover)
    addBox([6.4, 1.1, 0.3], [0, ground + ph + 0.95, tz + s * 3.05], M.wood, [0, 0, 0], { surface: 'wood' });
    addBox([0.3, 1.1, 4.2], [3.05, ground + ph + 0.95, tz - s * 1.0], M.wood, [0, 0, 0], { surface: 'wood' });
    addBox([0.3, 1.1, 2.2], [-3.05, ground + ph + 0.95, tz + s * 2.0], M.wood, [0, 0, 0], { surface: 'wood' });
    // roof
    addBox([7.2, 0.3, 7.2], [0, ground + ph + 3.6, tz], s > 0 ? M.teamB : M.teamA, [0, 0, 0], { collide: true });
    for (const [px, pz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) addBox([0.25, 3.1, 0.25], [px, ground + ph + 2, tz + pz], M.wood, [0, 0, 0], { collide: false });
    // staircase (solid steps) heading toward -x, entering from the inner side
    const steps = 10, stepH = (ph + 0.4) / steps;
    for (let i = 0; i < steps; i++) {
      const hh = stepH * (i + 1);
      addBox([0.75, hh, 2.2], [-3.2 - (steps - 1 - i) * 0.75 - 0.4, ground + hh / 2 - 0.2, tz - s * 1.6], M.stoneDark);
    }
    level.spawns.push({ x: 0, y: ground + ph + 1.6, z: tz });
  });

  // ================= RUIN PILLARS =================
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const r = 15.5, x = Math.cos(a) * r, z = Math.sin(a) * r;
    const h = i % 2 === 0 ? 5.5 : 2.6;
    const gy = heightAt(x, z);
    addCyl(0.85, h, [x, gy + h / 2 - 0.3, z], M.stone, 8);
    addCyl(1.1, 0.5, [x, gy + 0.1, z], M.stoneDark, 8, { collide: false });
    if (h > 3) addBox([1.9, 0.45, 1.9], [x, gy + h - 0.1, z], M.stoneDark, [0, a, 0]);
  }
  // ================= COVER WALLS =================
  const walls = [
    // [x, z, len, height, rotY, mat]
    [-20, -4, 5, 1.3, 0.2, M.stone], [-17, 8, 4, 2.8, 1.3, M.stoneDark], [-26, -14, 6, 1.3, 0.9, M.stone],
    [-10, -22, 5, 3.2, 0.1, M.stone], [-30, 22, 4, 1.3, 2.4, M.stoneDark], [-8, 34, 5, 1.3, 0.3, M.stone],
    [-38, -24, 4, 2.5, 0.6, M.stoneDark], [-12, 10, 3, 1.3, 2.1, M.stone], [-24, 32, 6, 3.0, 0.4, M.stone],
  ];
  for (const [x, z, len, h, ry, mat] of walls) {
    sym((s) => {
      const X = x * s, Z = z * s, gy = heightAt(X, Z);
      addBox([len, h + 0.6, 0.8], [X, gy + (h + 0.6) / 2 - 0.4, Z], mat, [0, ry, 0]);
      addBox([len + 0.2, 0.2, 1.0], [X, gy + h + 0.1, Z], M.stoneDark, [0, ry, 0], { collide: false });
    });
  }

  // ================= STATIC CRATE STACKS =================
  const stacks = [[-28, -6], [-24, 6.5], [-12, -12], [-6, 22], [-36, 14], [-18, -32]];
  for (const [x, z] of stacks) {
    sym((s) => {
      const X = x * s, Z = z * s, gy = heightAt(X, Z);
      addBox([1.6, 1.6, 1.6], [X, gy + 0.7, Z], M.wood, [0, 0.3, 0], { surface: 'wood' });
      addBox([1.6, 1.6, 1.6], [X + 1.7 * s, gy + 0.7, Z + 0.3], M.wood, [0, -0.2, 0], { surface: 'wood' });
      addBox([1.4, 1.4, 1.4], [X + 0.8 * s, gy + 2.2, Z + 0.1], M.wood, [0, 0.5, 0], { surface: 'wood' });
    });
  }

  // ================= BUILD BATCHED MESHES =================
  for (const [mat, geos] of buckets) {
    const merged = mergeGeometries(geos, false);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = !mat.emissiveIntensity || mat.emissiveIntensity < 1;
    mesh.receiveShadow = true;
    scene.add(mesh);
    geos.forEach((g) => g.dispose());
  }

  // ================= TREES (instanced) =================
  const treeSpots = [];
  const blocked = (x, z) => {
    if (Math.abs(x) > 44 || Math.abs(z) > 44) return true;
    if (Math.hypot(x, z) < 19) return true;
    if (Math.abs(Math.abs(x) - 34) < 9 && Math.abs(z) < 11) return true;
    if (Math.abs(x) < 11 && Math.abs(Math.abs(z) - 30) < 7) return true;
    for (const p of PONDS) if (Math.hypot(x - p.x, z - p.z) < p.r + 2) return true;
    for (const [wx, wz] of walls) if (Math.hypot(Math.abs(x) - Math.abs(wx), Math.abs(z) - Math.abs(wz)) < 4) return true;
    for (const [wx, wz] of stacks) if (Math.hypot(Math.abs(x) - Math.abs(wx), Math.abs(z) - Math.abs(wz)) < 4) return true;
    return false;
  };
  let tries = 0;
  while (treeSpots.length < 34 && tries++ < 3000) {
    const x = (rand() * 2 - 1) * 43, z = (rand() * 2 - 1) * 43;
    if (blocked(x, z)) continue;
    if (treeSpots.some((t) => Math.hypot(t.x - x, t.z - z) < 5)) continue;
    // keep trees mostly around the edges for open combat lanes
    if (Math.max(Math.abs(x), Math.abs(z)) < 24 && rand() < 0.7) continue;
    const t = { x, z, s: 0.8 + rand() * 0.6, r: rand() * 6.28 };
    treeSpots.push(t);
    treeSpots.push({ x: -x, z: -z, s: t.s, r: t.r + 1 });
  }
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.35, 2.2, 6); trunkGeo.translate(0, 1.1, 0);
  const leafGeo = new THREE.ConeGeometry(1.7, 2.6, 7); leafGeo.translate(0, 2.9, 0);
  const leafGeo2 = new THREE.ConeGeometry(1.25, 2.1, 7); leafGeo2.translate(0, 4.2, 0);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x8a5a3c, roughness: 0.9, flatShading: true }), treeSpots.length);
  const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, flatShading: true });
  const leaves = new THREE.InstancedMesh(leafGeo, leafMat, treeSpots.length);
  const leaves2 = new THREE.InstancedMesh(leafGeo2, leafMat, treeSpots.length);
  const leafCols = [0x4fb06a, 0x67c26b, 0x3e9e74, 0x8ccf5e, 0xf2a65a];
  treeSpots.forEach((t, i) => {
    const gy = heightAt(t.x, t.z) - 0.1;
    tmp.position.set(t.x, gy, t.z); tmp.rotation.set(0, t.r, 0); tmp.scale.setScalar(t.s); tmp.updateMatrix();
    trunks.setMatrixAt(i, tmp.matrix); leaves.setMatrixAt(i, tmp.matrix); leaves2.setMatrixAt(i, tmp.matrix);
    const lc = new THREE.Color(leafCols[Math.floor(rand() * (rand() < 0.15 ? 5 : 4))]);
    leaves.setColorAt(i, lc); leaves2.setColorAt(i, lc.clone().multiplyScalar(1.12));
    const col = world.createCollider(RAPIER.ColliderDesc.cylinder(1.6 * t.s, 0.35 * t.s).setTranslation(t.x, gy + 1.6 * t.s, t.z));
    register(col, { type: 'static', surface: 'wood' });
    const col2 = world.createCollider(RAPIER.ColliderDesc.cone(1.6 * t.s, 1.5 * t.s).setTranslation(t.x, gy + 3.4 * t.s, t.z));
    register(col2, { type: 'static', surface: 'leaf' });
  });
  for (const m of [trunks, leaves, leaves2]) { m.castShadow = true; m.receiveShadow = true; scene.add(m); }

  // ================= ROCKS (instanced) =================
  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const rocks = [];
  tries = 0;
  while (rocks.length < 40 && tries++ < 2000) {
    const x = (rand() * 2 - 1) * 46, z = (rand() * 2 - 1) * 46;
    const edge = Math.max(Math.abs(x), Math.abs(z)) > 40;
    if (!edge && blocked(x, z)) continue;
    if (!edge && rand() < 0.5) continue;
    const s = edge ? 1.5 + rand() * 2.5 : 0.5 + rand() * 0.9;
    rocks.push({ x, z, s, edge, r: rand() * 6 });
    rocks.push({ x: -x, z: -z, s, edge, r: rand() * 6 });
  }
  const rockMesh = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ color: 0xb7aab8, roughness: 0.9, flatShading: true }), rocks.length);
  rocks.forEach((r, i) => {
    const gy = heightAt(r.x, r.z);
    tmp.position.set(r.x, gy + r.s * 0.2, r.z); tmp.rotation.set(r.r, r.r * 2, 0); tmp.scale.set(r.s, r.s * 0.75, r.s * 1.1); tmp.updateMatrix();
    rockMesh.setMatrixAt(i, tmp.matrix);
    if (!r.edge) {
      const cc = world.createCollider(RAPIER.ColliderDesc.ball(r.s * 0.78).setTranslation(r.x, gy + r.s * 0.2, r.z));
      register(cc, { type: 'static', surface: 'stone' });
    }
  });
  rockMesh.castShadow = true; rockMesh.receiveShadow = true; scene.add(rockMesh);

  // grass tufts (decor only, instanced, no shadows)
  {
    const tuft = new THREE.ConeGeometry(0.12, 0.6, 3); tuft.translate(0, 0.3, 0);
    const n = 700;
    const g = new THREE.InstancedMesh(tuft, new THREE.MeshStandardMaterial({ color: 0x9be06e, roughness: 1, flatShading: true }), n);
    let k = 0;
    for (let i = 0; i < 4000 && k < n; i++) {
      const x = (rand() * 2 - 1) * 42, z = (rand() * 2 - 1) * 42;
      if (blocked(x, z) && Math.hypot(x, z) > 19) continue;
      if (Math.hypot(x, z) < 10) continue;
      const y = heightAt(x, z);
      if (y < -0.3) continue;
      tmp.position.set(x, y - 0.05, z); tmp.rotation.set((rand() - 0.5) * 0.5, rand() * 6, (rand() - 0.5) * 0.5); tmp.scale.setScalar(0.7 + rand() * 0.8); tmp.updateMatrix();
      g.setMatrixAt(k++, tmp.matrix);
    }
    g.count = k; scene.add(g);
  }

  // ================= DYNAMIC CRATES =================
  const crateMat = new THREE.MeshStandardMaterial({ color: 0xe0a060, roughness: 0.7, flatShading: true });
  const crateGeo = new THREE.BoxGeometry(1.1, 1.1, 1.1);
  const crateSpots = [[-16, -16], [-30, 10], [-8, -6], [-20, 26], [-38, -8]];
  sym((s) => {
    for (const [x, z] of crateSpots) {
      const X = x * s, Z = z * s, gy = heightAt(X, Z);
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(X, gy + 0.8, Z).setLinearDamping(0.3).setAngularDamping(0.4));
      const col = world.createCollider(RAPIER.ColliderDesc.cuboid(0.55, 0.55, 0.55).setDensity(0.6).setFriction(0.7), body);
      const mesh = new THREE.Mesh(crateGeo, crateMat);
      mesh.castShadow = true; mesh.receiveShadow = true; scene.add(mesh);
      const e = { type: 'prop', body, mesh, surface: 'wood', home: { x: X, y: gy + 0.8, z: Z } };
      register(col, e);
      level.props.push(e);
    }
  });

  // ================= EXPLOSIVE BARRELS =================
  const barrelSpots = [[-14, 3], [-28, -20], [-4, 16], [-40, 30]];
  const barrelGeo = new THREE.CylinderGeometry(0.5, 0.5, 1.2, 12);
  const barrelMat = new THREE.MeshStandardMaterial({ color: 0xe8413c, roughness: 0.4, metalness: 0.3, flatShading: true });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0x332200, emissive: 0xffc23a, emissiveIntensity: 2 });
  const stripeGeo = new THREE.CylinderGeometry(0.52, 0.52, 0.14, 12);
  sym((s) => {
    for (const [x, z] of barrelSpots) {
      const X = x * s, Z = z * s;
      const mesh = new THREE.Group();
      const b = new THREE.Mesh(barrelGeo, barrelMat); b.castShadow = true; mesh.add(b);
      const st = new THREE.Mesh(stripeGeo, stripeMat); st.position.y = 0.2; mesh.add(st);
      const st2 = new THREE.Mesh(stripeGeo, stripeMat); st2.position.y = -0.25; mesh.add(st2);
      scene.add(mesh);
      const e = { type: 'barrel', mesh, hp: 20, body: null, home: { x: X, y: heightAt(X, Z) + 0.7, z: Z }, respawn: 0, alive: false };
      level.barrels.push(e);
    }
  });
  level.spawnBarrel = (e) => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(e.home.x, e.home.y, e.home.z).setLinearDamping(0.4).setAngularDamping(0.6));
    const col = world.createCollider(RAPIER.ColliderDesc.cylinder(0.6, 0.5).setDensity(0.5).setFriction(0.8), body);
    register(col, e);
    e.body = body; e.collider = col; e.hp = 20; e.alive = true; e.mesh.visible = true; e.lastHitBy = null;
  };
  level.barrels.forEach(level.spawnBarrel);

  // ================= JUMP PADS =================
  const padGeo = new THREE.CylinderGeometry(1.5, 1.7, 0.3, 20);
  const padRingGeo = new THREE.TorusGeometry(1.25, 0.12, 6, 24);
  const padMat = new THREE.MeshStandardMaterial({ color: 0x3a4660, metalness: 0.6, roughness: 0.4 });
  const padGlow = new THREE.MeshStandardMaterial({ color: 0x001122, emissive: 0x5ff6ff, emissiveIntensity: 2.6 });
  const padSpots = [[-13, 23], [-14, -6]];
  sym((s) => {
    for (const [x, z] of padSpots) {
      const X = x * s, Z = z * s, gy = heightAt(X, Z);
      const g = new THREE.Group(); g.position.set(X, gy, Z);
      const base = new THREE.Mesh(padGeo, padMat); base.position.y = 0.1; base.receiveShadow = true; g.add(base);
      const ring = new THREE.Mesh(padRingGeo, padGlow); ring.rotation.x = Math.PI / 2; ring.position.y = 0.3; g.add(ring);
      const ring2 = new THREE.Mesh(padRingGeo, padGlow); ring2.rotation.x = Math.PI / 2; ring2.scale.setScalar(0.5); ring2.position.y = 0.3; g.add(ring2);
      scene.add(g);
      const col = world.createCollider(RAPIER.ColliderDesc.cylinder(0.15, 1.6).setTranslation(X, gy + 0.1, Z));
      register(col, { type: 'static', surface: 'metal' });
      level.pads.push({ x: X, y: gy + 0.25, z: Z, group: g, ring, ring2, cd: 0 });
    }
  });

  // ================= PICKUP SPOTS =================
  level.pickups.push({ kind: 'rocket', x: 0, y: 3.2, z: 0 });
  sym((s) => {
    level.pickups.push({ kind: 'health', x: -35.5 * s, y: 0.4 + baseH - 0.15 + 0.1, z: -3 * s });
    level.pickups.push({ kind: 'health', x: -22 * s, y: heightAt(-22 * s, -24 * s), z: -24 * s });
    level.pickups.push({ kind: 'overdrive', x: 0, y: 1.0 + 4.6 + 0.4, z: 30 * s });
    level.pickups.push({ kind: 'health', x: 24 * s, y: heightAt(24 * s, 24 * s), z: 24 * s });
  });

  // extra spawn points on open ground
  sym((s) => {
    for (const [x, z] of [[-30, -32], [-30, 32], [-6, -38], [-40, -20]]) level.spawns.push({ x: x * s, y: heightAt(x * s, z * s) + 1.4, z: z * s });
  });

  // ================= CLOUDS =================
  const cloudMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true, emissive: 0xffffff, emissiveIntensity: 0.25 });
  const cloudGeo = new THREE.IcosahedronGeometry(1, 0);
  level.clouds = [];
  for (let i = 0; i < 14; i++) {
    const g = new THREE.Group();
    const n = 3 + Math.floor(rand() * 4);
    for (let k = 0; k < n; k++) {
      const m = new THREE.Mesh(cloudGeo, cloudMat);
      m.position.set((k - n / 2) * 3.2 + rand() * 2, rand() * 1.5, rand() * 3);
      m.scale.set(3 + rand() * 3, 2 + rand() * 1.5, 2.5 + rand() * 2);
      g.add(m);
    }
    const a = rand() * Math.PI * 2, r = 110 + rand() * 120;
    g.position.set(Math.cos(a) * r, 35 + rand() * 30, Math.sin(a) * r);
    g.userData.speed = 0.5 + rand();
    scene.add(g);
    level.clouds.push(g);
  }

  return level;
}
