/* ============================================================
   STICK DUEL ARENA — a 1v1 stick-figure fighting game
   Pure canvas + WebAudio. No libraries, no external assets.
   ============================================================ */
(() => {
'use strict';

/* ---------------- constants ---------------- */
const W = 960, H = 540;
const GROUND = 452;                 // y of the arena floor line (feet rest here)
const ROUND_TIME = 60;              // seconds per round
const WINS_NEEDED = 2;              // best of 3
const GRAVITY = 2000;
const ARENA_MIN = 60, ARENA_MAX = 900;

const ATTACKS = {
  light: { startup: 0.07, active: 0.09, recovery: 0.15, range: 62, dmg: 5,  kb: 130, stun: 0.22, lift: 0 },
  heavy: { startup: 0.21, active: 0.11, recovery: 0.33, range: 74, dmg: 12, kb: 340, stun: 0.42, lift: 150 }
};

/* difficulty per round index (0-based): ramps up every round */
const DIFFS = [
  { speed: 0.72, think: 0.30, block: 0.12, react: 0.10, aggro: 0.42, dmgMul: 0.8 },
  { speed: 0.88, think: 0.21, block: 0.28, react: 0.24, aggro: 0.58, dmgMul: 0.9 },
  { speed: 1.02, think: 0.14, block: 0.44, react: 0.40, aggro: 0.74, dmgMul: 1.0 },
  { speed: 1.10, think: 0.11, block: 0.52, react: 0.50, aggro: 0.82, dmgMul: 1.05 }
];

/* ---------------- canvas ---------------- */
const cvs = document.getElementById('game');
const ctx = cvs.getContext('2d');

/* ---------------- tiny utils ---------------- */
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);

/* ============================================================
   AUDIO — everything synthesized with WebAudio, no files.
   ============================================================ */
const AudioSys = {
  ac: null, master: null, muted: false, bgmTimer: null, beat: 0,
  init() {
    if (this.ac) { if (this.ac.state === 'suspended') this.ac.resume(); return; }
    try {
      this.ac = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ac.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ac.destination);
      this.startBgm();
    } catch (e) { /* audio unavailable — game stays silent */ }
  },
  now() { return this.ac ? this.ac.currentTime : 0; },
  env(gainNode, t, a, peak, d) {
    gainNode.gain.setValueAtTime(0.0001, t);
    gainNode.gain.exponentialRampToValueAtTime(peak, t + a);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  },
  tone(freqA, freqB, dur, type, vol, delay = 0) {
    if (!this.ac || this.muted) return;
    const t = this.now() + delay;
    const o = this.ac.createOscillator(), g = this.ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freqA, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, freqB), t + dur);
    this.env(g, t, 0.005, vol, dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.05);
  },
  noise(dur, vol, freqA, freqB, type = 'bandpass', delay = 0) {
    if (!this.ac || this.muted) return;
    const t = this.now() + delay;
    const len = Math.max(1, (dur + 0.05) * this.ac.sampleRate);
    const buf = this.ac.createBuffer(1, len, this.ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = this.ac.createBufferSource(); src.buffer = buf;
    const f = this.ac.createBiquadFilter(); f.type = type;
    f.frequency.setValueAtTime(freqA, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(40, freqB), t + dur);
    const g = this.ac.createGain();
    this.env(g, t, 0.004, vol, dur);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + dur + 0.05);
  },
  swing(heavy) { this.noise(heavy ? 0.16 : 0.09, heavy ? 0.20 : 0.12, heavy ? 900 : 1400, 220); },
  hit(heavy) {
    this.noise(heavy ? 0.14 : 0.08, heavy ? 0.5 : 0.3, 3000, 500);
    this.tone(heavy ? 160 : 220, 60, heavy ? 0.16 : 0.1, 'square', heavy ? 0.35 : 0.2);
  },
  block() { this.tone(1200, 900, 0.06, 'square', 0.16); this.noise(0.05, 0.12, 4000, 2500, 'highpass'); },
  jump() { this.tone(280, 620, 0.14, 'sine', 0.12); },
  dash() { this.noise(0.12, 0.1, 700, 1800); },
  step() { this.noise(0.03, 0.03, 500, 300, 'lowpass'); },
  bell() { this.tone(1560, 1560, 0.5, 'sine', 0.22); this.tone(2093, 2093, 0.4, 'sine', 0.1, 0.01); },
  countBeep(final) { this.tone(final ? 880 : 440, final ? 880 : 440, final ? 0.3 : 0.12, 'square', 0.14); },
  ko() {
    this.tone(320, 40, 0.7, 'sawtooth', 0.3);
    this.noise(0.5, 0.3, 2500, 200);
    this.cheer();
  },
  cheer() { this.noise(1.1, 0.10, 900, 1400, 'bandpass', 0.05); this.noise(0.8, 0.06, 1600, 1200, 'bandpass', 0.2); },
  startBgm() {
    if (this.bgmTimer || !this.ac) return;
    const bass = [110, 110, 130.8, 98];
    this.bgmTimer = setInterval(() => {
      if (this.muted || !this.ac) return;
      const b = this.beat++;
      this.tone(bass[b % 4], bass[b % 4], 0.16, 'triangle', 0.055);
      if (b % 2 === 0) this.noise(0.03, 0.02, 6000, 6000, 'highpass');
      if (b % 8 === 4) this.noise(0.06, 0.03, 1800, 900);
    }, 240);
  },
  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.5;
    return this.muted;
  }
};

/* ============================================================
   INPUT
   ============================================================ */
const keys = {};
let lastTapL = -9, lastTapR = -9;   // for double-tap dash
const dashQueued = { p: false };

window.addEventListener('keydown', (e) => {
  AudioSys.init();
  if (['KeyA','KeyD','KeyW','KeyS','KeyJ','KeyK','KeyL','Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys[e.code] = true;
  const t = performance.now() / 1000;
  if (e.code === 'KeyA') { if (t - lastTapL < 0.26) dashQueued.p = true; lastTapL = t; }
  if (e.code === 'KeyD') { if (t - lastTapR < 0.26) dashQueued.p = true; lastTapR = t; }
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') dashQueued.p = true;
  if (e.code === 'KeyM') AudioSys.toggleMute();
  if (e.code === 'KeyP' || e.code === 'Escape') Game.togglePause();
  if (e.code === 'Enter' || e.code === 'Space') Game.primaryAction();
  if (e.code === 'KeyR') Game.restartKey();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

let mouse = { x: 0, y: 0, clicked: false };
cvs.addEventListener('mousemove', (e) => {
  const r = cvs.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) * (W / r.width);
  mouse.y = (e.clientY - r.top) * (H / r.height);
});
cvs.addEventListener('click', (e) => {
  AudioSys.init();
  const r = cvs.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) * (W / r.width);
  mouse.y = (e.clientY - r.top) * (H / r.height);
  mouse.clicked = true;
});

/* ============================================================
   PARTICLES
   ============================================================ */
const particles = [];
function spawnSparks(x, y, color, n, power) {
  for (let i = 0; i < n; i++) {
    if (particles.length > 320) return;
    const a = rand(0, Math.PI * 2), sp = rand(60, 340) * power;
    particles.push({ kind: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60,
      life: rand(0.15, 0.4), maxLife: 0.4, color, size: rand(1.5, 3.5) });
  }
}
function spawnDust(x, y, n) {
  for (let i = 0; i < n; i++) {
    if (particles.length > 320) return;
    particles.push({ kind: 'dust', x: x + rand(-14, 14), y, vx: rand(-70, 70), vy: rand(-40, -5),
      life: rand(0.25, 0.55), maxLife: 0.55, color: '#d9c9a3', size: rand(3, 7) });
  }
}
function spawnText(x, y, txt, color) {
  particles.push({ kind: 'text', x, y, vx: 0, vy: -65, life: 0.8, maxLife: 0.8, color, size: 20, txt });
}
function spawnConfetti() {
  const colors = ['#ffd23f', '#ef476f', '#06d6a0', '#118ab2', '#f78c6b'];
  for (let i = 0; i < 90; i++) {
    particles.push({ kind: 'confetti', x: rand(0, W), y: rand(-H * 0.5, -10), vx: rand(-30, 30),
      vy: rand(60, 170), life: rand(1.6, 3), maxLife: 3, color: colors[i % colors.length],
      size: rand(4, 8), rot: rand(0, 6.28), vr: rand(-4, 4) });
  }
}
function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    if (p.kind === 'spark') { p.vy += 700 * dt; }
    if (p.kind === 'dust') { p.vy -= 30 * dt; p.vx *= (1 - 2.4 * dt); }
    if (p.kind === 'confetti') { p.rot += p.vr * dt; p.vx += Math.sin(p.rot * 2) * 14 * dt; }
    p.x += p.vx * dt; p.y += p.vy * dt;
  }
}
function drawParticles() {
  for (const p of particles) {
    const a = clamp(p.life / p.maxLife, 0, 1);
    ctx.globalAlpha = a;
    if (p.kind === 'text') {
      ctx.fillStyle = p.color;
      ctx.font = '800 ' + p.size + 'px Arial';
      ctx.textAlign = 'center';
      ctx.fillText(p.txt, p.x, p.y);
    } else if (p.kind === 'confetti') {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.color; ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    } else {
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (p.kind === 'dust' ? (1.6 - a * 0.6) : a), 0, 6.29); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/* ============================================================
   FIGHTER
   ============================================================ */
let attackSeq = 0;
class Fighter {
  constructor(x, color, name, isPlayer) {
    this.startX = x;
    this.color = color;
    this.name = name;
    this.isPlayer = isPlayer;
    this.reset(1);
  }
  reset(face) {
    this.x = this.startX; this.y = GROUND;
    this.vx = 0; this.vy = 0;
    this.face = face;
    this.hp = 100; this.ghostHp = 100;
    this.state = 'idle';           // idle | attack | hit | ko | win
    this.stateT = 0;
    this.attack = null;            // {type, data, id, hasHit}
    this.blocking = false;
    this.crouching = false;
    this.dashT = 0; this.dashCd = 0; this.dashDir = 0;
    this.animT = rand(0, 10);
    this.stepAcc = 0;
    this.roundsWon = 0;            // note: preserved across rounds by Game (reset there)
    this.dmgDealt = 0;
  }
  get grounded() { return this.y >= GROUND - 0.01; }
  get busy() { return this.state === 'attack' || this.state === 'hit' || this.state === 'ko'; }
  height() { return this.crouching ? 74 : 108; }

  startAttack(type) {
    if (this.busy || this.dashT > 0) return false;
    this.state = 'attack';
    this.stateT = 0;
    this.attack = { type, data: ATTACKS[type], id: ++attackSeq, hasHit: false };
    this.crouching = false;
    this.blocking = false;
    AudioSys.swing(type === 'heavy');
    return true;
  }
  startDash(dir) {
    if (this.busy || this.dashCd > 0 || !this.grounded) return false;
    this.dashT = 0.16; this.dashCd = 0.55; this.dashDir = dir;
    spawnDust(this.x, GROUND, 6);
    AudioSys.dash();
    return true;
  }
  takeHit(from, atkType, dmgMul) {
    const data = ATTACKS[atkType];
    const dir = from.x < this.x ? 1 : -1;
    const facingAttacker = (this.face === 1 && from.x > this.x) || (this.face === -1 && from.x < this.x);
    // heavy swings sail over a crouching fighter
    if (atkType === 'heavy' && this.crouching && this.grounded) {
      spawnText(this.x, this.y - 130, 'DUCKED!', '#7ee2ff');
      return 'whiff';
    }
    let dmg = data.dmg * dmgMul;
    let result = 'hit';
    if (this.blocking && facingAttacker && this.grounded) {
      dmg = 1; result = 'blocked';
      AudioSys.block();
      spawnSparks(this.x + this.face * 20, this.y - 78, '#ffe66d', 7, 0.7);
      this.vx = dir * data.kb * 0.35;
    } else {
      AudioSys.hit(atkType === 'heavy');
      spawnSparks(this.x - dir * 8, this.y - rand(70, 95), atkType === 'heavy' ? '#ffb703' : '#ffffff', atkType === 'heavy' ? 16 : 10, atkType === 'heavy' ? 1.3 : 0.9);
      this.vx = dir * data.kb;
      if (atkType === 'heavy' && this.grounded) this.vy = -data.lift;
      this.blocking = false; this.crouching = false;
      this.state = 'hit'; this.stateT = 0; this.stun = data.stun;
      this.attack = null;
    }
    this.hp = Math.max(0, this.hp - dmg);
    from.dmgDealt += dmg;
    spawnText(this.x, this.y - 138, '-' + Math.round(dmg), result === 'blocked' ? '#ffe66d' : '#ff5964');
    if (this.hp <= 0) { this.state = 'ko'; this.stateT = 0; this.vx = dir * 260; this.vy = -260; }
    return result;
  }
  update(dt, foe) {
    this.stateT += dt;
    this.animT += dt * (Math.abs(this.vx) > 20 && this.grounded ? 2.6 : 1);
    if (this.dashCd > 0) this.dashCd -= dt;
    this.ghostHp = Math.max(this.hp, this.ghostHp - 26 * dt);

    if (this.state === 'ko') {
      this.vy += GRAVITY * dt;
      this.x += this.vx * dt; this.y += this.vy * dt;
      if (this.y > GROUND) { this.y = GROUND; this.vy = 0; this.vx *= 0.8; }
      return;
    }
    if (this.state === 'hit' && this.stateT >= (this.stun || 0.25)) { this.state = 'idle'; this.stateT = 0; }
    if (this.state === 'attack') {
      const d = this.attack.data, total = d.startup + d.active + d.recovery;
      if (this.stateT >= total) { this.state = 'idle'; this.attack = null; this.stateT = 0; }
    }
    if (this.dashT > 0) {
      this.dashT -= dt;
      this.vx = this.dashDir * 780;
      if (Math.random() < 0.5) spawnDust(this.x, GROUND, 1);
    }
    // face the opponent when free and grounded
    if (!this.busy && this.grounded) this.face = foe.x >= this.x ? 1 : -1;
    // physics
    const wasAirborne = !this.grounded;
    this.vy += GRAVITY * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    if (this.y >= GROUND) {
      if (wasAirborne && this.vy > 320) spawnDust(this.x, GROUND, 7);
      this.y = GROUND; this.vy = 0;
    }
    this.x = clamp(this.x, ARENA_MIN, ARENA_MAX);
    // friction when no input drives vx (input code sets vx each frame before update)
    if (this.grounded && this.dashT <= 0 && this.state !== 'hit') this.vx *= Math.pow(0.0001, dt); // fast stop
    if (this.state === 'hit') this.vx *= Math.pow(0.01, dt);
  }
}

/* ============================================================
   CONTROLLERS
   ============================================================ */
function playerControl(p, foe, dt) {
  if (p.busy || p.state === 'ko') return;
  const SPEED = 265;
  const left = keys['KeyA'], right = keys['KeyD'];
  p.crouching = !!keys['KeyS'] && p.grounded;
  p.blocking = !!keys['KeyL'] && p.grounded && !p.crouching;
  if (dashQueued.p) {
    dashQueued.p = false;
    const dir = left ? -1 : (right ? 1 : p.face);
    p.startDash(dir);
  }
  if (p.dashT > 0) return;
  if (!p.crouching && !p.blocking) {
    if (left) p.vx = -SPEED;
    else if (right) p.vx = SPEED;
    if (p.grounded && Math.abs(p.vx) > 30) {
      p.stepAcc += dt * Math.abs(p.vx);
      if (p.stepAcc > 150) { p.stepAcc = 0; AudioSys.step(); }
    }
  }
  if (keys['KeyW'] && p.grounded && !p.crouching) { p.vy = -760; AudioSys.jump(); keys['KeyW'] = false; }
  if (keys['KeyJ']) { p.startAttack('light'); keys['KeyJ'] = false; }
  if (keys['KeyK']) { p.startAttack('heavy'); keys['KeyK'] = false; }
}

/* --- AI: a small state machine whose manners worsen each round --- */
const AI = {
  thinkT: 0, plan: 'approach', planT: 0, blockHoldT: 0,
  reset() { this.thinkT = 0; this.plan = 'approach'; this.planT = 0; this.blockHoldT = 0; },
  control(e, foe, dt, diff) {
    if (e.busy || e.state === 'ko') return;
    const dist = Math.abs(foe.x - e.x);
    const dirTo = foe.x >= e.x ? 1 : -1;
    this.thinkT -= dt; this.planT -= dt;

    // reaction: foe just started an attack nearby — sometimes guard / duck
    if (foe.state === 'attack' && foe.stateT < 0.05 && dist < 110) {
      const r = Math.random();
      if (r < diff.react) { this.plan = 'block'; this.planT = 0.28; this.blockHoldT = 0.28; }
      else if (r < diff.react + 0.18 && foe.attack && foe.attack.type === 'heavy') { this.plan = 'duck'; this.planT = 0.3; }
    }
    if (this.thinkT <= 0) {
      this.thinkT = diff.think * rand(0.7, 1.3);
      const r = Math.random();
      if (dist > 240) this.plan = r < 0.75 ? 'approach' : (r < 0.87 ? 'dashIn' : 'jumpIn');
      else if (dist > 95) this.plan = r < diff.aggro + 0.25 ? 'approach' : (r < 0.8 ? 'retreat' : 'wait');
      else {
        if (r < diff.aggro * 0.55) this.plan = 'light';
        else if (r < diff.aggro) this.plan = 'heavy';
        else if (r < diff.aggro + 0.22) this.plan = 'block';
        else if (r < diff.aggro + 0.34) this.plan = 'retreat';
        else this.plan = 'wait';
      }
      this.planT = rand(0.25, 0.6);
    }

    e.crouching = false; e.blocking = false;
    const SPEED = 258 * diff.speed;
    switch (this.plan) {
      case 'approach': e.vx = dirTo * SPEED; break;
      case 'retreat': e.vx = -dirTo * SPEED * 0.8; break;
      case 'dashIn': if (e.startDash(dirTo)) this.plan = 'approach'; else e.vx = dirTo * SPEED; break;
      case 'jumpIn':
        if (e.grounded) { e.vy = -740; AudioSys.jump(); }
        e.vx = dirTo * SPEED * 1.05; this.plan = 'approach'; break;
      case 'light': if (e.startAttack('light')) this.plan = 'wait'; break;
      case 'heavy': if (e.startAttack('heavy')) this.plan = 'wait'; break;
      case 'block': e.blocking = e.grounded; if (this.planT <= 0) this.plan = 'wait'; break;
      case 'duck': e.crouching = e.grounded; if (this.planT <= 0) this.plan = 'wait'; break;
      default: break; // wait
    }
  }
};

/* ---------------- hit resolution ---------------- */
function resolveHits(a, b, dmgMulForA) {
  // a attacks b
  if (a.state === 'attack' && a.attack && !a.attack.hasHit) {
    const d = a.attack.data;
    const t = a.stateT;
    if (t >= d.startup && t <= d.startup + d.active) {
      const dx = (b.x - a.x) * a.face;
      const dy = Math.abs((b.y - 80) - (a.y - 80));
      if (dx > 8 && dx < d.range + 26 && dy < 95) {
        a.attack.hasHit = true;
        const res = b.takeHit(a, a.attack.type, dmgMulForA);
        if (res === 'hit') {
          Game.onHit(a.attack.type === 'heavy');
        } else if (res === 'blocked') {
          Game.onBlocked();
        }
      }
    }
  }
}

/* ============================================================
   CROWD — pre-generated spectators who bounce when excited
   ============================================================ */
const crowd = [];
{
  const palette = ['#ef476f', '#ffd166', '#06d6a0', '#118ab2', '#f78c6b', '#c77dff', '#8ecae6', '#ffb703'];
  for (let row = 0; row < 5; row++) {
    for (let i = 0; i < 46; i++) {
      crowd.push({ x: 28 + i * 20 + rand(-3, 3), y: 148 + row * 27, c: palette[(Math.random() * palette.length) | 0], ph: rand(0, 6.28) });
    }
  }
}
const clouds = [];
for (let i = 0; i < 6; i++) clouds.push({ x: rand(0, W), y: rand(90, 106), s: rand(0.55, 1.1), v: rand(4, 11) });

/* ============================================================
   GAME STATE MACHINE
   ============================================================ */
const Game = {
  state: 'menu',           // menu | intro | fight | roundEnd | matchEnd
  paused: false,
  round: 1,
  pWins: 0, eWins: 0,
  timer: ROUND_TIME,
  stateT: 0,
  banner: '', bannerSub: '', bannerT: 0,
  shake: 0, hitstop: 0,
  excitement: 0,
  matchTime: 0,
  winner: null,
  buttons: [],

  player: new Fighter(300, '#2563eb', 'YOU', true),
  enemy: new Fighter(660, '#dc2626', 'CPU', false),

  setBanner(txt, sub, dur) { this.banner = txt; this.bannerSub = sub || ''; this.bannerT = dur; this.bannerDur = dur; },
  diff() { return DIFFS[Math.min(this.round - 1, DIFFS.length - 1)]; },

  startMatch() {
    this.pWins = 0; this.eWins = 0; this.round = 1; this.matchTime = 0;
    this.winner = null;
    this.startRound();
  },
  startRound() {
    this.player.reset(1); this.enemy.reset(-1);
    this.player.x = 300; this.enemy.x = 660;
    this.timer = ROUND_TIME;
    this.state = 'intro'; this.stateT = 0; this.paused = false;
    AI.reset();
    this.setBanner('ROUND ' + this.round, this.round >= 3 ? 'Final round — the CPU is furious!' : '', 1.15);
    AudioSys.countBeep(false);
  },
  endRound(winnerFighter, byKO) {
    this.state = 'roundEnd'; this.stateT = 0;
    if (winnerFighter === this.player) this.pWins++; else this.eWins++;
    if (byKO) { AudioSys.ko(); this.shake = Math.max(this.shake, 13); this.excitement = 1; }
    const matchOver = this.pWins >= WINS_NEEDED || this.eWins >= WINS_NEEDED;
    if (byKO) this.setBanner('K.O.!', winnerFighter.name + ' takes the round', 1.9);
    else this.setBanner('TIME UP', winnerFighter.name + ' takes the round', 1.9);
    if (matchOver) this.winner = this.pWins >= WINS_NEEDED ? this.player : this.enemy;
  },
  endMatch() {
    this.state = 'matchEnd'; this.stateT = 0;
    const w = this.winner;
    if (w) { w.state = 'win'; w.stateT = 0; }
    if (w === this.player) { spawnConfetti(); AudioSys.cheer(); }
    AudioSys.bell();
  },
  onHit(heavy) {
    this.shake = Math.max(this.shake, heavy ? 11 : 5);
    this.hitstop = heavy ? 0.085 : 0.04;
    this.excitement = Math.min(1, this.excitement + (heavy ? 0.5 : 0.25));
  },
  onBlocked() { this.shake = Math.max(this.shake, 2.5); },

  togglePause() {
    if (this.state === 'fight' || this.state === 'intro') this.paused = !this.paused;
  },
  primaryAction() {
    if (this.state === 'menu') this.startMatch();
    else if (this.state === 'matchEnd' && this.stateT > 0.6) this.startMatch();
  },
  restartKey() {
    if (this.state === 'matchEnd' || this.state === 'fight' || this.state === 'roundEnd') this.startMatch();
  },

  update(dt) {
    this.stateT += dt;
    this.bannerT = Math.max(0, this.bannerT - dt);
    this.excitement = Math.max(0, this.excitement - dt * 0.25);
    this.shake *= Math.pow(0.001, dt); if (this.shake < 0.1) this.shake = 0;
    for (const c of clouds) { c.x += c.v * dt; if (c.x > W + 90) c.x = -90; }
    updateParticles(dt);
    if (this.paused) return;

    const P = this.player, E = this.enemy;

    switch (this.state) {
      case 'menu': {
        // idle sparring silhouettes behind the menu: fighters bounce in place
        P.animT += dt; E.animT += dt;
        break;
      }
      case 'intro': {
        P.update(0, E); E.update(0, P);
        if (this.stateT >= 1.25 && this.banner !== 'FIGHT!') { this.setBanner('FIGHT!', '', 0.55); AudioSys.countBeep(true); }
        if (this.stateT >= 1.45) { this.state = 'fight'; this.stateT = 0; }
        break;
      }
      case 'fight': {
        this.matchTime += dt;
        this.timer -= dt;
        if (this.hitstop > 0) { this.hitstop -= dt; break; }  // freeze-frame on impact
        playerControl(P, E, dt);
        AI.control(E, P, dt, this.diff());
        P.update(dt, E); E.update(dt, P);
        // body push so fighters cannot overlap
        const minGap = 34;
        if (Math.abs(P.x - E.x) < minGap && Math.abs(P.y - E.y) < 60) {
          const push = (minGap - Math.abs(P.x - E.x)) / 2 * (P.x < E.x ? -1 : 1);
          P.x = clamp(P.x + push, ARENA_MIN, ARENA_MAX);
          E.x = clamp(E.x - push, ARENA_MIN, ARENA_MAX);
        }
        resolveHits(P, E, 1);
        resolveHits(E, P, this.diff().dmgMul);
        if (P.hp <= 0 || E.hp <= 0) {
          this.endRound(P.hp <= 0 ? E : P, true);
        } else if (this.timer <= 0) {
          this.timer = 0;
          this.endRound(P.hp >= E.hp ? P : E, false);
        }
        break;
      }
      case 'roundEnd': {
        P.update(dt, E); E.update(dt, P);
        if (this.stateT >= 2.1) {
          if (this.winner) this.endMatch();
          else { this.round++; this.startRound(); }
        }
        break;
      }
      case 'matchEnd': {
        P.update(dt, E); E.update(dt, P);
        break;
      }
    }
  }
};

/* ============================================================
   RENDERING
   ============================================================ */
function limb(x1, y1, x2, y2, x3, y3) {
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x3, y3); ctx.stroke();
}
function drawFighter(f, time) {
  const face = f.face;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  // shadow
  const hgt = clamp(1 - (GROUND - f.y) / 420, 0.35, 1);
  ctx.fillStyle = 'rgba(60,40,10,0.28)';
  ctx.beginPath(); ctx.ellipse(f.x, GROUND + 8, 32 * hgt, 7 * hgt, 0, 0, 6.29); ctx.fill();

  ctx.strokeStyle = f.color; ctx.fillStyle = f.color;

  if (f.state === 'ko') {
    // lying flat, stars implied by the banner — body along the ground
    const gy = GROUND - 6;
    ctx.lineWidth = 6;
    limb(f.x + face * 4, gy - 4, f.x + face * 22, gy - 12, f.x + face * 40, gy - 2);   // leg A
    limb(f.x + face * 4, gy - 4, f.x + face * 16, gy - 2, f.x + face * 30, gy + 2);    // leg B
    ctx.beginPath(); ctx.moveTo(f.x + face * 4, gy - 5); ctx.lineTo(f.x - face * 22, gy - 7); ctx.stroke(); // torso
    limb(f.x - face * 18, gy - 7, f.x - face * 8, gy + 3, f.x + face * 4, gy + 3);     // arm
    ctx.beginPath(); ctx.arc(f.x - face * 34, gy - 9, 12.5, 0, 6.29);
    ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 4; ctx.stroke();
    ctx.fillStyle = f.color; ctx.fillRect(f.x - face * 34 - 12, gy - 15, 24, 5);      // headband
    return;
  }

  const crouch = f.crouching;
  const hipY = f.y - (crouch ? 30 : 46);
  let lean = face * (crouch ? 7 : 2);
  if (f.state === 'hit') lean = -face * 9;
  if (f.dashT > 0) lean = f.dashDir * 12;
  if (f.state === 'attack' && f.attack) {
    const d = f.attack.data, t = f.stateT;
    if (t < d.startup) lean = -face * 6;
    else if (t < d.startup + d.active) lean = face * (f.attack.type === 'heavy' ? 13 : 8);
  }
  const shX = f.x + lean, shY = hipY - (crouch ? 34 : 44);   // shoulder
  const headX = shX + lean * 0.5, headY = shY - 17;

  // feet
  let f1, f2;
  const air = !f.grounded;
  if (air) { f1 = { x: f.x + face * 16, y: f.y - 16 }; f2 = { x: f.x - face * 8, y: f.y - 24 }; }
  else if (crouch) { f1 = { x: f.x + face * 20, y: f.y }; f2 = { x: f.x - face * 18, y: f.y }; }
  else if (Math.abs(f.vx) > 25) {
    const s = Math.sin(f.animT * 7) * 17;
    f1 = { x: f.x + s, y: f.y - Math.max(0, Math.cos(f.animT * 7)) * 5 };
    f2 = { x: f.x - s, y: f.y - Math.max(0, -Math.cos(f.animT * 7)) * 5 };
  } else {
    const b = Math.sin(f.animT * 2.2) * 1.6;   // idle breathing
    f1 = { x: f.x + face * 14, y: f.y }; f2 = { x: f.x - face * 14, y: f.y };
    f.shYOff = b;
  }
  const knee1 = { x: (f.x + f1.x) / 2 + face * 6, y: (hipY + f1.y) / 2 + 2 };
  const knee2 = { x: (f.x + f2.x) / 2 + face * 4, y: (hipY + f2.y) / 2 + 2 };

  ctx.lineWidth = 6;
  // back arm + back leg (slightly transparent for depth)
  ctx.globalAlpha = 0.75;
  limb(f.x, hipY, knee2.x, knee2.y, f2.x, f2.y);
  ctx.globalAlpha = 1;
  // torso
  ctx.beginPath(); ctx.moveTo(f.x, hipY); ctx.lineTo(shX, shY); ctx.stroke();
  // front leg
  limb(f.x, hipY, knee1.x, knee1.y, f1.x, f1.y);

  // arms
  let a1, a2; // hands
  const guard1 = { x: shX + face * 24, y: shY + 0 }, guard2 = { x: shX + face * 15, y: shY + 11 };
  if (f.state === 'win') { a1 = { x: shX + face * 10, y: shY - 32 }; a2 = { x: shX - face * 8, y: shY - 30 }; }
  else if (f.blocking) { a1 = { x: shX + face * 15, y: shY - 6 }; a2 = { x: shX + face * 15, y: shY + 10 }; }
  else if (f.state === 'hit') { a1 = { x: shX - face * 15, y: shY - 13 }; a2 = { x: shX - face * 5, y: shY + 17 }; }
  else if (f.state === 'attack' && f.attack) {
    const d = f.attack.data, t = f.stateT;
    const ext = f.attack.type === 'heavy' ? d.range + 22 : d.range + 14;
    if (t < d.startup) { const k = t / d.startup; a1 = { x: shX - face * 14 * k, y: shY - 10 * k }; }
    else if (t < d.startup + d.active) a1 = { x: shX + face * ext, y: shY - 3 };
    else { const k = 1 - (t - d.startup - d.active) / d.recovery; a1 = { x: shX + face * ext * Math.max(0, k), y: shY - 3 }; }
    a2 = guard2;
  }
  else if (crouch) { a1 = { x: shX + face * 20, y: shY + 15 }; a2 = { x: shX + face * 10, y: shY + 19 }; }
  else { a1 = guard1; a2 = guard2; }
  const elb = (hand, up) => ({ x: (shX + hand.x) / 2 + face * 3, y: (shY + hand.y) / 2 + (up ? -3 : 6) });
  ctx.globalAlpha = 0.75;
  limb(shX, shY, elb(a2, false).x, elb(a2, false).y, a2.x, a2.y);
  ctx.globalAlpha = 1;
  limb(shX, shY, elb(a1, true).x, elb(a1, true).y, a1.x, a1.y);

  // head + headband + eye
  ctx.beginPath(); ctx.arc(headX, headY, 12.5, 0, 6.29);
  ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = f.color; ctx.stroke();
  ctx.fillStyle = f.color;
  ctx.fillRect(headX - 12.5, headY - 8, 25, 5.5);
  ctx.beginPath(); ctx.arc(headX + face * 5, headY + 2, 1.9, 0, 6.29); ctx.fillStyle = '#17233c'; ctx.fill();
}

/* ---------------- scene ---------------- */
function drawScene(time) {
  // sky
  const sky = ctx.createLinearGradient(0, 0, 0, 340);
  sky.addColorStop(0, '#6db3e8'); sky.addColorStop(1, '#d8f1f7');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, 340);
  // sun
  ctx.save(); ctx.translate(862, 64); ctx.rotate(time * 0.05);
  ctx.fillStyle = 'rgba(255,209,63,0.35)';
  for (let i = 0; i < 8; i++) { ctx.rotate(Math.PI / 4); ctx.fillRect(-3, -58, 6, 20); }
  ctx.restore();
  ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.arc(862, 64, 27, 0, 6.29); ctx.fill();
  ctx.fillStyle = '#ffe680'; ctx.beginPath(); ctx.arc(862, 64, 21, 0, 6.29); ctx.fill();
  // clouds
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  for (const c of clouds) {
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, 34 * c.s, 13 * c.s, 0, 0, 6.29);
    ctx.ellipse(c.x + 22 * c.s, c.y + 3, 24 * c.s, 10 * c.s, 0, 0, 6.29);
    ctx.ellipse(c.x - 24 * c.s, c.y + 4, 20 * c.s, 9 * c.s, 0, 0, 6.29);
    ctx.fill();
  }
  // flag poles + pennants
  for (let i = 0; i < 7; i++) {
    const x = 60 + i * 140;
    ctx.fillStyle = '#5b4a2f'; ctx.fillRect(x, 66, 4, 46);
    ctx.fillStyle = i % 2 ? '#ef476f' : '#118ab2';
    ctx.beginPath(); ctx.moveTo(x + 4, 68); ctx.lineTo(x + 30, 75 + Math.sin(time * 3 + i) * 2); ctx.lineTo(x + 4, 82); ctx.fill();
  }
  // stands
  const tiers = ['#8d6e63', '#a1887f', '#8d6e63', '#a1887f', '#795548'];
  for (let r = 0; r < 5; r++) { ctx.fillStyle = tiers[r]; ctx.fillRect(0, 118 + r * 27, W, 27); }
  ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(0, 112, W, 6);
  // crowd
  const bounceAmp = 1.5 + Game.excitement * 5;
  for (const c of crowd) {
    const b = Math.abs(Math.sin(time * (2.4 + Game.excitement * 3) + c.ph)) * bounceAmp;
    ctx.fillStyle = c.c;
    ctx.beginPath(); ctx.arc(c.x, c.y - b, 5.4, 0, 6.29); ctx.fill();
    ctx.fillRect(c.x - 5, c.y + 4 - b, 10, 8);
  }
  // barrier wall
  ctx.fillStyle = '#6d4c41'; ctx.fillRect(0, 253, W, 30);
  ctx.fillStyle = '#ffd23f'; ctx.fillRect(0, 253, W, 5);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '800 17px Arial'; ctx.textAlign = 'center';
  ctx.fillText('★ STICK DUEL ARENA ★', W / 2, 275);
  // ground
  const gnd = ctx.createLinearGradient(0, 283, 0, H);
  gnd.addColorStop(0, '#e8cf9e'); gnd.addColorStop(1, '#c9a86a');
  ctx.fillStyle = gnd; ctx.fillRect(0, 283, W, H - 283);
  // duel ring
  ctx.fillStyle = 'rgba(183,121,31,0.20)';
  ctx.beginPath(); ctx.ellipse(W / 2, GROUND + 16, 440, 52, 0, 0, 6.29); ctx.fill();
  ctx.strokeStyle = 'rgba(141,90,20,0.5)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.ellipse(W / 2, GROUND + 16, 440, 52, 0, 0, 6.29); ctx.stroke();
  // speckles
  ctx.fillStyle = 'rgba(120,84,30,0.25)';
  for (let i = 0; i < 40; i++) {
    const sx = (i * 173) % W, sy = 300 + ((i * 97) % 220);
    ctx.fillRect(sx, sy, 3, 2);
  }
}

/* ---------------- HUD ---------------- */
function drawBar(x, y, w, f, alignRight) {
  ctx.fillStyle = 'rgba(10,16,32,0.75)';
  ctx.fillRect(x - 3, y - 3, w + 6, 28);
  ctx.fillStyle = '#3a0d12'; ctx.fillRect(x, y, w, 22);
  const gw = w * clamp(f.ghostHp / 100, 0, 1);
  const hw = w * clamp(f.hp / 100, 0, 1);
  ctx.fillStyle = '#ff8fa3';
  if (alignRight) ctx.fillRect(x + w - gw, y, gw, 22); else ctx.fillRect(x, y, gw, 22);
  const hue = f.hp * 1.2; // 120 green -> 0 red
  ctx.fillStyle = 'hsl(' + hue + ',85%,52%)';
  if (alignRight) ctx.fillRect(x + w - hw, y, hw, 22); else ctx.fillRect(x, y, hw, 22);
  ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(x, y, w, 7);
  ctx.fillStyle = '#fff'; ctx.font = '800 14px Arial';
  ctx.textAlign = alignRight ? 'right' : 'left';
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(10,16,32,0.65)';
  const nameX = alignRight ? x + w : x;
  ctx.strokeText(f.name, nameX, y - 8);
  ctx.fillText(f.name, nameX, y - 8);
  // round pips
  const wins = f === Game.player ? Game.pWins : Game.eWins;
  for (let i = 0; i < WINS_NEEDED; i++) {
    const px = alignRight ? x + w - 12 - i * 22 : x + 12 + i * 22;
    ctx.beginPath(); ctx.arc(px, y + 40, 7, 0, 6.29);
    ctx.fillStyle = i < wins ? '#ffd23f' : 'rgba(255,255,255,0.3)'; ctx.fill();
    ctx.strokeStyle = 'rgba(10,16,32,0.8)'; ctx.lineWidth = 2; ctx.stroke();
  }
}
function drawHUD() {
  drawBar(26, 26, 372, Game.player, false);
  drawBar(W - 26 - 372, 26, 372, Game.enemy, true);
  // timer
  ctx.fillStyle = 'rgba(10,16,32,0.8)';
  ctx.fillRect(W / 2 - 34, 14, 68, 50);
  ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 2; ctx.strokeRect(W / 2 - 34, 14, 68, 50);
  ctx.fillStyle = Game.timer <= 10 && Game.state === 'fight' ? '#ff5964' : '#fff';
  ctx.font = '800 30px Arial'; ctx.textAlign = 'center';
  ctx.fillText(String(Math.max(0, Math.ceil(Game.timer))), W / 2, 51);
  ctx.fillStyle = '#eaf1ff'; ctx.font = '700 12px Arial';
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(10,16,32,0.65)';
  ctx.strokeText('ROUND ' + Game.round, W / 2, 80);
  ctx.fillText('ROUND ' + Game.round, W / 2, 80);
  if (AudioSys.muted) {
    ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.font = '700 12px Arial'; ctx.textAlign = 'right';
    ctx.fillText('MUTED (M)', W - 12, H - 10);
  }
}

/* ---------------- banners & overlays ---------------- */
function drawBanner() {
  if (Game.bannerT <= 0 || !Game.banner) return;
  const dur = Game.bannerDur || 1;
  const age = dur - Game.bannerT;
  const inK = clamp(age / 0.18, 0, 1);
  const outK = clamp(Game.bannerT / 0.25, 0, 1);
  const scale = 0.6 + 0.4 * (1 - Math.pow(1 - inK, 3));
  ctx.save();
  ctx.globalAlpha = Math.min(inK, outK);
  ctx.translate(W / 2, 200); ctx.scale(scale, scale);
  ctx.font = '900 64px Arial'; ctx.textAlign = 'center';
  ctx.lineWidth = 10; ctx.strokeStyle = 'rgba(10,16,32,0.85)';
  ctx.strokeText(Game.banner, 0, 0);
  ctx.fillStyle = Game.banner === 'FIGHT!' ? '#ffd23f' : (Game.banner === 'K.O.!' ? '#ff5964' : '#ffffff');
  ctx.fillText(Game.banner, 0, 0);
  if (Game.bannerSub) {
    ctx.font = '700 20px Arial'; ctx.lineWidth = 6;
    ctx.strokeText(Game.bannerSub, 0, 36); ctx.fillStyle = '#dbe7ff'; ctx.fillText(Game.bannerSub, 0, 36);
  }
  ctx.restore();
}
function button(x, y, w, h, label, action) {
  const hover = mouse.x >= x && mouse.x <= x + w && mouse.y >= y && mouse.y <= y + h;
  ctx.fillStyle = hover ? '#ffd23f' : 'rgba(255,210,63,0.88)';
  ctx.strokeStyle = '#7a5200'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#23180a'; ctx.font = '800 21px Arial'; ctx.textAlign = 'center';
  ctx.fillText(label, x + w / 2, y + h / 2 + 7);
  Game.buttons.push({ x, y, w, h, action });
  if (hover) cvs.style.cursor = 'pointer';
}
function drawMenu() {
  ctx.fillStyle = 'rgba(8,12,26,0.55)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.font = '900 68px Arial';
  ctx.lineWidth = 12; ctx.strokeStyle = 'rgba(10,16,32,0.9)';
  ctx.strokeText('STICK DUEL', W / 2, 128); ctx.strokeText('ARENA', W / 2, 198);
  ctx.fillStyle = '#ffd23f'; ctx.fillText('STICK DUEL', W / 2, 128);
  ctx.fillStyle = '#ffffff'; ctx.fillText('ARENA', W / 2, 198);
  ctx.font = '600 18px Arial'; ctx.fillStyle = '#dbe7ff';
  ctx.fillText('Best of 3 rounds · 60 seconds each · the CPU gets meaner every round', W / 2, 238);
  button(W / 2 - 120, 268, 240, 56, '▶  START MATCH', () => Game.startMatch());
  ctx.font = '600 16px Arial'; ctx.fillStyle = '#e8eefc';
  const lines = [
    'A / D move      W jump      S crouch (duck under heavy swings)',
    'J light attack      K heavy attack      L block (chip damage only)',
    'Shift or double-tap A/D to dash      P pause      M mute'
  ];
  lines.forEach((l, i) => ctx.fillText(l, W / 2, 372 + i * 26));
  ctx.font = '600 14px Arial'; ctx.fillStyle = '#9fb4dd';
  ctx.fillText('Tip: heavy attacks deal big damage but whiff over a crouching rival.', W / 2, 462);
}
function drawMatchEnd() {
  ctx.fillStyle = 'rgba(8,12,26,0.62)'; ctx.fillRect(0, 0, W, H);
  const won = Game.winner === Game.player;
  ctx.textAlign = 'center';
  ctx.font = '900 72px Arial';
  ctx.lineWidth = 12; ctx.strokeStyle = 'rgba(10,16,32,0.9)';
  const txt = won ? 'VICTORY!' : 'DEFEAT';
  ctx.strokeText(txt, W / 2, 170);
  ctx.fillStyle = won ? '#ffd23f' : '#ff5964'; ctx.fillText(txt, W / 2, 170);
  ctx.font = '700 22px Arial'; ctx.fillStyle = '#fff';
  ctx.fillText('Rounds  ' + Game.pWins + ' — ' + Game.eWins, W / 2, 222);
  ctx.font = '600 17px Arial'; ctx.fillStyle = '#c6d4f2';
  ctx.fillText('Match time ' + Game.matchTime.toFixed(1) + 's   ·   Damage dealt ' + Math.round(Game.player.dmgDealt), W / 2, 254);
  ctx.fillText(won ? 'The crowd goes wild. Champion of the arena!' : 'The CPU keeps the crown... this time.', W / 2, 282);
  button(W / 2 - 200, 316, 190, 52, '↻ PLAY AGAIN', () => Game.startMatch());
  button(W / 2 + 10, 316, 190, 52, 'MENU', () => { Game.state = 'menu'; Game.player.reset(1); Game.enemy.reset(-1); });
}
function drawPaused() {
  ctx.fillStyle = 'rgba(8,12,26,0.6)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.font = '900 54px Arial'; ctx.fillStyle = '#fff';
  ctx.fillText('PAUSED', W / 2, 210);
  button(W / 2 - 170, 250, 160, 50, 'RESUME', () => { Game.paused = false; });
  button(W / 2 + 10, 250, 160, 50, 'RESTART', () => Game.startMatch());
  ctx.font = '600 15px Arial'; ctx.fillStyle = '#c6d4f2';
  ctx.fillText('Press P to resume', W / 2, 340);
}

/* ---------------- render root ---------------- */
let elapsed = 0;
function render() {
  Game.buttons = [];
  cvs.style.cursor = 'default';
  ctx.save();
  if (Game.shake > 0.2) ctx.translate(rand(-Game.shake, Game.shake) * 0.5, rand(-Game.shake, Game.shake) * 0.5);
  drawScene(elapsed);
  drawFighter(Game.enemy, elapsed);
  drawFighter(Game.player, elapsed);
  drawParticles();
  ctx.restore();
  if (Game.state !== 'menu') drawHUD();
  drawBanner();
  if (Game.state === 'menu') drawMenu();
  if (Game.state === 'matchEnd') drawMatchEnd();
  if (Game.paused) drawPaused();
  if (mouse.clicked) {
    mouse.clicked = false;
    for (const b of Game.buttons) {
      if (mouse.x >= b.x && mouse.x <= b.x + b.w && mouse.y >= b.y && mouse.y <= b.y + b.h) { AudioSys.init(); b.action(); break; }
    }
  }
}

/* ---------------- demo mode (?demo=1): CPU drives both, for screenshots ---------------- */
const DEMO = /[?&]demo=1/.test(location.search);
const demoAI = { t: 0 };
function demoControl(p, foe, dt) {
  demoAI.t -= dt;
  p.crouching = false; p.blocking = false;
  const dist = Math.abs(foe.x - p.x), dir = foe.x >= p.x ? 1 : -1;
  if (demoAI.t <= 0) {
    demoAI.t = rand(0.2, 0.45);
    demoAI.plan = dist > 90 ? 'approach' : (Math.random() < 0.5 ? 'light' : (Math.random() < 0.4 ? 'heavy' : 'wait'));
  }
  if (demoAI.plan === 'approach') p.vx = dir * 250;
  else if (demoAI.plan === 'light') p.startAttack('light');
  else if (demoAI.plan === 'heavy') p.startAttack('heavy');
}
if (DEMO) {
  const origUpdate = Game.update.bind(Game);
  Game.update = function (dt) {
    if (this.state === 'menu') this.startMatch();
    if (this.state === 'fight' && this.hitstop <= 0) demoControl(this.player, this.enemy, dt);
    origUpdate(dt);
  };
}

/* ---------------- main loop ---------------- */
let lastTs = 0;
function loop(ts) {
  requestAnimationFrame(loop);
  if (!lastTs) lastTs = ts;
  let dt = (ts - lastTs) / 1000;
  lastTs = ts;
  dt = Math.min(dt, 0.033);
  elapsed += dt;
  Game.update(dt);
  render();
}
requestAnimationFrame(loop);

/* ---------------- debug / test hooks ---------------- */
window.SDA = {
  Game,
  player: Game.player,
  enemy: Game.enemy,
  startMatch: () => Game.startMatch(),
  setHP: (who, v) => { (who === 'enemy' ? Game.enemy : Game.player).hp = v; },
  state: () => ({ state: Game.state, round: Game.round, pWins: Game.pWins, eWins: Game.eWins,
    php: Game.player.hp, ehp: Game.enemy.hp, timer: Game.timer, winner: Game.winner ? Game.winner.name : null })
};
})();
