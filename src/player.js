import * as THREE from 'three';

export const TUNE = {
  speed: 8.6, accelGround: 75, accelAir: 22, turnMax: 3.1, turnAccel: 16,
  gravity: 32, jumpV: 11.8, coyote: 0.12, jumpBuffer: 0.14,
  dashSpeed: 25, dashTime: 0.17, dashCd: 1.4,
  halfH: 0.5, radius: 0.45,
};
const FEET = TUNE.halfH + TUNE.radius; // center -> feet

const _v = new THREE.Vector3();

export class Player {
  constructor(game, idx, color, accent, name) {
    this.game = game; this.idx = idx; this.name = name;
    this.color = new THREE.Color(color); this.accent = new THREE.Color(accent);
    this.colorHex = '#' + this.color.getHexString();
    const { world, RAPIER } = game;
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 5, 0));
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(TUNE.halfH, TUNE.radius).setFriction(0), this.body);
    game.register(this.collider, { type: 'player', player: this });
    this.cc = world.createCharacterController(0.04);
    this.cc.enableAutostep(0.55, 0.25, false);
    this.cc.enableSnapToGround(0.45);
    this.cc.setMaxSlopeClimbAngle((52 * Math.PI) / 180);
    this.cc.setMinSlopeSlideAngle((58 * Math.PI) / 180);
    this.cc.setApplyImpulsesToDynamicBodies(true);
    this.cc.setCharacterMass(4);
    this.cc.setSlideEnabled(true);

    this.pos = new THREE.Vector3(); this.prevPos = new THREE.Vector3(); this.renderPos = new THREE.Vector3();
    this.vel = new THREE.Vector3(); this.knock = new THREE.Vector3();
    this.yaw = 0; this.prevYaw = 0; this.turnVel = 0; this.renderYaw = 0;
    this.buildModel();
    this.resetMatchStats();
  }

  resetMatchStats() {
    this.kills = 0; this.deaths = 0; this.shots = 0; this.hits = 0; this.dmgDealt = 0; this.streak = 0; this.bestStreak = 0;
  }

  // ---------------------------------------------------------------- model
  buildModel() {
    const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.45, metalness: 0.1, flatShading: true, ...o });
    this.mats = {
      main: mat(this.color, { roughness: 0.35, metalness: 0.15 }),
      white: mat(0xf4efe8, { roughness: 0.4 }),
      dark: mat(0x2c2f3d, { roughness: 0.5, metalness: 0.6 }),
      glow: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: this.accent, emissiveIntensity: 3.2 }),
    };
    const M = this.mats;
    const root = (this.root = new THREE.Group());
    const model = (this.model = new THREE.Group()); root.add(model);
    const add = (geo, m, x, y, z, parent = model) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };

    // legs (pivot at hip)
    this.legs = [];
    for (const sx of [-0.2, 0.2]) {
      const hip = new THREE.Group(); hip.position.set(sx, 0.62, 0); model.add(hip);
      add(new THREE.CapsuleGeometry(0.12, 0.3, 3, 8), M.dark, 0, -0.25, 0, hip);
      const foot = add(new THREE.BoxGeometry(0.26, 0.16, 0.38), M.main, 0, -0.52, 0.06, hip);
      foot.castShadow = true;
      this.legs.push(hip);
    }
    const torso = (this.torso = new THREE.Group()); torso.position.y = 0.62; model.add(torso);
    const body = add(new THREE.CapsuleGeometry(0.4, 0.38, 4, 12), M.main, 0, 0.42, 0, torso);
    body.scale.set(1, 1, 0.88);
    add(new THREE.BoxGeometry(0.46, 0.34, 0.2), M.white, 0, 0.42, 0.28, torso);
    add(new THREE.BoxGeometry(0.52, 0.56, 0.3), M.dark, 0, 0.5, -0.4, torso); // backpack
    add(new THREE.BoxGeometry(0.08, 0.36, 0.05), M.glow, -0.14, 0.5, -0.56, torso);
    add(new THREE.BoxGeometry(0.08, 0.36, 0.05), M.glow, 0.14, 0.5, -0.56, torso);
    // head
    const head = (this.head = new THREE.Group()); head.position.y = 1.05; torso.add(head);
    add(new THREE.SphereGeometry(0.34, 14, 10), M.white, 0, 0, 0, head).scale.set(1.05, 0.92, 1);
    const visor = add(new THREE.BoxGeometry(0.5, 0.16, 0.2), M.glow, 0, 0.02, 0.24, head);
    visor.castShadow = false;
    add(new THREE.CylinderGeometry(0.02, 0.02, 0.32, 5), M.dark, 0.16, 0.42, -0.05, head);
    add(new THREE.SphereGeometry(0.07, 8, 6), M.glow, 0.16, 0.6, -0.05, head);
    // shoulders / arms
    add(new THREE.SphereGeometry(0.16, 10, 8), M.white, -0.46, 0.62, 0, torso);
    add(new THREE.SphereGeometry(0.16, 10, 8), M.white, 0.46, 0.62, 0, torso);
    add(new THREE.SphereGeometry(0.12, 8, 6), M.dark, -0.4, 0.42, 0.42, torso);
    // gun
    const gun = (this.gun = new THREE.Group()); gun.position.set(0.42, 0.45, 0.32); torso.add(gun);
    add(new THREE.BoxGeometry(0.2, 0.24, 0.62), M.dark, 0, 0, 0.1, gun);
    add(new THREE.BoxGeometry(0.22, 0.1, 0.4), M.main, 0, 0.15, 0.05, gun);
    add(new THREE.CylinderGeometry(0.07, 0.08, 0.42, 8), M.white, 0, 0.02, 0.55, gun).rotation.x = Math.PI / 2;
    add(new THREE.BoxGeometry(0.05, 0.05, 0.5), M.glow, 0.11, 0.02, 0.15, gun);
    this.heatStrip = add(new THREE.BoxGeometry(0.05, 0.05, 0.5), M.glow, -0.11, 0.02, 0.15, gun);
    this.muzzle = new THREE.Object3D(); this.muzzle.position.set(0, 0.02, 0.82); gun.add(this.muzzle);
    // muzzle flash
    const flashMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(this.accent).multiplyScalar(6), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.flash = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), flashMat);
    this.flash.position.copy(this.muzzle.position); this.flash.visible = false; gun.add(this.flash);
    // shield bubble (spawn protection)
    this.shield = new THREE.Mesh(new THREE.SphereGeometry(1.25, 20, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(this.accent).multiplyScalar(1.6), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.shield.position.y = 0.95; root.add(this.shield);
    // overdrive aura
    this.aura = new THREE.Mesh(new THREE.TorusGeometry(0.7, 0.05, 6, 24), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe066).multiplyScalar(4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.aura.rotation.x = Math.PI / 2; this.aura.position.y = 0.1; this.aura.visible = false; root.add(this.aura);

    this.flashables = [M.main, M.white, M.dark];
    this.game.scene.add(root);
    this.anim = { phase: 0, squash: 0, squashV: 0, recoil: 0, hitFlash: 0, lean: 0, roll: 0 };
  }

  // ---------------------------------------------------------------- spawn / state
  spawn(p, yaw) {
    this.pos.set(p.x, p.y, p.z); this.prevPos.copy(this.pos); this.renderPos.copy(this.pos);
    this.body.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
    this.body.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
    this.yaw = this.prevYaw = this.renderYaw = yaw; this.turnVel = 0;
    this.vel.set(0, 0, 0); this.knock.set(0, 0, 0);
    this.hp = 100; this.alive = true; this.invuln = 2.2; this.respawnT = 0;
    this.heat = 0; this.overheated = false; this.fireCd = 0.3; this.rockets = 0; this.overdrive = 0;
    this.dashCd = 0; this.dashT = 0; this.dashDir = new THREE.Vector3();
    this.grounded = false; this.coyoteT = 0; this.jumpBufT = 0; this.airT = 0;
    this.inWater = false; this.lastAttacker = null; this.lastHurtT = 0; this.fallDeath = false;
    this.root.visible = true;
    this.anim.squash = -0.3; this.anim.squashV = 0;
  }

  hide() {
    this.alive = false;
    this.root.visible = false;
    const far = { x: this.idx * 10, y: -200, z: 0 };
    this.body.setTranslation(far, true);
    this.body.setNextKinematicTranslation(far);
  }

  forward(out = _v) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }

  // ---------------------------------------------------------------- fixed-step movement
  step(dt, input, events) {
    if (!this.alive) return;
    this.prevPos.copy(this.pos); this.prevYaw = this.yaw;

    // turning with ramped acceleration for precise taps
    const turnIn = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const friction = this.aimFriction ? 0.55 : 1;
    const targetTurn = turnIn * TUNE.turnMax * friction;
    this.turnVel += (targetTurn - this.turnVel) * Math.min(1, dt * TUNE.turnAccel);
    this.yaw += this.turnVel * dt;

    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const rx = -fz, rz = fx;
    const fIn = (input.fwd ? 1 : 0) - (input.back ? 1 : 0);
    const sIn = (input.strafeR ? 1 : 0) - (input.strafeL ? 1 : 0);
    let wx = fx * fIn + rx * sIn, wz = fz * fIn + rz * sIn;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; }

    // timers
    this.dashCd = Math.max(0, this.dashCd - dt);
    this.invuln = Math.max(0, this.invuln - dt);
    if (this.overdrive > 0) this.overdrive = Math.max(0, this.overdrive - dt);

    // dash
    if (input.dashPressed && this.dashCd <= 0) {
      input.dashPressed = false;
      if (wl > 0.1) this.dashDir.set(wx, 0, wz).normalize(); else this.dashDir.set(fx, 0, fz);
      this.dashT = TUNE.dashTime; this.dashCd = TUNE.dashCd;
      if (!this.grounded && this.vel.y < 2) this.vel.y = 2;
      events.push({ type: 'dash', p: this });
    }
    input.dashPressed = false;

    const speed = TUNE.speed * (this.inWater ? 0.62 : 1) * (this.overdrive > 0 ? 1.12 : 1);
    if (this.dashT > 0) {
      this.dashT -= dt;
      this.vel.x = this.dashDir.x * TUNE.dashSpeed; this.vel.z = this.dashDir.z * TUNE.dashSpeed;
      if (this.dashT <= 0) { this.vel.x *= 0.45; this.vel.z *= 0.45; }
    } else {
      const acc = (this.grounded ? TUNE.accelGround : TUNE.accelAir) * dt;
      const tx = wx * speed, tz = wz * speed;
      const dx = tx - this.vel.x, dz = tz - this.vel.z, dl = Math.hypot(dx, dz);
      if (dl <= acc) { this.vel.x = tx; this.vel.z = tz; } else { this.vel.x += (dx / dl) * acc; this.vel.z += (dz / dl) * acc; }
    }

    // jump with coyote time + buffer
    this.coyoteT = this.grounded ? TUNE.coyote : this.coyoteT - dt;
    this.jumpBufT = input.jumpPressed ? TUNE.jumpBuffer : this.jumpBufT - dt;
    input.jumpPressed = false;
    if (this.jumpBufT > 0 && this.coyoteT > 0) {
      this.vel.y = TUNE.jumpV * (this.inWater ? 0.8 : 1);
      this.coyoteT = 0; this.jumpBufT = 0; this.grounded = false;
      this.anim.squash = -0.28;
      events.push({ type: 'jump', p: this });
    }

    // gravity: snappier fall, variable jump height
    let g = TUNE.gravity;
    if (this.vel.y < 0) g *= 1.45; else if (!input.jump && this.dashT <= 0) g *= 1.9;
    if (this.dashT > 0) g *= 0.25;
    this.vel.y = Math.max(-42, this.vel.y - g * dt);

    // knockback decays
    const kd = Math.exp(-dt * (this.grounded ? 7 : 2.2));
    this.knock.multiplyScalar(kd);

    const desired = { x: (this.vel.x + this.knock.x) * dt, y: this.vel.y * dt, z: (this.vel.z + this.knock.z) * dt };
    this.cc.computeColliderMovement(this.collider, desired);
    const mv = this.cc.computedMovement();
    const wasGrounded = this.grounded;
    this.grounded = this.cc.computedGrounded();

    if (this.vel.y > 0 && desired.y > 0.001 && mv.y < desired.y * 0.3) this.vel.y = 0; // bonk ceiling
    if (this.grounded && this.vel.y < 0) {
      if (!wasGrounded && this.airT > 0.12) events.push({ type: 'land', p: this, v: -this.vel.y });
      this.vel.y = -1.5;
    }
    this.airT = this.grounded ? 0 : this.airT + dt;
    // kill horizontal velocity into walls (prevents sticky speed build-up)
    if (dt > 0 && this.dashT <= 0) {
      const ax = mv.x / dt - this.knock.x, az = mv.z / dt - this.knock.z;
      if (Math.abs(ax) < Math.abs(this.vel.x) - 1) this.vel.x = ax;
      if (Math.abs(az) < Math.abs(this.vel.z) - 1) this.vel.z = az;
    }

    this.pos.x += mv.x; this.pos.y += mv.y; this.pos.z += mv.z;
    this.body.setNextKinematicTranslation({ x: this.pos.x, y: this.pos.y, z: this.pos.z });

    // water check
    const feetY = this.pos.y - FEET;
    this.inWater = false;
    for (const p of this.game.level.ponds) {
      if (Math.hypot(this.pos.x - p.x, this.pos.z - p.z) < p.r + 2 && feetY < p.level) { this.inWater = true; break; }
    }
    if (this.pos.y < -18) { this.fallDeath = true; }
  }

  get center() { return _v.set(this.pos.x, this.pos.y + 0.25, this.pos.z); }

  // ---------------------------------------------------------------- render-time animation
  animate(dt, alpha) {
    if (!this.alive) return;
    this.renderPos.lerpVectors(this.prevPos, this.pos, alpha);
    let dy = this.yaw - this.prevYaw;
    this.renderYaw = this.prevYaw + dy * alpha;
    this.root.position.set(this.renderPos.x, this.renderPos.y - FEET, this.renderPos.z);
    this.root.rotation.y = this.renderYaw;

    const A = this.anim;
    const hs = Math.hypot(this.vel.x, this.vel.z);
    const sr = Math.min(1.3, hs / TUNE.speed);
    if (this.grounded) A.phase += dt * 11.5 * sr;
    const sw = Math.sin(A.phase);
    if (this.grounded) {
      this.legs[0].rotation.x = sw * 0.8 * sr; this.legs[1].rotation.x = -sw * 0.8 * sr;
      this.torso.position.y = 0.62 + Math.abs(Math.cos(A.phase)) * 0.07 * sr;
    } else {
      const t = this.vel.y > 0 ? 0.6 : -0.3;
      this.legs[0].rotation.x += (t - this.legs[0].rotation.x) * Math.min(1, dt * 10);
      this.legs[1].rotation.x += (-t * 0.5 - this.legs[1].rotation.x) * Math.min(1, dt * 10);
    }
    // lean into movement + roll into turns
    const fwdSpeed = this.vel.x * Math.sin(this.yaw) + this.vel.z * Math.cos(this.yaw);
    const sideSpeed = this.vel.x * -Math.cos(this.yaw) + this.vel.z * Math.sin(this.yaw);
    A.lean += (fwdSpeed * 0.022 + (this.dashT > 0 ? 0.25 : 0) - A.lean) * Math.min(1, dt * 10);
    A.roll += (-this.turnVel * 0.07 - sideSpeed * 0.02 - A.roll) * Math.min(1, dt * 10);
    this.model.rotation.set(A.lean, 0, A.roll);
    // squash & stretch spring
    A.squashV += (-A.squash * 260 - A.squashV * 16) * dt;
    A.squash += A.squashV * dt;
    const sq = Math.max(-0.4, Math.min(0.4, A.squash));
    this.model.scale.set(1 + sq * 0.5, 1 - sq, 1 + sq * 0.5);
    // recoil
    A.recoil = Math.max(0, A.recoil - dt * 8);
    this.gun.position.z = 0.32 - A.recoil * 0.18;
    this.gun.rotation.x = -A.recoil * 0.25;
    this.flash.visible = A.recoil > 0.75;
    if (this.flash.visible) { this.flash.scale.setScalar(0.8 + Math.random() * 0.8); this.flash.rotation.z = Math.random() * 6; }
    // hit flash
    A.hitFlash = Math.max(0, A.hitFlash - dt * 6);
    for (const m of this.flashables) m.emissive.setRGB(A.hitFlash * 2.2, A.hitFlash * 2.2, A.hitFlash * 2.2);
    // heat glow on gun strip
    const h = this.heat;
    this.mats.glow.emissiveIntensity = 3.2;
    this.heatStrip.material = this.heatStrip.material; // shared glow
    this.heatStrip.scale.z = 0.2 + h * 0.8;
    // shield flicker
    this.shield.visible = this.invuln > 0 && (this.invuln > 0.6 || Math.floor(this.invuln * 14) % 2 === 0);
    if (this.shield.visible) this.shield.rotation.y += dt * 2;
    this.aura.visible = this.overdrive > 0;
    if (this.aura.visible) { this.aura.rotation.z += dt * 4; this.aura.position.y = 0.1 + (Math.sin(performance.now() * 0.006) * 0.5 + 0.5) * 1.6; }
  }
}
