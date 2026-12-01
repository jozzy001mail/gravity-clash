'use strict';
/* Gravity Clash — a 2D arena fighter where gravity flips mid-fight.
   Fresh code written for OpenGame Game Jam #1, December 2026.
   Vanilla JS + Canvas 2D, no libraries, no network, no assets. */

// ---------------------------------------------------------------- constants
const ARENA_W = 1280, ARENA_H = 720;
const FLOOR_Y = 650;          // top surface of the floor platform
const CEIL_Y = 70;            // bottom surface of the ceiling platform
const GRAV = 0.55;            // gravity accel per 60fps frame
const MOVE_SPEED = 4.4;
const JUMP_SPEED = 13.5;
const DASH_SPEED = 13;
const DASH_TIME = 0.18, DASH_CD = 0.7, DASH_IFRAMES = 0.18;
const ROUND_TIME = 60;
const WINS_NEEDED = 3;
const AUTO_FLIP_EVERY = 8;    // seconds between automatic gravity flips
const FIGHTER_HH = 55;        // half height of a fighter
const FIGHTER_HW = 26;        // half width of a fighter
const SPIKES = [              // spike strips on both floor and ceiling
  { x0: 70, x1: 230 }, { x0: 1050, x1: 1210 }
];
const SPIKE_DMG = 4, SPIKE_CD = 0.9;
const DEBRIS_DMG = 3;

const ATTACKS = {
  light: { startup: 0.06, active: 0.08, recover: 0.14, dmg: 6,  range: 64, kb: 5,  stun: 0.28 },
  heavy: { startup: 0.16, active: 0.10, recover: 0.30, dmg: 13, range: 80, kb: 10, stun: 0.45 }
};

const DIFFS = {
  // tick: seconds between AI decisions. atkCh: chance to attack when in
  // range (the rest is retreat/block/wait, so the player gets breathing
  // room). heavyShare: share of those attacks that are heavy. dmgMul:
  // damage the AI deals (a learning player should not melt in 14 seconds).
  easy:   { tick: 0.42, blockCh: 0.08, flipCh: 0.00, aggro: 0.45, dashCh: 0.08, atkCh: 0.50, heavyShare: 0.15, dmgMul: 0.75 },
  normal: { tick: 0.34, blockCh: 0.20, flipCh: 0.10, aggro: 0.55, dashCh: 0.15, atkCh: 0.62, heavyShare: 0.20, dmgMul: 0.85 },
  hard:   { tick: 0.14, blockCh: 0.45, flipCh: 0.50, aggro: 0.95, dashCh: 0.45, atkCh: 0.85, heavyShare: 0.30, dmgMul: 1.00 }
};

// ---------------------------------------------------------------- utils
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function rand(a, b) { return a + Math.random() * (b - a); }
function randInt(a, b) { return Math.floor(rand(a, b + 1)); }
function dist2(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }

// ---------------------------------------------------------------- audio
// All sound is synthesized with Web Audio. Nothing is loaded from anywhere.
const AudioSys = {
  ctx: null, master: null, muted: false,
  init() {
    if (this.ctx) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.45;
      this.master.connect(this.ctx.destination);
    } catch (e) { this.ctx = null; }
  },
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); },
  tone(freq, dur, type, vol, slideTo) {
    if (!this.ctx || this.muted) return;
    try {
      const t = this.ctx.currentTime;
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
      g.gain.setValueAtTime(vol || 0.25, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g); g.connect(this.master);
      o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* audio is best-effort */ }
  },
  noise(dur, vol, cutoff) {
    if (!this.ctx || this.muted) return;
    try {
      const t = this.ctx.currentTime;
      const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = this.ctx.createBufferSource(); src.buffer = buf;
      const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff || 1200;
      const g = this.ctx.createGain(); g.gain.value = vol || 0.3;
      src.connect(f); f.connect(g); g.connect(this.master);
      src.start(t);
    } catch (e) { /* audio is best-effort */ }
  },
  play(name) {
    if (this.muted) return;
    switch (name) {
      case 'click': this.tone(820, 0.06, 'square', 0.12); break;
      case 'hitLight': this.noise(0.08, 0.35, 900); this.tone(110, 0.09, 'sine', 0.35, 55); break;
      case 'hitHeavy': this.noise(0.14, 0.5, 600); this.tone(80, 0.16, 'sine', 0.5, 38); break;
      case 'block': this.tone(1250, 0.07, 'square', 0.14, 900); this.noise(0.05, 0.15, 3000); break;
      case 'dash': this.noise(0.12, 0.2, 2400); break;
      case 'flip': this.tone(220, 0.45, 'sine', 0.3, 880); this.noise(0.3, 0.12, 1800); break;
      case 'flipWarn': this.tone(440, 0.12, 'square', 0.12); this.tone(440, 0.12, 'square', 0.12); break;
      case 'bell': this.tone(660, 0.5, 'sine', 0.3); this.tone(990, 0.4, 'sine', 0.18); break;
      case 'ko': this.tone(420, 0.7, 'sawtooth', 0.3, 55); this.noise(0.4, 0.3, 500); break;
      case 'jump': this.tone(300, 0.12, 'sine', 0.12, 520); break;
      case 'spike': this.tone(180, 0.15, 'square', 0.2, 90); break;
      case 'count': this.tone(520, 0.1, 'square', 0.15); break;
    }
  }
};

// ---------------------------------------------------------------- input
const keys = {};              // currently held keys, by e.code
const pressed = {};           // keys pressed this frame (edge-triggered)
const GAME_KEYS = ['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'KeyA', 'KeyD', 'KeyW', 'KeyS', 'KeyF', 'KeyG', 'KeyE', 'KeyK', 'KeyL',
  'Period', 'ShiftRight', 'Enter', 'Escape', 'KeyP', 'KeyM'];

const P1_KEYS = { left: 'KeyA', right: 'KeyD', jump: 'KeyW', block: 'KeyS',
  light: 'KeyF', heavy: 'KeyG', dash: 'Space', flip: 'KeyE' };
const P2_KEYS = { left: 'ArrowLeft', right: 'ArrowRight', jump: 'ArrowUp', block: 'ArrowDown',
  light: 'KeyK', heavy: 'KeyL', dash: 'ShiftRight', flip: 'Period' };

window.addEventListener('keydown', (e) => {
  if (GAME_KEYS.indexOf(e.code) >= 0) e.preventDefault();
  if (!keys[e.code]) pressed[e.code] = true;
  keys[e.code] = true;
  AudioSys.init(); AudioSys.resume();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => {
  for (const k in keys) keys[k] = false;
  if (Game.state === 'fight') Game.pause(true);
});
document.addEventListener('pointerdown', () => {
  AudioSys.init(); AudioSys.resume();
  // Grab keyboard focus for the game document: in an iframe host (the
  // OpenGame preview) Esc/P and the game keys otherwise go to the outer
  // page and the game never sees them.
  try { if (canvas.focus) canvas.focus(); } catch (e) {}
  try { window.focus(); } catch (e) {}
}, true);

// ---------------------------------------------------------------- fighters
function makeFighter(cfg) {
  return {
    name: cfg.name, color: cfg.color, dark: cfg.dark, glow: cfg.glow,
    crest: cfg.crest, // 'fin' or 'antenna'
    x: cfg.x, y: cfg.y, vx: 0, vy: 0, facing: cfg.facing,
    hp: 100, meter: 0, wins: 0,
    grounded: true, blocking: false,
    state: 'idle', stateT: 0, walkPhase: 0,
    attackKind: null, attackT: 0, hasHit: false,
    hitT: 0, dashT: 0, dashCdT: 0, spikeCdT: 0, flipCdT: 0,
    isAI: !!cfg.isAI, aiDiff: cfg.aiDiff || null, aiT: 0, aiPlan: null, aiBlockT: 0,
    ko: false, flashT: 0
  };
}

const P1_STYLE = { name: 'NOVA', color: '#ff7a1a', dark: '#7a2e00', glow: '#ffb37a', crest: 'fin' };
const P2_STYLE = { name: 'VOLT', color: '#19c2ff', dark: '#005a7a', glow: '#8fe3ff', crest: 'antenna' };

function fighterRestY(g) { return g === 1 ? FLOOR_Y - FIGHTER_HH : CEIL_Y + FIGHTER_HH; }

function resetFighter(f, x, facing, g) {
  f.x = x; f.y = fighterRestY(g); f.vx = 0; f.vy = 0; f.facing = facing;
  f.hp = 100; f.meter = 0; f.grounded = true; f.blocking = false;
  f.state = 'idle'; f.stateT = 0; f.attackKind = null; f.attackT = 0; f.hasHit = false;
  f.hitT = 0; f.dashT = 0; f.dashCdT = 0; f.spikeCdT = 0; f.flipCdT = 0;
  f.ko = false; f.flashT = 0; f.aiT = 0; f.aiPlan = null; f.aiBlockT = 0;
}

// Draw one fighter. Local space: +x is facing direction, +y is "down"
// in the fighter's own frame; the whole sprite flips with gravity.
function drawFighter(ctx, f, g, time) {
  ctx.save();
  ctx.translate(f.x, f.y);
  ctx.scale(f.facing, g);
  if (f.ko) ctx.rotate(1.35 * f.facing); // lying flat when knocked out
  const c = f.color, dark = f.dark, glow = f.glow;
  const flash = f.flashT > 0;
  const walk = Math.sin(f.walkPhase) * (f.state === 'walk' ? 1 : 0);
  const lean = f.state === 'dash' ? 0.35 : (f.state === 'walk' ? 0.12 : 0);
  ctx.rotate(lean);

  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  // shadow ellipse on the current ground (drawn in world space below)
  // legs
  ctx.strokeStyle = dark; ctx.lineWidth = 13;
  const legSwing = walk * 14;
  ctx.beginPath(); ctx.moveTo(-6, 18); ctx.lineTo(-8 + legSwing, FIGHTER_HH - 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(6, 18); ctx.lineTo(8 - legSwing, FIGHTER_HH - 2); ctx.stroke();
  // back arm
  ctx.strokeStyle = dark; ctx.lineWidth = 11;
  ctx.beginPath(); ctx.moveTo(-4, -8); ctx.lineTo(-20, 12 - walk * 6); ctx.stroke();
  // torso
  ctx.fillStyle = flash ? '#ffffff' : c;
  roundRect(ctx, -24, -26, 48, 48, 10); ctx.fill();
  ctx.fillStyle = flash ? '#ffffff' : dark;
  roundRect(ctx, -24, 8, 48, 14, 6); ctx.fill();
  // chest light
  ctx.fillStyle = flash ? '#ffffff' : glow;
  ctx.beginPath(); ctx.arc(8, -12, 5, 0, Math.PI * 2); ctx.fill();
  // head
  ctx.fillStyle = flash ? '#ffffff' : c;
  roundRect(ctx, -16, -52, 32, 28, 9); ctx.fill();
  // visor
  ctx.fillStyle = '#101020';
  roundRect(ctx, -2, -46, 16, 8, 4); ctx.fill();
  ctx.fillStyle = flash ? '#ffffff' : glow;
  ctx.fillRect(2, -44, 8, 4);
  // crest
  ctx.fillStyle = flash ? '#ffffff' : glow;
  if (f.crest === 'fin') {
    ctx.beginPath(); ctx.moveTo(-4, -52); ctx.lineTo(10, -66); ctx.lineTo(16, -52); ctx.closePath(); ctx.fill();
  } else {
    ctx.strokeStyle = flash ? '#ffffff' : glow; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(4, -52); ctx.lineTo(4, -66); ctx.stroke();
    ctx.beginPath(); ctx.arc(4, -69, 4, 0, Math.PI * 2); ctx.fill();
  }
  // front arm — pose depends on state
  ctx.strokeStyle = flash ? '#ffffff' : c; ctx.lineWidth = 12;
  if (f.state === 'attack') {
    const ext = f.attackKind === 'heavy' ? 52 : 42;
    const raise = f.attackT < ATTACKS[f.attackKind].startup ? -14 : -4;
    ctx.beginPath(); ctx.moveTo(10, -8); ctx.lineTo(10 + ext, raise); ctx.stroke();
    // fist
    ctx.fillStyle = flash ? '#ffffff' : glow;
    ctx.beginPath(); ctx.arc(10 + ext, raise, 8, 0, Math.PI * 2); ctx.fill();
  } else if (f.state === 'block' || f.blocking) {
    ctx.beginPath(); ctx.moveTo(8, -10); ctx.lineTo(30, -2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(8, 2); ctx.lineTo(30, 6); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.moveTo(8, -8); ctx.lineTo(24, 10 + walk * 6); ctx.stroke();
  }
  // block shield
  if (f.blocking) {
    ctx.strokeStyle = 'rgba(160, 220, 255, 0.75)'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(34, -6, 26, -1.2, 1.2); ctx.stroke();
  }
  ctx.restore();

  // ground shadow in world space
  const groundY = g === 1 ? FLOOR_Y : CEIL_Y;
  const h = clamp(1 - Math.abs(f.y - fighterRestY(g)) / 320, 0.25, 1);
  ctx.save();
  ctx.globalAlpha = 0.35 * h;
  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.ellipse(f.x, g === 1 ? FLOOR_Y + 8 : CEIL_Y - 8, 34 * h, 6 * h, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------------------------------------------------------- particles
const particles = [];
// Dash afterimages: fading silhouettes left behind while dashing, so the
// dash reads clearly on screen instead of a 0.18s blur.
const dashGhosts = [];
function spawnParticles(x, y, n, color, speed, life) {
  for (let i = 0; i < n; i++) {
    if (particles.length > 240) return;
    const a = rand(0, Math.PI * 2), s = rand(speed * 0.3, speed);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: rand(life * 0.5, life), maxLife: life, size: rand(2, 6), color });
  }
}
function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt; p.x += p.vx * dt * 60; p.y += p.vy * dt * 60;
    p.vy += 0.12 * dt * 60;
    if (p.life <= 0) particles.splice(i, 1);
  }
}
function drawParticles(ctx) {
  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
  }
  ctx.globalAlpha = 1;
}

function updateDashGhosts(dt) {
  for (let i = dashGhosts.length - 1; i >= 0; i--) {
    dashGhosts[i].life -= dt;
    if (dashGhosts[i].life <= 0) dashGhosts.splice(i, 1);
  }
}
function drawDashGhosts(ctx) {
  for (const gh of dashGhosts) {
    ctx.save();
    ctx.globalAlpha = 0.35 * clamp(gh.life / gh.maxLife, 0, 1);
    drawFighter(ctx, { name: '', color: gh.color, dark: gh.dark, glow: gh.glow, crest: gh.crest,
      x: gh.x, y: gh.y, facing: gh.facing, hp: 100, meter: 0, wins: 0, grounded: true,
      blocking: false, state: 'dash', stateT: 0, walkPhase: 0, attackKind: null, attackT: 0,
      hasHit: false, hitT: 0, dashT: 0, dashCdT: 0, spikeCdT: 0, flipCdT: 0, isAI: false,
      aiDiff: null, aiT: 0, aiPlan: null, aiBlockT: 0, ko: false, flashT: 0 }, gh.g, Game.time);
    ctx.restore();
  }
}

// Falling debris thrown off by a gravity flip.
const debris = [];
function spawnDebris(g) {
  for (let i = 0; i < 8; i++) {
    // Never drop debris onto a fighter: it must be visible and avoidable,
    // so it only hurts someone who walks underneath it. (Debris falls
    // straight down, so a clear spawn column means no hit unless the
    // fighter moves under it.)
    let x = rand(120, ARENA_W - 120), tries = 0;
    while (tries < 8 && ((Game.p1 && Math.abs(x - Game.p1.x) < 100) || (Game.p2 && Math.abs(x - Game.p2.x) < 100))) {
      x = rand(120, ARENA_W - 120); tries++;
    }
    debris.push({ x, y: g === 1 ? CEIL_Y + rand(0, 60) : FLOOR_Y - rand(0, 60),
      vy: 0, size: rand(8, 16), rot: rand(0, Math.PI), vr: rand(-3, 3), hit: false });
  }
}
function updateDebris(dt, g) {
  for (let i = debris.length - 1; i >= 0; i--) {
    const d = debris[i];
    d.vy += g * 0.35 * dt * 60; d.y += d.vy * dt * 60; d.rot += d.vr * dt;
    if ((g === 1 && d.y > FLOOR_Y - 4) || (g === -1 && d.y < CEIL_Y + 4)) {
      spawnParticles(d.x, g === 1 ? FLOOR_Y : CEIL_Y, 4, '#8b93b8', 2, 0.4);
      debris.splice(i, 1);
    }
  }
}
function drawDebris(ctx) {
  ctx.fillStyle = '#6b7396';
  for (const d of debris) {
    ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(d.rot);
    ctx.fillRect(-d.size / 2, -d.size / 2, d.size, d.size * 0.7);
    ctx.restore();
  }
}

// ---------------------------------------------------------------- game state
const Game = {
  state: 'menu',           // menu | howto | intro | fight | roundEnd | matchEnd | paused
  prevState: 'menu',
  mode: 'cpu',             // cpu | pvp
  diff: 'normal',
  gravity: 1,              // +1 down, -1 up
  flipTimer: AUTO_FLIP_EVERY,
  flipWarned: false,
  flipCdT: 0,              // global cooldown after any flip (no instant re-flip)
  round: 1,
  roundT: ROUND_TIME,
  banner: null, bannerT: 0,
  time: 0, shakeT: 0, shakeMag: 0, slowT: 0,
  p1: null, p2: null,
  winner: null,
  stars: [], buildings: []
};
// Precomputed background scenery (deterministic-ish, made once).
(function initScenery() {
  for (let i = 0; i < 90; i++) Game.stars.push({ x: rand(0, ARENA_W), y: rand(0, ARENA_H), r: rand(0.6, 2), tw: rand(0, 6) });
  let x = 0;
  while (x < ARENA_W) {
    const w = rand(40, 110), h = rand(60, 220);
    Game.buildings.push({ x, w, h, lit: Math.random() < 0.5 });
    x += w + rand(4, 18);
  }
})();

function setBanner(text, sub, dur) {
  Game.banner = { text, sub: sub || '', t: dur || 1.2, max: dur || 1.2 };
  Game.bannerT = dur || 1.2;
}

function startMatch(mode, diff) {
  Game.mode = mode; Game.diff = diff || 'normal';
  Game.gravity = 1;
  Game.round = 1;
  Game.p1 = makeFighter(Object.assign({ x: 380, y: fighterRestY(1), facing: 1, isAI: false }, P1_STYLE));
  Game.p2 = makeFighter(Object.assign({ x: 900, y: fighterRestY(1), facing: -1,
    isAI: mode === 'cpu', aiDiff: Game.diff }, P2_STYLE));
  Game.p1.wins = 0; Game.p2.wins = 0;
  particles.length = 0; debris.length = 0; dashGhosts.length = 0;
  Game.shakeT = 0; Game.slowT = 0;
  startRound(1);
  showOverlay(null);
  // Keyboard focus belongs to the game from here on: in an iframe host the
  // keys otherwise go to the outer page and Esc never reaches the game.
  try { if (canvas.focus) canvas.focus(); } catch (e) {}
}

function startRound(n) {
  Game.round = n;
  Game.roundT = ROUND_TIME;
  Game.flipTimer = AUTO_FLIP_EVERY;
  Game.flipWarned = false;
  Game.gravity = 1;
  Game.slowT = 0; // a KO slow-mo must never bleed into the next round
  resetFighter(Game.p1, 380, 1, 1);
  resetFighter(Game.p2, 900, -1, 1);
  Game.state = 'intro';
  Game.introT = 1.4;
  setBanner('ROUND ' + n, Game.mode === 'cpu'
    ? 'NOVA vs CPU (' + Game.diff + ')'
    : 'NOVA vs VOLT — 2 players', 1.4);
  AudioSys.play('bell');
}

function endRound(winner) {
  if (Game.state !== 'fight') return; // one round end per frame: no double KO
  const loser = winner === Game.p1 ? Game.p2 : Game.p1;
  winner.wins++;
  loser.ko = true; loser.state = 'ko'; loser.hp = 0;
  winner.state = 'win';
  Game.slowT = 0.9;
  Game.shakeMag = 10; Game.shakeT = 0.4;
  AudioSys.play('ko');
  spawnParticles(loser.x, loser.y, 26, '#ffffff', 6, 0.7);
  if (winner.wins >= WINS_NEEDED) {
    Game.state = 'matchEnd';
    Game.winner = winner;
    setBanner(winner.name + ' WINS THE MATCH', winner.wins + ' — ' + loser.wins, 2.2);
    setTimeout(() => showMatchEnd(), 1400);
  } else {
    Game.state = 'roundEnd';
    Game.roundEndT = 2.0;
    setBanner(winner.name + ' TAKES ROUND ' + Game.round,
      winner.name + ' ' + winner.wins + ' — ' + loser.wins + ' ' + loser.name, 2.0);
  }
}

function flipGravity(byPlayer) {
  Game.gravity *= -1;
  Game.flipTimer = AUTO_FLIP_EVERY;
  Game.flipWarned = false;
  Game.flipCdT = 1.5;
  Game.shakeMag = 6; Game.shakeT = 0.35;
  spawnDebris(Game.gravity);
  AudioSys.play('flip');
  showToast('GRAVITY FLIPPED' + (byPlayer ? ' — ' + byPlayer.name : ''));
  // Everyone in the air falls to the other side.
  for (const f of [Game.p1, Game.p2]) {
    if (!f.ko) { f.grounded = false; f.vy = 0; }
  }
}

// ---------------------------------------------------------------- combat
function tryAttack(f, kind) {
  if (f.state === 'attack' || f.state === 'hit' || f.ko) return;
  if (!f.grounded && f.state !== 'jump') return;
  f.blocking = false; // you cannot attack while still blocking
  f.state = 'attack'; f.attackKind = kind; f.attackT = 0; f.hasHit = false;
  f.vx = 0;
}

function attackHitbox(f) {
  const a = ATTACKS[f.attackKind];
  const reach = a.range;
  return { x0: f.facing === 1 ? f.x : f.x - reach, x1: f.facing === 1 ? f.x + reach : f.x,
    y0: f.y - FIGHTER_HH, y1: f.y + FIGHTER_HH };
}

function resolveAttack(att, def) {
  if (att.hasHit) return;
  const a = ATTACKS[att.attackKind];
  if (att.attackT < a.startup || att.attackT > a.startup + a.active) return;
  const hb = attackHitbox(att);
  const overlapX = hb.x1 > def.x - FIGHTER_HW && hb.x0 < def.x + FIGHTER_HW;
  const overlapY = hb.y1 > def.y - FIGHTER_HH && hb.y0 < def.y + FIGHTER_HH;
  if (!overlapX || !overlapY) return;
  att.hasHit = true;
  const facingDef = (att.x - def.x) * def.facing > 0; // defender faces the attacker
  if (def.blocking && facingDef && def.state !== 'hit') {
    def.hp = Math.max(0, def.hp - 1);
    def.meter = clamp(def.meter + 6, 0, 100);
    att.meter = clamp(att.meter + 4, 0, 100);
    AudioSys.play('block');
    spawnParticles(def.x + def.facing * 20, def.y - 10, 6, '#a0dcff', 3, 0.35);
  } else {
    const dmgMul = att.isAI ? (DIFFS[att.aiDiff].dmgMul || 1) : 1;
    def.hp = Math.max(0, def.hp - a.dmg * dmgMul);
    def.meter = clamp(def.meter + 5, 0, 100);
    att.meter = clamp(att.meter + (att.attackKind === 'heavy' ? 14 : 8), 0, 100);
    def.state = 'hit'; def.hitT = a.stun; def.flashT = 0.18;
    def.vx = (def.x >= att.x ? 1 : -1) * a.kb;
    def.vy = Game.gravity * -2.5; // popped slightly against gravity
    def.grounded = false;
    Game.shakeMag = att.attackKind === 'heavy' ? 7 : 3.5; Game.shakeT = 0.22;
    AudioSys.play(att.attackKind === 'heavy' ? 'hitHeavy' : 'hitLight');
    spawnParticles(def.x, def.y - 10, att.attackKind === 'heavy' ? 16 : 9, '#ffd27a', 5, 0.5);
    if (def.hp <= 0) endRound(att);
  }
}

function tryDash(f) {
  if (f.dashCdT > 0 || f.state === 'attack' || f.state === 'hit' || f.ko) return;
  f.blocking = false; // you cannot dash while still blocking
  f.state = 'dash'; f.dashT = DASH_TIME; f.dashCdT = DASH_CD;
  f.vx = f.facing * DASH_SPEED;
  AudioSys.play('dash');
  spawnParticles(f.x, f.y + FIGHTER_HH - 6, 10, f.glow, 2, 0.3);
}

function tryFlip(f) {
  if (f.meter < 100 || f.flipCdT > 0 || Game.flipCdT > 0 || f.ko) return;
  f.meter = 0; f.flipCdT = 1.0;
  flipGravity(f);
}

// ---------------------------------------------------------------- AI
function aiControl(f, opp, dt) {
  const d = DIFFS[f.aiDiff];
  f.aiT -= dt;
  if (f.aiT > 0) return;
  f.aiT = d.tick;
  if (f.state === 'hit' || f.state === 'attack' || f.ko) return;
  const dist = Math.abs(opp.x - f.x);
  // Never stand on spikes: jump out or back off.
  if (f.grounded) {
    for (const s of SPIKES) {
      if (f.x > s.x0 - 10 && f.x < s.x1 + 10) {
        f.aiPlan = Math.random() < 0.6 ? 'jump' : 'retreat';
        return;
      }
    }
  }
  const oppAttacking = opp.state === 'attack' && opp.attackT < ATTACKS[opp.attackKind].startup + ATTACKS[opp.attackKind].active;
  // Block an incoming attack.
  if (oppAttacking && dist < 110 && Math.random() < d.blockCh) { f.aiPlan = 'block'; return; }
  // Flip tactically when the meter is full.
  if (f.meter >= 100 && Math.random() < d.flipCh) { f.aiPlan = 'flip'; return; }
  if (dist > 95) {
    if (Math.random() < d.aggro) {
      f.aiPlan = 'approach';
      if (dist > 320 && Math.random() < d.dashCh) f.aiPlan = 'dash';
    } else {
      f.aiPlan = Math.random() < 0.5 ? 'wait' : 'retreat';
    }
  } else {
    // In range: attack most of the time, but leave real gaps (retreat /
    // block / wait) so a human can react, block and punish.
    const r = Math.random();
    const atk = d.atkCh;
    if (r < atk * (1 - d.heavyShare)) f.aiPlan = 'light';
    else if (r < atk) f.aiPlan = 'heavy';
    else if (r < atk + (1 - atk) * 0.3) f.aiPlan = 'retreat';
    else if (r < atk + (1 - atk) * 0.6) f.aiPlan = 'block';
    else f.aiPlan = 'wait';
  }
}

function aiAct(f, opp, dt) {
  if (!f.aiPlan) return;
  const plan = f.aiPlan;
  if (plan === 'approach') {
    f.facing = opp.x >= f.x ? 1 : -1;
    f.vx = f.facing * MOVE_SPEED * 0.9;
    f.state = 'walk';
  } else if (plan === 'retreat') {
    f.facing = opp.x >= f.x ? 1 : -1;
    f.vx = -f.facing * MOVE_SPEED * 0.8;
    f.state = 'walk';
  } else if (plan === 'dash') {
    f.facing = opp.x >= f.x ? 1 : -1;
    tryDash(f);
    f.aiPlan = null;
  } else if (plan === 'light' || plan === 'heavy') {
    f.facing = opp.x >= f.x ? 1 : -1;
    tryAttack(f, plan);
    f.aiPlan = null;
  } else if (plan === 'flip') {
    tryFlip(f);
    f.aiPlan = null;
  } else if (plan === 'block') {
    f.blocking = true; f.state = 'block';
    f.aiBlockT = 0.3 + Math.random() * 0.25; // hold the guard long enough to matter
    f.aiPlan = 'blockHold';
  } else if (plan === 'blockHold') {
    f.blocking = true;
    f.aiBlockT -= dt;
    if (f.aiBlockT <= 0) { f.blocking = false; f.aiPlan = null; }
  } else if (plan === 'jump') {
    if (f.grounded) {
      f.vy = -Game.gravity * JUMP_SPEED; f.grounded = false; f.state = 'jump';
      AudioSys.play('jump');
    }
    f.aiPlan = null;
  } else if (plan === 'wait') {
    f.vx = 0;
    f.aiPlan = null;
  }
}

// ---------------------------------------------------------------- per-fighter update
function updateFighter(f, opp, k, dt) {
  const dt60 = dt * 60;
  f.stateT += dt; f.flashT = Math.max(0, f.flashT - dt);
  f.dashCdT = Math.max(0, f.dashCdT - dt);
  f.spikeCdT = Math.max(0, f.spikeCdT - dt);
  f.flipCdT = Math.max(0, f.flipCdT - dt);
  if (f.ko) return;

  // Hitstun
  if (f.state === 'hit') {
    f.hitT -= dt;
    f.vx *= Math.pow(0.5, dt * 8); // knockback decays: a heavy hit no longer slides ~260px
    if (f.hitT <= 0) f.state = 'idle';
  }
  // Attack progression
  if (f.state === 'attack') {
    f.attackT += dt;
    const a = ATTACKS[f.attackKind];
    resolveAttack(f, opp);
    if (f.attackT >= a.startup + a.active + a.recover) { f.state = 'idle'; f.attackKind = null; }
  }
  // Dash
  if (f.state === 'dash') {
    f.dashT -= dt;
    dashGhosts.push({ x: f.x, y: f.y, facing: f.facing, color: f.color, dark: f.dark,
      glow: f.glow, crest: f.crest, g: Game.gravity, life: 0.3, maxLife: 0.3 });
    if (dashGhosts.length > 48) dashGhosts.shift();
    if (f.dashT <= 0) { f.state = 'idle'; f.vx = 0; }
  }

  // Input / AI
  if (f.state !== 'attack' && f.state !== 'hit' && f.state !== 'dash') {
    if (f.isAI) {
      aiControl(f, opp, dt);
      aiAct(f, opp, dt);
      if (f.aiPlan !== 'blockHold' && f.aiPlan !== 'block') f.blocking = false;
    } else {
      const left = !!keys[k.left], right = !!keys[k.right];
      f.blocking = !!keys[k.block] && f.grounded;
      if (f.blocking) { f.state = 'block'; f.vx = 0; }
      else if (left || right) {
        f.facing = left ? -1 : 1;
        f.vx = f.facing * MOVE_SPEED;
        f.state = 'walk';
        f.walkPhase += dt * 14;
      } else {
        f.vx = 0;
        if (f.state !== 'jump') f.state = 'idle';
      }
      if (pressed[k.jump] && f.grounded) {
        f.vy = -Game.gravity * JUMP_SPEED; f.grounded = false; f.state = 'jump';
        AudioSys.play('jump');
      }
      if (pressed[k.light]) tryAttack(f, 'light');
      if (pressed[k.heavy]) tryAttack(f, 'heavy');
      if (pressed[k.dash]) tryDash(f);
      if (pressed[k.flip]) tryFlip(f);
    }
  }
  if (f.state === 'walk' && !f.isAI) f.walkPhase += dt * 14;
  if (f.state === 'walk' && f.isAI) f.walkPhase += dt * 12;

  // Neutral fighters face the opponent: no whiffed attacks after crossing over.
  if (f.state === 'idle' && f.grounded && !f.ko) {
    f.facing = opp.x >= f.x ? 1 : -1;
  }

  // Physics
  const g = Game.gravity;
  f.vy += g * GRAV * dt60;
  f.vy = clamp(f.vy, -22, 22);
  f.x += f.vx * dt60;
  f.y += f.vy * dt60;
  f.x = clamp(f.x, 40, ARENA_W - 40);
  // Land on the current ground.
  const rest = fighterRestY(g);
  if (g === 1) {
    if (f.y >= rest) {
      if (!f.grounded && f.vy > 6) spawnParticles(f.x, FLOOR_Y, 4, '#8b93b8', 1.5, 0.3);
      f.y = rest; f.vy = 0; f.grounded = true;
      if (f.state === 'jump') f.state = 'idle';
    } else if (f.y < rest - 2) f.grounded = false;
  } else {
    if (f.y <= rest) {
      if (!f.grounded && f.vy < -6) spawnParticles(f.x, CEIL_Y, 4, '#8b93b8', 1.5, 0.3);
      f.y = rest; f.vy = 0; f.grounded = true;
      if (f.state === 'jump') f.state = 'idle';
    } else if (f.y > rest + 2) f.grounded = false;
  }
  // Keep fighters from overlapping: push apart.
  const dx = f.x - opp.x;
  if (Math.abs(dx) < FIGHTER_HW * 2 && Math.abs(f.y - opp.y) < FIGHTER_HH * 1.6) {
    const push = (FIGHTER_HW * 2 - Math.abs(dx)) / 2 * (dx >= 0 ? 1 : -1);
    f.x += push; opp.x -= push;
    f.x = clamp(f.x, 40, ARENA_W - 40); opp.x = clamp(opp.x, 40, ARENA_W - 40);
  }
  // Spike strips on the current ground. Only a fighter standing on a strip
  // takes damage, and the hit knocks them clean off it: the movement input
  // would otherwise overwrite the knockback velocity and leave them
  // standing on the spikes taking a hit every 0.9s.
  if (f.spikeCdT <= 0 && f.dashT <= 0 && f.grounded) {
    for (const s of SPIKES) {
      if (f.x > s.x0 && f.x < s.x1) {
        const onSpikes = (g === 1 && f.y > FLOOR_Y - FIGHTER_HH - 4) || (g === -1 && f.y < CEIL_Y + FIGHTER_HH + 4);
        if (onSpikes) {
          f.hp = Math.max(0, f.hp - SPIKE_DMG);
          f.spikeCdT = SPIKE_CD;
          const mid = (s.x0 + s.x1) / 2;
          f.x = f.x < mid ? s.x0 - FIGHTER_HW - 2 : s.x1 + FIGHTER_HW + 2;
          f.x = clamp(f.x, 40, ARENA_W - 40);
          f.vx = (f.x < ARENA_W / 2 ? 1 : -1) * 6;
          AudioSys.play('spike');
          spawnParticles(f.x, f.y, 8, '#ff5a5a', 3, 0.4);
          if (f.hp <= 0) endRound(opp);
          break;
        }
      }
    }
  }
  // Debris hits.
  for (let i = debris.length - 1; i >= 0; i--) {
    const d = debris[i];
    if (!d.hit && Math.abs(d.x - f.x) < FIGHTER_HW + 8 && Math.abs(d.y - f.y) < FIGHTER_HH + 8) {
      d.hit = true;
      f.hp = Math.max(0, f.hp - DEBRIS_DMG);
      spawnParticles(d.x, d.y, 6, '#8b93b8', 3, 0.35);
      if (f.hp <= 0) endRound(opp);
    }
  }
  if (f.state === 'block' && !f.blocking && f.state !== 'hit') f.state = 'idle';
}

// ---------------------------------------------------------------- round update
function updateFight(dt) {
  // Automatic gravity flip countdown.
  Game.flipTimer -= dt;
  Game.flipCdT = Math.max(0, Game.flipCdT - dt);
  if (Game.flipTimer <= 1 && !Game.flipWarned) {
    Game.flipWarned = true;
    AudioSys.play('flipWarn');
  }
  if (Game.flipTimer <= 0) flipGravity(null);

  Game.roundT -= dt;
  if (Game.roundT <= 0) {
    const w = Game.p1.hp === Game.p2.hp ? null
      : (Game.p1.hp > Game.p2.hp ? Game.p1 : Game.p2);
    if (w) endRound(w);
    else { // tied round: replay it, no pip
      setBanner('DRAW — ROUND REPLAYED', '', 1.6);
      Game.state = 'roundEnd'; Game.roundEndT = 1.8; Game.replayRound = true;
    }
    return;
  }
  updateFighter(Game.p1, Game.p2, P1_KEYS, dt);
  updateFighter(Game.p2, Game.p1, P2_KEYS, dt);
  updateDebris(dt, Game.gravity);
  updateParticles(dt);
  updateDashGhosts(dt);
  if (Game.slowT > 0) Game.slowT -= dt;
}

// ---------------------------------------------------------------- drawing
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let DPR = 1;

function resizeCanvas() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(window.innerWidth * DPR);
  canvas.height = Math.floor(window.innerHeight * DPR);
}
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

function drawBackground(time) {
  const g = Game.gravity;
  const grad = ctx.createLinearGradient(0, 0, 0, ARENA_H);
  grad.addColorStop(0, '#0d0d2b');
  grad.addColorStop(0.55, '#141238');
  grad.addColorStop(1, '#0a0a1e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, ARENA_W, ARENA_H);
  // stars, drifting slowly in the gravity direction
  for (const s of Game.stars) {
    const y = (s.y + time * 6 * g + ARENA_H * 2) % ARENA_H;
    ctx.globalAlpha = 0.35 + 0.3 * Math.sin(time * 1.5 + s.tw);
    ctx.fillStyle = '#cfd6ff';
    ctx.beginPath(); ctx.arc(s.x, y, s.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // city skyline
  ctx.fillStyle = '#1a1840';
  for (const b of Game.buildings) {
    ctx.fillRect(b.x, 420 - b.h * 0.4, b.w, b.h * 0.4 + 300);
    if (b.lit) {
      ctx.fillStyle = 'rgba(255, 200, 90, 0.5)';
      ctx.fillRect(b.x + b.w * 0.25, 420 - b.h * 0.4 + 14, 6, 8);
      ctx.fillRect(b.x + b.w * 0.6, 420 - b.h * 0.4 + 30, 6, 8);
      ctx.fillStyle = '#1a1840';
    }
  }
  // rotating centre ring
  ctx.save();
  ctx.translate(ARENA_W / 2, ARENA_H / 2);
  ctx.rotate(time * 0.05);
  ctx.strokeStyle = 'rgba(120, 90, 255, 0.16)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(0, 0, 190, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, 150, 0, Math.PI * 1.4); ctx.stroke();
  ctx.restore();
  // drifting grid lines
  ctx.strokeStyle = 'rgba(90, 90, 180, 0.10)';
  ctx.lineWidth = 1;
  const off = (time * 24 * g) % 80;
  for (let x = -80; x < ARENA_W + 80; x += 80) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ARENA_H); ctx.stroke();
  }
  for (let y = off; y < ARENA_H; y += 80) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(ARENA_W, y); ctx.stroke();
  }
}

function drawArena() {
  const g = Game.gravity;
  // ceiling platform
  ctx.fillStyle = '#232347';
  ctx.fillRect(0, 0, ARENA_W, CEIL_Y);
  ctx.fillStyle = '#19c2ff';
  ctx.fillRect(0, CEIL_Y - 4, ARENA_W, 4);
  // floor platform
  ctx.fillStyle = '#232347';
  ctx.fillRect(0, FLOOR_Y, ARENA_W, ARENA_H - FLOOR_Y);
  ctx.fillStyle = '#ff7a1a';
  ctx.fillRect(0, FLOOR_Y, ARENA_W, 4);
  // platform hatching
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let x = 20; x < ARENA_W; x += 60) {
    ctx.fillRect(x, FLOOR_Y + 14, 30, 4);
    ctx.fillRect(x, CEIL_Y - 18, 30, 4);
  }
  // spike strips on both surfaces
  ctx.fillStyle = '#ff5a5a';
  for (const s of SPIKES) {
    for (let x = s.x0; x < s.x1; x += 18) {
      ctx.beginPath(); ctx.moveTo(x, FLOOR_Y); ctx.lineTo(x + 9, FLOOR_Y - 24); ctx.lineTo(x + 18, FLOOR_Y); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x, CEIL_Y); ctx.lineTo(x + 9, CEIL_Y + 24); ctx.lineTo(x + 18, CEIL_Y); ctx.closePath(); ctx.fill();
    }
  }
  // gravity direction arrows at the arena edges
  ctx.fillStyle = g === 1 ? '#ff7a1a' : '#19c2ff';
  const dir = g === 1 ? 1 : -1;
  for (const x of [28, ARENA_W - 28]) {
    ctx.beginPath();
    ctx.moveTo(x, ARENA_H / 2 + dir * 16);
    ctx.lineTo(x - 12, ARENA_H / 2 - dir * 10);
    ctx.lineTo(x + 12, ARENA_H / 2 - dir * 10);
    ctx.closePath(); ctx.fill();
  }
}

function drawBar(x, y, w, h, frac, color, border) {
  ctx.fillStyle = '#0c0c22';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x + 2, y + 2, Math.max(0, (w - 4) * clamp(frac, 0, 1)), h - 4);
  ctx.strokeStyle = border || 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);
}

function drawHUD() {
  const p1 = Game.p1, p2 = Game.p2;
  if (!p1 || !p2) return;
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  // names
  ctx.font = 'bold 18px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = p1.color; ctx.fillText('NOVA', 40, 20);
  ctx.fillStyle = p2.color; ctx.textAlign = 'right'; ctx.fillText('VOLT', ARENA_W - 40, 20);
  ctx.textAlign = 'left';
  // health bars
  drawBar(40, 28, 520, 22, p1.hp / 100, p1.hp > 50 ? '#37d67a' : p1.hp > 25 ? '#ffb02e' : '#ff4d4d');
  drawBar(ARENA_W - 560, 28, 520, 22, p2.hp / 100, p2.hp > 50 ? '#37d67a' : p2.hp > 25 ? '#ffb02e' : '#ff4d4d');
  // round pips
  for (let i = 0; i < WINS_NEEDED; i++) {
    ctx.fillStyle = i < p1.wins ? p1.color : '#33335c';
    ctx.beginPath(); ctx.arc(52 + i * 22, 64, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = i < p2.wins ? p2.color : '#33335c';
    ctx.beginPath(); ctx.arc(ARENA_W - 52 - i * 22, 64, 7, 0, Math.PI * 2); ctx.fill();
  }
  // meter bars
  drawBar(40, 76, 260, 9, p1.meter / 100, p1.meter >= 100 ? '#ffd94d' : p1.color, 'rgba(255,255,255,0.3)');
  drawBar(ARENA_W - 300, 76, 260, 9, p2.meter / 100, p2.meter >= 100 ? '#ffd94d' : p2.color, 'rgba(255,255,255,0.3)');
  ctx.font = 'bold 11px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = p1.meter >= 100 ? '#ffd94d' : '#8b93b8';
  ctx.fillText(p1.meter >= 100 ? 'FLIP READY — press E' : 'METER', 40, 100);
  ctx.textAlign = 'right';
  ctx.fillStyle = p2.meter >= 100 ? '#ffd94d' : '#8b93b8';
  ctx.fillText(p2.meter >= 100 ? 'FLIP READY — press .' : 'METER', ARENA_W - 40, 100);
  ctx.textAlign = 'left';
  // timer
  ctx.fillStyle = '#0c0c22';
  ctx.fillRect(ARENA_W / 2 - 42, 22, 84, 46);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 2;
  ctx.strokeRect(ARENA_W / 2 - 42, 22, 84, 46);
  ctx.font = 'bold 30px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = Game.roundT <= 10 ? '#ff5a5a' : '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(String(Math.max(0, Math.ceil(Game.roundT))), ARENA_W / 2, 56);
  ctx.textAlign = 'left';
  // auto-flip countdown bar
  const fw = 84, frac = clamp(Game.flipTimer / AUTO_FLIP_EVERY, 0, 1);
  ctx.fillStyle = '#0c0c22';
  ctx.fillRect(ARENA_W / 2 - fw / 2, 74, fw, 8);
  ctx.fillStyle = Game.flipTimer <= 1 ? '#ff5a5a' : '#7a5cff';
  ctx.fillRect(ARENA_W / 2 - fw / 2 + 1, 75, Math.max(0, (fw - 2) * frac), 6);
  ctx.font = 'bold 10px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = '#8b93b8'; ctx.textAlign = 'center';
  ctx.fillText(Game.flipWarned ? 'FLIP!' : 'AUTO-FLIP', ARENA_W / 2, 96);
  ctx.textAlign = 'left';
}

function drawBanner() {
  if (!Game.banner) return;
  const b = Game.banner;
  const p = 1 - clamp(b.t / b.max, 0, 1); // 0..1 progress
  const scale = p < 0.15 ? 0.7 + p / 0.15 * 0.3 : 1;
  const alpha = b.t < 0.3 ? b.t / 0.3 : 1;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.translate(ARENA_W / 2, ARENA_H / 2 - 40);
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.font = '900 64px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#7a5cff'; ctx.shadowBlur = 28;
  ctx.fillText(b.text, 0, 0);
  ctx.shadowBlur = 0;
  if (b.sub) {
    ctx.font = 'bold 22px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = '#c9d2ff';
    ctx.fillText(b.sub, 0, 40);
  }
  ctx.restore();
  ctx.textAlign = 'left';
}

function render(time) {
  // Fill the whole canvas, then draw the arena letterboxed inside it.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#070714';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const s = Math.min(canvas.width / ARENA_W, canvas.height / ARENA_H);
  const ox = (canvas.width - ARENA_W * s) / 2;
  const oy = (canvas.height - ARENA_H * s) / 2;
  const shx = Game.shakeT > 0 ? rand(-1, 1) * Game.shakeMag : 0;
  const shy = Game.shakeT > 0 ? rand(-1, 1) * Game.shakeMag : 0;
  ctx.setTransform(s, 0, 0, s, ox + shx * s, oy + shy * s);
  drawBackground(time);
  drawArena();
  drawDebris(ctx);
  drawDashGhosts(ctx);
  if (Game.p1 && Game.p2 && Game.state !== 'menu' && Game.state !== 'howto') {
    drawFighter(ctx, Game.p1, Game.gravity, time);
    drawFighter(ctx, Game.p2, Game.gravity, time);
  }
  drawParticles(ctx);
  if (Game.p1 && Game.p2 && (Game.state === 'intro' || Game.state === 'fight' || Game.state === 'roundEnd' || Game.state === 'matchEnd' || Game.state === 'paused')) {
    drawHUD();
  }
  if (Game.banner && Game.state !== 'menu') drawBanner();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---------------------------------------------------------------- main loop
let lastT = 0;
function tick(t) {
  requestAnimationFrame(tick);
  const now = t / 1000;
  let dt = Math.min(now - (lastT || now), 1 / 30);
  lastT = now;
  Game.time += dt;
  Game.shakeT = Math.max(0, Game.shakeT - dt);
  if (Game.banner) {
    Game.banner.t -= dt;
    if (Game.banner.t <= 0) Game.banner = null;
  }
  const slow = Game.slowT > 0 ? 0.35 : 1;
  if (Game.state === 'intro') {
    Game.introT -= dt;
    updateParticles(dt);
    if (Game.introT <= 0) {
      Game.state = 'fight';
      setBanner('FIGHT!', '', 0.7);
      AudioSys.play('count');
    }
  } else if (Game.state === 'fight') {
    updateFight(dt * slow);
  } else if (Game.state === 'roundEnd') {
    Game.roundEndT -= dt;
    updateParticles(dt);
    if (Game.roundEndT <= 0) {
      if (Game.replayRound) { Game.replayRound = false; startRound(Game.round); }
      else startRound(Game.round + 1);
    }
  } else {
    updateParticles(dt);
    updateDashGhosts(dt);
  }
  // menu keyboard navigation
  if (Game.state === 'menu') {
    if (pressed['ArrowDown'] || pressed['ArrowUp']) {
      const btns = menuButtons();
      let i = btns.indexOf(document.activeElement);
      i = pressed['ArrowDown'] ? (i + 1) % btns.length : (i - 1 + btns.length) % btns.length;
      btns[i].focus();
    }
    if (pressed['Enter'] || pressed['Space']) {
      const el = document.activeElement;
      if (el && el.tagName === 'BUTTON') el.click();
      else { const b = menuButtons()[0]; if (b) b.click(); }
    }
  }
  if ((pressed['Escape'] || pressed['KeyP']) && (Game.state === 'fight' || Game.state === 'intro' || Game.state === 'paused')) {
    if (Game.state === 'paused') resumeGame(); else Game.pause();
  }
  if (pressed['KeyM']) toggleMute();
  render(Game.time);
  for (const k in pressed) delete pressed[k];
}

// ---------------------------------------------------------------- DOM wiring
const menuEl = document.getElementById('menu');
const howtoEl = document.getElementById('howto');
const pauseEl = document.getElementById('pause');
const matchEndEl = document.getElementById('matchEnd');
const toastEl = document.getElementById('toast');
let toastTimer = null;

function showOverlay(name) {
  for (const el of [menuEl, howtoEl, pauseEl, matchEndEl]) el.classList.add('hidden');
  if (name === 'menu') menuEl.classList.remove('hidden');
  else if (name === 'howto') howtoEl.classList.remove('hidden');
  else if (name === 'pause') pauseEl.classList.remove('hidden');
  else if (name === 'matchEnd') matchEndEl.classList.remove('hidden');
}
function menuButtons() {
  return Array.from(menuEl.querySelectorAll('button'));
}
function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 1600);
}
function showMatchEnd() {
  const w = Game.winner;
  if (!w) return;
  document.getElementById('winnerText').textContent = w.name + ' WINS';
  document.getElementById('matchScore').textContent =
    w.name + ' ' + w.wins + ' — ' + (w === Game.p1 ? Game.p2.wins : Game.p1.wins) + ' ' +
    (w === Game.p1 ? Game.p2.name : Game.p1.name);
  showOverlay('matchEnd');
}

Game.pause = function (fromBlur) {
  if (Game.state !== 'fight' && Game.state !== 'intro') return;
  Game.prevState = Game.state;
  Game.state = 'paused';
  showOverlay('pause');
};
function resumeGame() {
  if (Game.state !== 'paused') return;
  Game.state = Game.prevState || 'fight';
  showOverlay(null);
}
function toggleMute() {
  AudioSys.muted = !AudioSys.muted;
  document.getElementById('soundBtn').textContent = 'Sound: ' + (AudioSys.muted ? 'Off' : 'On');
}
function backToMenu() {
  Game.state = 'menu';
  Game.p1 = null; Game.p2 = null; Game.banner = null; Game.winner = null;
  showOverlay('menu');
  const b = menuButtons()[0];
  if (b) b.focus();
}

document.querySelectorAll('#menu button[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    AudioSys.init(); AudioSys.resume(); AudioSys.play('click');
    if (document.activeElement) document.activeElement.blur();
    startMatch(btn.getAttribute('data-mode'), btn.getAttribute('data-diff') || 'normal');
  });
});
document.getElementById('howtoBtn').addEventListener('click', () => {
  AudioSys.play('click'); Game.state = 'howto'; showOverlay('howto');
});
document.getElementById('howtoBack').addEventListener('click', () => {
  AudioSys.play('click'); Game.state = 'menu'; showOverlay('menu');
});
document.getElementById('soundBtn').addEventListener('click', () => {
  AudioSys.init(); toggleMute();
});
document.getElementById('resumeBtn').addEventListener('click', () => { AudioSys.play('click'); resumeGame(); });
document.getElementById('quitBtn').addEventListener('click', () => { AudioSys.play('click'); backToMenu(); });
document.getElementById('rematchBtn').addEventListener('click', () => {
  AudioSys.play('click');
  if (document.activeElement) document.activeElement.blur();
  startMatch(Game.mode, Game.diff);
});
document.getElementById('menuBtn').addEventListener('click', () => { AudioSys.play('click'); backToMenu(); });

showOverlay('menu');
requestAnimationFrame(tick);

// Small debug/test hook (harmless in production).
window.__gc = { Game, startMatch, updateFight, flipGravity, dashGhosts, version: '0.1.0' };
