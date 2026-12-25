import * as THREE from 'three';

// Pooled CPU particle system rendered as GPU points (one draw call per blend mode).
class ParticlePool {
  constructor(max, additive) {
    this.max = max;
    this.cursor = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.a0 = new Float32Array(max);
    this.live = 0;
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('color', this.aCol);
    g.setAttribute('size', this.aSize);
    g.setAttribute('alpha', this.aAlpha);
    this.uniforms = { uScale: { value: 400 } };
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: `
        attribute float size; attribute float alpha; attribute vec3 color;
        varying vec3 vColor; varying float vAlpha;
        uniform float uScale;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position,1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = size * uScale / max(0.1, -mv.z);
          vColor = color; vAlpha = alpha;
        }`,
      fragmentShader: additive ? `
        varying vec3 vColor; varying float vAlpha;
        void main(){
          vec2 c = gl_PointCoord - 0.5; float d = length(c);
          float a = smoothstep(0.5, 0.0, d); a *= a;
          if (a * vAlpha < 0.004) discard;
          gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
        }` : `
        varying vec3 vColor; varying float vAlpha;
        void main(){
          vec2 c = gl_PointCoord - 0.5; float d = length(c);
          float a = smoothstep(0.5, 0.25, d);
          if (a * vAlpha < 0.01) discard;
          gl_FragColor = vec4(vColor, a * vAlpha);
        }`,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      fog: false,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 10 : 9;
  }

  emit(x, y, z, vx, vy, vz, r, gC, b, life, s0, s1, grav, drag, alpha = 1) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const i3 = i * 3;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.col[i3] = r; this.col[i3 + 1] = gC; this.col[i3 + 2] = b;
    this.life[i] = life; this.maxLife[i] = life;
    this.s0[i] = s0; this.s1[i] = s1;
    this.grav[i] = grav; this.drag[i] = drag;
    this.a0[i] = alpha;
    this.size[i] = s0; this.alpha[i] = alpha;
  }

  update(dt) {
    const { pos, vel, life, maxLife, size, alpha, s0, s1, grav, drag, a0 } = this;
    let live = 0;
    for (let i = 0; i < this.max; i++) {
      if (life[i] <= 0) { if (alpha[i] !== 0) { alpha[i] = 0; size[i] = 0; } continue; }
      live++;
      life[i] -= dt;
      const t = 1 - Math.max(0, life[i]) / maxLife[i];
      const i3 = i * 3;
      const k = Math.exp(-drag[i] * dt);
      vel[i3] *= k; vel[i3 + 1] = vel[i3 + 1] * k - grav[i] * dt; vel[i3 + 2] *= k;
      pos[i3] += vel[i3] * dt; pos[i3 + 1] += vel[i3 + 1] * dt; pos[i3 + 2] += vel[i3 + 2] * dt;
      size[i] = s0[i] + (s1[i] - s0[i]) * t;
      alpha[i] = a0[i] * (t < 0.1 ? t / 0.1 * 0.6 + 0.4 : 1 - (t - 0.1) / 0.9);
      if (life[i] <= 0) { alpha[i] = 0; size[i] = 0; }
    }
    this.live = live;
    this.aPos.needsUpdate = true; this.aCol.needsUpdate = true;
    this.aSize.needsUpdate = true; this.aAlpha.needsUpdate = true;
  }
}

const _c = new THREE.Color();
const rnd = (a, b) => a + Math.random() * (b - a);

export class Particles {
  constructor(scene) {
    this.glow = new ParticlePool(3000, true);
    this.soft = new ParticlePool(1500, false);
    scene.add(this.glow.points, this.soft.points);
  }
  setScale(s) { this.glow.uniforms.uScale.value = s; this.soft.uniforms.uScale.value = s; }
  update(dt) { this.glow.update(dt); this.soft.update(dt); }

  // generic burst helper
  burst(p, { count = 10, color = 0xffffff, intensity = 1, speed = 5, spread = 1, up = 0, dir = null, life = [0.3, 0.6], size = [0.3, 0.05], grav = 0, drag = 2, glow = true, jitter = 0 }) {
    _c.set(color);
    const pool = glow ? this.glow : this.soft;
    for (let i = 0; i < count; i++) {
      let vx = rnd(-1, 1), vy = rnd(-1, 1), vz = rnd(-1, 1);
      const l = Math.hypot(vx, vy, vz) || 1;
      vx /= l; vy /= l; vz /= l;
      if (dir) { vx = dir.x + vx * spread; vy = dir.y + vy * spread; vz = dir.z + vz * spread; }
      const sp = speed * rnd(0.4, 1);
      const c = glow ? intensity * rnd(0.7, 1.2) : rnd(0.85, 1.1);
      pool.emit(p.x + rnd(-jitter, jitter), p.y + rnd(-jitter, jitter), p.z + rnd(-jitter, jitter),
        vx * sp, vy * sp + up, vz * sp,
        _c.r * c, _c.g * c, _c.b * c,
        rnd(life[0], life[1]), size[0] * rnd(0.7, 1.3), size[1], grav, drag);
    }
  }

  sparks(p, normal, color, n = 10) {
    this.burst(p, { count: n, color, intensity: 4, speed: 9, spread: 0.9, dir: normal, life: [0.15, 0.4], size: [0.22, 0.02], grav: 18, drag: 3 });
  }
  dust(p, color = 0xd9c7a8, n = 6, speed = 2.5) {
    this.burst(p, { count: n, color, glow: false, speed, spread: 1, up: 1, life: [0.4, 0.9], size: [0.4, 1.2], grav: -0.5, drag: 3, jitter: 0.2 });
  }
  muzzle(p, dir, color) {
    this.burst(p, { count: 5, color, intensity: 5, speed: 7, spread: 0.35, dir, life: [0.05, 0.12], size: [0.35, 0.05], drag: 8 });
  }
  explosion(p, scale = 1) {
    this.burst(p, { count: 60 * scale | 0, color: 0xff8a2a, intensity: 5, speed: 14 * scale, life: [0.25, 0.7], size: [1.4 * scale, 0.2], grav: 2, drag: 4, jitter: 0.4 });
    this.burst(p, { count: 30 * scale | 0, color: 0xffe08a, intensity: 8, speed: 6 * scale, life: [0.1, 0.3], size: [2.2 * scale, 0.4], drag: 6 });
    this.burst(p, { count: 40, color: 0xffc070, intensity: 6, speed: 22 * scale, up: 4, life: [0.4, 1.0], size: [0.2, 0.05], grav: 22, drag: 1.2 });
    this.burst(p, { count: 26 * scale | 0, color: 0x5d5560, glow: false, speed: 5 * scale, up: 3, life: [0.9, 1.8], size: [1.6 * scale, 4.0 * scale], grav: -1.5, drag: 2.5, jitter: 0.8 });
  }
  trail(p, color, size = 0.5) {
    _c.set(color);
    this.glow.emit(p.x, p.y, p.z, rnd(-0.4, 0.4), rnd(-0.4, 0.4), rnd(-0.4, 0.4), _c.r * 4, _c.g * 4, _c.b * 4, rnd(0.15, 0.3), size, 0.05, 0, 2);
  }
  smoke(p, size = 0.6) {
    this.soft.emit(p.x, p.y, p.z, rnd(-0.3, 0.3), rnd(0.5, 1.2), rnd(-0.3, 0.3), 0.75, 0.73, 0.78, rnd(0.6, 1.1), size, size * 3, -0.5, 1.5, 0.55);
  }
  sparkle(p, color) {
    _c.set(color);
    this.glow.emit(p.x + rnd(-0.6, 0.6), p.y + rnd(-0.3, 0.6), p.z + rnd(-0.6, 0.6), 0, rnd(0.8, 2), 0, _c.r * 3, _c.g * 3, _c.b * 3, rnd(0.5, 1), 0.25, 0.02, 0, 0.5);
  }
}
