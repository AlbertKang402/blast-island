import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

const $ = (s, r = document) => r.querySelector(s);
const _p = new THREE.Vector3(), _q = new THREE.Vector3();
const CAUSE = { blaster: '블래스터', head: '헤드샷', rocket: '로켓', barrel: '폭발물', fall: '낙사' };

export class HUD {
  constructor(game) {
    this.game = game;
    this.root = $('#phuds');
    this.ph = [0, 1].map((i) => this.buildPlayer(i));
    this.rects = [{ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1, h: 1 }];
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'feeditem';
    Object.assign(this.toastEl.style, { position: 'absolute', left: '50%', top: '22%', transform: 'translateX(-50%)', fontSize: '20px', opacity: 0, background: 'rgba(255,217,61,.92)', color: '#2a1a00' });
    $('#hud').appendChild(this.toastEl);
  }

  buildPlayer(i) {
    const el = document.createElement('div');
    el.className = `phud p${i}`;
    el.innerHTML = `
      <div class="vignette"></div>
      <div class="floaters"></div>
      <div class="enemytag"><span class="en"></span><div class="eb"><i></i></div></div>
      <div class="offarrow"></div>
      <div class="crosshair"><i></i><i></i><i></i><i></i><i></i></div>
      <div class="hitmarker"><i></i><i></i><i></i><i></i></div>
      <div class="dmgdir"></div>
      <div class="label"></div>
      <div class="callout"></div>
      <div class="bl"><div class="hp-num"><span>100</span><small>HP</small></div><div class="hpwrap"><div class="hp-trail"></div><div class="hp-fill"></div></div></div>
      <div class="br"><div class="wname">블래스터</div><div class="heat"><i></i></div><div class="rockets"></div><div class="dash"><span>대시</span><div class="bar"><i></i></div></div><div class="od hidden">오버드라이브 0</div></div>
      <div class="death"><div class="big">처치됨</div><div class="sub"></div><div class="cnt"></div></div>`;
    this.root.appendChild(el);
    const q = (s) => el.querySelector(s);
    const arcs = [];
    for (let k = 0; k < 4; k++) { const a = document.createElement('div'); a.className = 'arc'; q('.dmgdir').appendChild(a); arcs.push({ el: a, t: 1, from: new THREE.Vector3() }); }
    return {
      el, vignette: q('.vignette'), floaters: q('.floaters'), enemytag: q('.enemytag'), en: q('.enemytag .en'), eb: q('.enemytag .eb i'),
      arrow: q('.offarrow'), cross: q('.crosshair'), hitm: q('.hitmarker'), label: q('.label'), callout: q('.callout'),
      hpNum: q('.hp-num span'), hpWrap: q('.hpwrap'), hpFill: q('.hp-fill'), hpTrail: q('.hp-trail'),
      wname: q('.wname'), heat: q('.heat'), heatI: q('.heat i'), rockets: q('.rockets'), dash: q('.dash'), dashI: q('.dash .bar i'), od: q('.od'),
      death: q('.death'), deathSub: q('.death .sub'), deathCnt: q('.death .cnt'),
      arcs, floats: [], trail: 100, trailDelay: 0, flash: 0, lastRockets: -1, crossPos: { x: 0, y: 0 },
    };
  }

  layout(views, W, H, kind) {
    const show = [kind !== 'title', kind === 'split'];
    views.forEach((v, i) => {
      const h = this.ph[i];
      const r = (this.rects[i] = { x: v.x * W, y: (1 - v.y - v.h) * H, w: v.w * W, h: v.h * H });
      Object.assign(h.el.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
      h.el.style.display = show[i] ? '' : 'none';
    });
  }

  startMatch() {
    const g = this.game;
    g.players.forEach((p, i) => {
      const h = this.ph[i];
      h.label.textContent = p.name;
      h.trail = 100; h.flash = 0;
      h.floats.forEach((f) => f.el.remove()); h.floats = [];
      h.arcs.forEach((a) => { a.t = 1; a.el.style.opacity = 0; });
      h.callout.style.opacity = 0;
    });
    $('#sc0').textContent = '0'; $('#sc1').textContent = '0';
    $('#p2name').textContent = g.players[1].name;
    $('#goal').textContent = `목표 ${g.killLimit}킬`;
    $('#feed').innerHTML = '';
  }

  project(world, cam, r, out) {
    _p.copy(world).project(cam);
    out.x = (_p.x * 0.5 + 0.5) * r.w; out.y = (-_p.y * 0.5 + 0.5) * r.h; out.front = _p.z < 1;
    return out;
  }

  update(dt) {
    const g = this.game;
    // timer
    const tEl = $('#timer');
    if (g.timeLimit > 0) {
      const t = Math.ceil(g.matchTime);
      tEl.textContent = g.overtime ? '연장전' : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
      tEl.classList.toggle('urgent', g.overtime || g.matchTime < 10.5);
    } else tEl.textContent = '∞';
    $('#sc0').textContent = g.players[0].kills; $('#sc1').textContent = g.players[1].kills;

    const pos = {};
    for (let i = 0; i < 2; i++) {
      const h = this.ph[i];
      if (h.el.style.display === 'none') continue;
      const p = g.players[i], e = g.players[1 - i], cam = g.cams[i], r = this.rects[i];
      // health
      const hp = Math.max(0, p.alive ? p.hp : 0);
      h.hpNum.textContent = Math.ceil(hp);
      h.hpFill.style.width = hp + '%';
      if (hp < h.trail) { h.trailDelay -= dt; if (h.trailDelay <= 0) h.trail = Math.max(hp, h.trail - dt * 70); } else { h.trail = hp; h.trailDelay = 0.35; }
      h.hpTrail.style.width = h.trail + '%';
      h.hpWrap.classList.toggle('low', hp < 30);
      // weapon
      if (p.rockets > 0) {
        h.wname.textContent = '로켓 런처'; h.heat.style.display = 'none'; h.rockets.style.display = '';
        if (h.lastRockets !== p.rockets) { h.rockets.innerHTML = '<b></b>'.repeat(p.rockets); h.lastRockets = p.rockets; }
      } else {
        h.wname.textContent = p.overheated ? '과열!' : '블래스터'; h.heat.style.display = ''; h.rockets.style.display = 'none'; h.lastRockets = -1;
        h.heatI.style.width = (p.heat * 100).toFixed(1) + '%';
        h.heat.classList.toggle('over', !!p.overheated);
      }
      const dr = 1 - p.dashCd / 1.4;
      h.dashI.style.width = (dr * 100).toFixed(0) + '%';
      h.dash.classList.toggle('ready', dr >= 1);
      h.od.classList.toggle('hidden', !(p.overdrive > 0));
      if (p.overdrive > 0) h.od.textContent = `오버드라이브 ${p.overdrive.toFixed(1)}`;

      // crosshair at the true aim point
      if (p.alive && p.aim) {
        const hit = g.world.castRay(new RAPIER.Ray(p.aim.origin, p.aim.dir), 120, true, undefined, undefined, undefined, p.body);
        _q.copy(p.aim.origin).addScaledVector(p.aim.dir, hit ? hit.toi : 120);
        this.project(_q, cam, r, pos);
        h.crossPos.x += (pos.x - h.crossPos.x) * Math.min(1, dt * 30);
        h.crossPos.y += (pos.y - h.crossPos.y) * Math.min(1, dt * 30);
        h.cross.style.transform = `translate(${h.crossPos.x}px, ${h.crossPos.y}px)`;
        h.hitm.style.transform = h.cross.style.transform;
        h.cross.classList.toggle('locked', !!p.aim.locked);
        h.cross.style.display = '';
      } else h.cross.style.display = 'none';

      // enemy tag / off-screen arrow
      if (e.alive && p.alive) {
        _q.set(e.renderPos.x, e.renderPos.y + 1.45, e.renderPos.z);
        this.project(_q, cam, r, pos);
        const on = pos.front && pos.x > 0 && pos.x < r.w && pos.y > 0 && pos.y < r.h;
        if (on) {
          const d = p.pos.distanceTo(e.pos);
          h.enemytag.style.display = '';
          h.enemytag.style.transform = `translate(${pos.x}px, ${pos.y}px) translate(-50%,-100%) scale(${Math.max(0.65, Math.min(1.1, 14 / d))})`;
          h.en.textContent = e.name;
          h.eb.style.width = Math.max(0, e.hp) + '%';
          h.arrow.style.display = 'none';
        } else {
          h.enemytag.style.display = 'none';
          _p.copy(_q).applyMatrix4(cam.matrixWorldInverse);
          let dx = _p.x, dy = _p.z > 0 ? -Math.abs(_p.z) - Math.abs(_p.y) * 0.2 : _p.y;
          const ang = Math.atan2(dx, dy);
          const rx = r.w / 2 - 50, ry = r.h / 2 - 60;
          const ax = r.w / 2 + Math.sin(ang) * rx, ay = r.h / 2 - Math.cos(ang) * ry;
          h.arrow.style.display = '';
          h.arrow.style.transform = `translate(${ax}px, ${ay}px) rotate(${ang}rad)`;
        }
      } else { h.enemytag.style.display = 'none'; h.arrow.style.display = 'none'; }

      // damage direction arcs
      for (const a of h.arcs) {
        if (a.t >= 1) continue;
        a.t += dt / 1.1;
        const dx = a.from.x - p.pos.x, dz = a.from.z - p.pos.z;
        const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
        const lx = dx * -fz + dz * fx, ly = dx * fx + dz * fz;
        a.el.style.transform = `rotate(${Math.atan2(lx, ly)}rad)`;
        a.el.style.opacity = Math.max(0, 1 - a.t);
      }
      // vignette
      h.flash = Math.max(0, h.flash - dt * 2.5);
      const low = p.alive && hp < 30;
      h.vignette.classList.toggle('low', low && h.flash < 0.2);
      if (!low || h.flash >= 0.2) h.vignette.style.opacity = h.flash;
      // floaters
      for (let k = h.floats.length - 1; k >= 0; k--) {
        const f = h.floats[k];
        f.t += dt;
        if (f.t > 0.85) { f.el.remove(); h.floats.splice(k, 1); continue; }
        this.project(f.pos, cam, r, pos);
        if (!pos.front) { f.el.style.opacity = 0; continue; }
        const pop = f.t < 0.1 ? 0.6 + f.t * 8 : 1.4 - Math.min(0.4, (f.t - 0.1) * 2);
        f.el.style.transform = `translate(${pos.x + f.ox}px, ${pos.y - f.t * 70}px) translate(-50%,-50%) scale(${pop})`;
        f.el.style.opacity = f.t > 0.55 ? 1 - (f.t - 0.55) / 0.3 : 1;
      }
      // death overlay
      h.death.classList.toggle('on', !p.alive && g.state !== 'result');
      if (!p.alive) {
        h.deathSub.innerHTML = p.killedBy ? `<span style="color:${p.killedBy.colorHex}">${p.killedBy.name}</span> 에게 당했습니다` : '자폭!';
        h.deathCnt.textContent = g.state === 'playing' ? `${Math.max(1, Math.ceil(p.respawnT))}초 후 부활` : '';
      }
    }
  }

  // ---------------------------------------------------------------- one-shot feedback
  centerMsg(text, color, dur) {
    const el = $('#center-msg');
    el.textContent = text; el.style.color = color;
    el.animate([
      { opacity: 0, transform: 'translate(-50%,-50%) scale(2.2)' },
      { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.15 },
      { opacity: 1, transform: 'translate(-50%,-50%) scale(1.05)', offset: 0.75 },
      { opacity: 0, transform: 'translate(-50%,-50%) scale(0.9)' },
    ], { duration: dur * 1000, easing: 'ease-out', fill: 'forwards' });
  }
  toast(text) {
    const el = this.toastEl; el.textContent = text;
    el.animate([{ opacity: 0, transform: 'translateX(-50%) translateY(10px)' }, { opacity: 1, transform: 'translateX(-50%) translateY(0)', offset: 0.1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 2200, fill: 'forwards' });
  }
  callout(p, text, dur = 1.2) {
    const el = this.ph[p.idx].callout; el.textContent = text;
    el.animate([
      { opacity: 0, transform: 'translate(-50%,-50%) scale(1.8) rotate(-4deg)' },
      { opacity: 1, transform: 'translate(-50%,-50%) scale(1) rotate(-2deg)', offset: 0.12 },
      { opacity: 1, offset: 0.75 },
      { opacity: 0, transform: 'translate(-50%,-80%) scale(1)' },
    ], { duration: dur * 1000, easing: 'ease-out', fill: 'forwards' });
  }
  hitMarker(p, head, kill) {
    const h = this.ph[p.idx];
    h.hitm.className = 'hitmarker' + (head ? ' head' : '') + (kill ? ' kill' : '');
    h.hitm.animate([{ opacity: 1, scale: kill ? 1.6 : 1.25 }, { opacity: 1, scale: 1, offset: 0.3 }, { opacity: 0, scale: 0.9 }], { duration: kill ? 420 : 220, easing: 'ease-out' });
  }
  damageNumber(p, at, amt, head, self = false) {
    const h = this.ph[p.idx];
    if (h.floats.length > 14) { h.floats[0].el.remove(); h.floats.shift(); }
    const el = document.createElement('div');
    el.className = 'floater' + (head ? ' head' : '') + (self ? ' self' : '');
    el.textContent = amt;
    h.floaters.appendChild(el);
    h.floats.push({ el, pos: at.clone().add(new THREE.Vector3(0, 0.3, 0)), t: 0, ox: (Math.random() - 0.5) * 30 });
  }
  damageTaken(v, from, amt) {
    const h = this.ph[v.idx];
    h.flash = Math.min(0.9, h.flash + 0.25 + amt / 80);
    const a = h.arcs.reduce((m, x) => (x.t > m.t ? x : m), h.arcs[0]);
    a.t = 0; a.from.copy(from);
  }
  feed(killer, victim, cause) {
    const el = document.createElement('div');
    el.className = 'feeditem';
    const cls = (p) => (p.idx === 0 ? 'a' : 'b');
    el.innerHTML = killer
      ? `<span class="${cls(killer)}">${killer.name}</span><span class="w">${CAUSE[cause] || cause}</span><span class="${cls(victim)}">${victim.name}</span>`
      : `<span class="${cls(victim)}">${victim.name}</span><span class="w">${CAUSE[cause] || '자폭'}</span>`;
    const f = $('#feed');
    f.prepend(el);
    while (f.children.length > 4) f.lastChild.remove();
    setTimeout(() => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }).finished.then(() => el.remove()), 4500);
  }
  scoreBump(idx) {
    const el = document.querySelector(`#topbar .s${idx}`);
    el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
  }
}
