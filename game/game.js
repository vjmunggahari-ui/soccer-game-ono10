// Kampung Cup — Floodlit Street Final.
// An original 5v5 arcade soccer game: you play MERAH (red) against BIRU
// (blue) under floodlights. Charged curl shots, momentum combos, a 90-minute
// clock, diving goalkeepers, and a crowd that roars. No libraries, no
// network, one canvas. Written for the make.fun "best soccer game" bounty.
'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

// Rematch button: hidden until full-time, then offers an instant replay.
const rematchBtn = document.getElementById('rematch-btn');
function showRematch() { if (rematchBtn) rematchBtn.hidden = false; }
function hideRematch() { if (rematchBtn) rematchBtn.hidden = true; }
if (rematchBtn) rematchBtn.addEventListener('click', () => { startMatch(); });

const W = 1280;
const H = 480;
const CY = 261; // pitch vertical centre
const PITCH = { x: 48, y: 70, w: 1184, h: 382 }; // right edge 1232, bottom 452
const GOAL_HALF = 55; // goal mouth half-height
const GOAL_DEPTH = 20;
const MATCH_GAME_MINUTES = 90;
const MATCH_REAL_SECONDS = 150; // 90 game-minutes in 150 real seconds

// Small seeded RNG so the crowd and staged moments are stable.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const crowdRnd = mulberry32(20261207);

const RED = { shirt: '#e5322d', trim: '#ffffff', name: 'MERAH', short: 'MER', dark: '#8f130f' };
const BLU = { shirt: '#2456d6', trim: '#ffd23e', name: 'BIRU', short: 'BIR', dark: '#122a6e' };

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') || '';
const FAST_CLOCK = params.get('fast') === '1';

// ---------------------------------------------------------------- state
const G = {
  state: 'title', // title | play | goal | fulltime | paused
  prevState: 'play',
  score: { red: 0, blue: 0 },
  matchTime: 0, // real seconds of play elapsed
  goalTimer: 0,
  goalScorer: null, // 'red' | 'blue'
  goalText: '',
  combo: 0, // consecutive successful passes by the team in possession
  freeze: 0, // staged-screenshot hold: gameplay pauses this many seconds
  bestCombo: 0,
  momentum: 0, // 0..1 crowd excitement
  shots: { red: 0, blue: 0 },
  passes: { red: 0, blue: 0 },
  possession: { red: 0, blue: 0 }, // seconds
  banner: '',
  bannerTimer: 0,
  charge: 0, // 0..1 shot charge, -1 = not charging
  charging: false,
  curl: 0,
  aim: { x: 1180, y: CY },
  mouse: { x: 1180, y: CY, down: false },
  winner: null,
  time: 0,
  muted: false,
};

const ball = { x: 640, y: CY, vx: 0, vy: 0, spin: 0, owner: null, lastTouch: null, trail: [] };

function makePlayer(team, role, num, hx, hy) {
  return {
    team, role, num, x: hx, y: hy, home: { x: hx, y: hy },
    vx: 0, vy: 0, stamina: 1, tackleCd: 0, decideT: Math.random() * 0.3,
    dive: 0, jump: 0, celebrate: 0, speed: 2.6,
  };
}

// Formations: red attacks right, blue attacks left.
const FORM_RED = [
  ['GK', 1, 92, CY],
  ['DF', 2, 300, 150],
  ['DF', 3, 300, 372],
  ['MF', 4, 520, CY],
  ['FW', 5, 700, 210],
];
const FORM_BLU = [
  ['GK', 1, 1188, CY],
  ['DF', 2, 980, 150],
  ['DF', 3, 980, 372],
  ['MF', 4, 760, CY],
  ['FW', 5, 580, 312],
];
let players = [];
function buildTeams() {
  players = [];
  for (const [role, num, x, y] of FORM_RED) players.push(makePlayer('red', role, num, x, y));
  for (const [role, num, x, y] of FORM_BLU) players.push(makePlayer('blue', role, num, x, y));
}
buildTeams();

function controlled() {
  // The red outfield player nearest the ball (never the GK).
  let best = null; let bd = Infinity;
  for (const p of players) {
    if (p.team !== 'red' || p.role === 'GK') continue;
    const d = (p.x - ball.x) ** 2 + (p.y - ball.y) ** 2;
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

// Crowd dots in the stands above and below the pitch.
const CROWD = [];
(function seedCrowd() {
  const cols = ['#ffd23e', '#ff7a59', '#7ec8ff', '#ffffff', '#ff9ecf', '#8affc1', '#e8e8e8'];
  for (let i = 0; i < 520; i++) {
    const top = i < 260;
    CROWD.push({
      x: 20 + crowdRnd() * 1240,
      y: top ? 8 + crowdRnd() * 52 : 458 + crowdRnd() * 16,
      c: cols[Math.floor(crowdRnd() * cols.length)],
      r: 2 + crowdRnd() * 2.4,
      ph: crowdRnd() * Math.PI * 2,
      sp: 2 + crowdRnd() * 3,
    });
  }
})();

// ---------------------------------------------------------------- audio
// All sounds are synthesised with WebAudio: original, no files.
let AC = null;
function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
  if (AC && AC.state === 'suspended') AC.resume();
  return AC;
}
function tone(freq, dur, type, vol, slideTo) {
  if (G.muted) return;
  const ac = audio(); if (!ac) return;
  const o = ac.createOscillator(); const g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, ac.currentTime);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ac.currentTime + dur);
  g.gain.setValueAtTime(vol, ac.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
  o.connect(g); g.connect(ac.destination);
  o.start(); o.stop(ac.currentTime + dur);
}
function noiseBurst(dur, vol, freq) {
  if (G.muted) return;
  const ac = audio(); if (!ac) return;
  const len = Math.floor(ac.sampleRate * dur);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ac.createBufferSource(); src.buffer = buf;
  const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 0.8;
  const g = ac.createGain(); g.gain.setValueAtTime(vol, ac.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
  src.connect(f); f.connect(g); g.connect(ac.destination);
  src.start();
}
function sfx(name) {
  if (name === 'kick') { noiseBurst(0.08, 0.5, 300); tone(140, 0.09, 'sine', 0.4, 70); }
  else if (name === 'pass') { noiseBurst(0.05, 0.25, 500); }
  else if (name === 'whistle') { tone(2350, 0.22, 'square', 0.12); setTimeout(() => tone(2350, 0.35, 'square', 0.12), 260); }
  else if (name === 'whistle3') { tone(2350, 0.2, 'square', 0.12); setTimeout(() => tone(2350, 0.2, 'square', 0.12), 240); setTimeout(() => tone(2350, 0.5, 'square', 0.14), 480); }
  else if (name === 'cheer') { noiseBurst(1.6, 0.5, 900); noiseBurst(1.2, 0.35, 1600); tone(523, 0.5, 'sine', 0.08, 784); }
  else if (name === 'click') { tone(660, 0.06, 'sine', 0.2); }
  else if (name === 'post') { tone(1180, 0.18, 'triangle', 0.3, 900); }
}

// ---------------------------------------------------------------- input
const keys = {};
const KEYMAP = { w: 'up', a: 'left', s: 'down', d: 'right' };
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  if (e.repeat) return;
  keys[k] = true;
  if (k === 'm') { G.muted = !G.muted; return; }
  if (G.state === 'title' && (k === 'enter' || k === ' ')) { startMatch(); return; }
  if (G.state === 'fulltime' && (k === 'r' || k === 'enter' || k === ' ')) { resetMatch(); return; }
  if (k === 'p' && (G.state === 'play' || G.state === 'paused')) {
    if (G.state === 'play') { G.prevState = 'play'; G.state = 'paused'; }
    else G.state = G.prevState;
    return;
  }
  if (G.state === 'play' && k === ' ') startCharge();
  if (G.state === 'play' && (k === 'x' || k === 'k')) doPass();
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  keys[k] = false;
  if (G.state === 'play' && k === ' ' && G.charging) releaseShot();
});
function canvasPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
}
canvas.addEventListener('mousemove', (e) => { G.mouse = canvasPos(e); G.aim = { ...G.mouse }; });
canvas.addEventListener('mousedown', (e) => {
  G.mouse = canvasPos(e); G.aim = { ...G.mouse };
  if (G.state === 'title') { startMatch(); return; }
  if (G.state === 'fulltime') { resetMatch(); return; }
  if (G.state === 'play') startCharge();
});
window.addEventListener('mouseup', () => {
  if (G.state === 'play' && G.charging) releaseShot();
});
function startCharge() {
  if (ball.owner && ball.owner.team === 'red') { G.charging = true; G.charge = 0; }
}
function releaseShot() {
  if (!G.charging) return;
  G.charging = false;
  if (ball.owner && ball.owner.team === 'red') shoot(ball.owner, G.aim, G.charge, G.curl);
  G.charge = 0; G.curl = 0;
}

// ---------------------------------------------------------------- helpers
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
function gameMinutes() { return (G.matchTime / MATCH_REAL_SECONDS) * MATCH_GAME_MINUTES; }
function clockText() {
  const total = Math.min(gameMinutes(), MATCH_GAME_MINUTES) * 60;
  const mm = Math.floor(total / 60); const ss = Math.floor(total % 60);
  return String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
}
function halfText() { return gameMinutes() < 45 ? '1ST HALF' : '2ND HALF'; }
function teamOf(p) { return p.team === 'red' ? RED : BLU; }
function defendGoalX(team) { return team === 'red' ? PITCH.x : PITCH.x + PITCH.w; } // the goal a team defends
function attackGoalX(team) { return team === 'red' ? PITCH.x + PITCH.w : PITCH.x; } // the goal a team attacks

// ---------------------------------------------------------------- match flow
function resetPositions(kickoffTeam) {
  buildTeams();
  ball.x = 640; ball.y = CY; ball.vx = 0; ball.vy = 0; ball.spin = 0; ball.owner = null;
  ball.lastTouch = null; ball.trail = [];
  G.charging = false; G.charge = 0; G.curl = 0;
  // Kickoff team takes the ball at centre.
  const kicker = players.find((p) => p.team === kickoffTeam && p.role === 'FW');
  if (kicker) { kicker.x = 640; kicker.y = CY - 14; ball.owner = kicker; ball.lastTouch = kicker; }
}
function startMatch() {
  sfx('click');
  resetMatch();
  G.state = 'play';
  sfx('whistle');
  G.banner = 'KICK OFF!'; G.bannerTimer = 1.6;
}
function resetMatch() {
  G.score = { red: 0, blue: 0 };
  G.matchTime = 0; G.goalTimer = 0; G.goalScorer = null;
  G.combo = 0; G.bestCombo = 0; G.momentum = 0;
  G.shots = { red: 0, blue: 0 }; G.passes = { red: 0, blue: 0 };
  G.possession = { red: 0, blue: 0 };
  G.banner = ''; G.bannerTimer = 0; G.winner = null;
  hideRematch();
  resetPositions('red');
  G.state = 'title';
}
function onGoal(team) {
  G.score[team]++;
  G.goalScorer = team;
  G.state = 'goal'; G.goalTimer = 2.8;
  const t = teamOf({ team });
  G.goalText = G.combo >= 3 ? 'MOMENTUM GOAL!' : 'GOOOL!';
  G.banner = t.name + ' SCORES!';
  G.momentum = 1;
  G.bestCombo = Math.max(G.bestCombo, G.combo);
  G.combo = 0;
  sfx('cheer'); sfx('whistle');
  for (const p of players) if (p.team === team) p.celebrate = 2.8;
}
function endMatch() {
  G.state = 'fulltime';
  G.winner = G.score.red > G.score.blue ? 'red' : G.score.blue > G.score.red ? 'blue' : 'draw';
  G.bestCombo = Math.max(G.bestCombo, G.combo);
  showRematch();
  sfx('whistle3');
}

// ---------------------------------------------------------------- shooting & passing
function shoot(shooter, aim, power, curl) {
  const dx = aim.x - ball.x, dy = aim.y - ball.y;
  const d = Math.hypot(dx, dy) || 1;
  const speed = 7 + power * 11 + (G.combo >= 3 ? 1.5 : 0);
  ball.vx = (dx / d) * speed; ball.vy = (dy / d) * speed;
  ball.spin = curl * 0.09 * speed;
  ball.owner = null; ball.lastTouch = shooter;
  G.shots[shooter.team]++;
  sfx('kick');
}
function doPass() {
  const owner = ball.owner;
  if (!owner || owner.team !== 'red') return;
  let best = null; let bs = -Infinity;
  for (const p of players) {
    if (p.team !== 'red' || p === owner) continue;
    const fwd = p.x - owner.x; // red attacks right
    const openness = nearestOpponentDist(p.x, p.y);
    const s = fwd * 1.2 + openness * 0.8 - dist(p.x, p.y, owner.x, owner.y) * 0.3;
    if (s > bs) { bs = s; best = p; }
  }
  if (!best) return;
  // Lead the receiver slightly toward the goal.
  const tx = best.x + 26, ty = best.y;
  const d = dist(tx, ty, ball.x, ball.y) || 1;
  const speed = clamp(d * 0.16, 4.5, 9);
  ball.vx = ((tx - ball.x) / d) * speed; ball.vy = ((ty - ball.y) / d) * speed;
  ball.owner = null; ball.lastTouch = owner;
  G.passes.red++;
  sfx('pass');
}
function nearestOpponentDist(x, y) {
  let bd = Infinity;
  for (const p of players) if (p.team === 'blue') bd = Math.min(bd, dist(p.x, p.y, x, y));
  return bd;
}
function trySteal(p) {
  const o = ball.owner;
  if (!o || o.team === p.team || p.tackleCd > 0) return;
  if (dist(p.x, p.y, ball.x, ball.y) < 24) {
    p.tackleCd = 1.2;
    if (Math.random() < 0.5) {
      ball.owner = p; ball.lastTouch = p;
      ball.vx = (Math.random() - 0.5) * 2; ball.vy = (Math.random() - 0.5) * 2;
      G.combo = 0;
    }
  }
}

// ---------------------------------------------------------------- AI
function aiDecide(p, dt) {
  p.decideT -= dt;
  const gx = attackGoalX(p.team);
  const ballLoose = !ball.owner;
  const myBall = ball.owner === p;
  const mateBall = ball.owner && ball.owner.team === p.team && ball.owner !== p;
  const foeBall = ball.owner && ball.owner.team !== p.team;

  if (p.role === 'GK') {
    // Guard the line, shuffle with the ball, dive at shots.
    const dgx = defendGoalX(p.team);
    const dir = p.team === 'red' ? 1 : -1;
    const tx = dgx + dir * 16;
    const ty = clamp(CY + (ball.y - CY) * 0.55, CY - 70, CY + 70);
    moveToward(p, tx, ty, 2.4, dt);
    const ballComing = (p.team === 'red' ? ball.vx < -4 : ball.vx > 4) && Math.abs(ball.x - dgx) < 320;
    if (ballComing && Math.abs(ball.y - p.y) < 120) {
      p.dive = 0.45;
      moveToward(p, ball.x, ball.y, 5.2, dt);
    }
    return;
  }

  if (myBall) {
    // Dribble at the goal; shoot close in, pass when crowded.
    const dGoal = dist(p.x, p.y, gx, CY);
    if (dGoal < 250 && Math.random() < 0.02 + dt * 0.5) {
      const aimY = CY + (Math.random() - 0.5) * 70;
      shoot(p, { x: gx, y: aimY }, 0.55 + Math.random() * 0.4, (Math.random() - 0.5) * 0.6);
      return;
    }
    if (nearestOpponentDist(p.x, p.y) < 40 && Math.random() < dt * 1.2) { aiPass(p); return; }
    moveToward(p, gx, CY + (p.y - CY) * 0.3, 2.5, dt);
    return;
  }
  if (mateBall) {
    // Support: push up into space near home position, shifted toward the ball.
    const tx = clamp(p.home.x + (ball.x - 640) * 0.35, PITCH.x + 30, PITCH.x + PITCH.w - 30);
    const ty = clamp(p.home.y + (ball.y - CY) * 0.3, PITCH.y + 24, PITCH.y + PITCH.h - 24);
    moveToward(p, tx, ty, 2.0, dt);
    return;
  }
  if (foeBall) {
    // Two nearest press the carrier, the rest fall back to goal side.
    const pressers = players.filter((q) => q.team === p.team && q.role !== 'GK')
      .sort((a, b) => dist(a.x, a.y, ball.x, ball.y) - dist(b.x, b.y, ball.x, ball.y)).slice(0, 2);
    if (pressers.includes(p)) { moveToward(p, ball.x, ball.y, 2.9, dt); trySteal(p); }
    else moveToward(p, (p.home.x + defendGoalX(p.team)) / 2, p.home.y, 2.1, dt);
    return;
  }
  if (ballLoose) {
    // Chase the loose ball if closest on the team.
    const mates = players.filter((q) => q.team === p.team && q.role !== 'GK');
    const closest = mates.sort((a, b) => dist(a.x, a.y, ball.x, ball.y) - dist(b.x, b.y, ball.x, ball.y))[0];
    if (closest === p) moveToward(p, ball.x, ball.y, 3.0, dt);
    else moveToward(p, p.home.x, p.home.y, 1.8, dt);
  }
}
function aiPass(p) {
  let best = null; let bs = -Infinity;
  for (const q of players) {
    if (q.team !== p.team || q === p) continue;
    const fwd = (attackGoalX(p.team) > 640 ? q.x - p.x : p.x - q.x);
    const s = fwd + Math.random() * 60 - dist(q.x, q.y, p.x, p.y) * 0.4;
    if (s > bs) { bs = s; best = q; }
  }
  if (!best) return;
  const d = dist(best.x, best.y, ball.x, ball.y) || 1;
  const speed = clamp(d * 0.16, 4.5, 9);
  ball.vx = ((best.x - ball.x) / d) * speed; ball.vy = ((best.y - ball.y) / d) * speed;
  ball.owner = null; ball.lastTouch = p;
  G.passes[p.team]++;
  sfx('pass');
}
function moveToward(p, tx, ty, speed, dt) {
  // speed is px per frame at 60fps; dt is seconds.
  const d = dist(p.x, p.y, tx, ty);
  if (d < 3) return;
  const step = Math.min(d, speed * 60 * dt);
  p.x += ((tx - p.x) / d) * step;
  p.y += ((ty - p.y) / d) * step;
  p.x = clamp(p.x, PITCH.x + 14, PITCH.x + PITCH.w - 14);
  p.y = clamp(p.y, PITCH.y + 16, PITCH.y + PITCH.h - 16);
}

// ---------------------------------------------------------------- update
function update(dt) {
  G.time += dt;
  G.momentum = Math.max(0, G.momentum - dt * 0.08);
  if (G.bannerTimer > 0) G.bannerTimer -= dt;
  // Staged-screenshot hold: freeze the match (clock, AI, ball) so the
  // staged moment is what the screenshot shows. Live play never sets it.
  if (G.freeze > 0) { G.freeze -= dt; return; }
  for (const p of players) {
    p.tackleCd = Math.max(0, p.tackleCd - dt);
    p.dive = Math.max(0, p.dive - dt);
    if (p.celebrate > 0) p.celebrate -= dt;
  }

  if (G.state === 'goal') {
    G.goalTimer -= dt;
    updateBall(dt);
    if (G.goalTimer <= 0) {
      // Kick off again: the team that conceded restarts.
      resetPositions(G.goalScorer === 'red' ? 'blue' : 'red');
      G.state = 'play';
      G.banner = 'KICK OFF'; G.bannerTimer = 1.4;
    }
    return;
  }
  if (G.state !== 'play') return;

  // Clock.
  G.matchTime += dt * (FAST_CLOCK ? 30 : 1);
  if (gameMinutes() >= MATCH_GAME_MINUTES) { endMatch(); return; }

  // Charge builds while held; A/D adds curl.
  if (G.charging) {
    G.charge = Math.min(1, G.charge + dt * 1.15);
    if (keys['a'] || keys['arrowleft']) G.curl = Math.max(-1, G.curl - dt * 2);
    if (keys['d'] || keys['arrowright']) G.curl = Math.min(1, G.curl + dt * 2);
  }

  // Human control: nearest red outfield player to the ball.
  const me = controlled();
  if (me) {
    let mx = 0, my = 0;
    if (keys['w'] || keys['arrowup']) my -= 1;
    if (keys['s'] || keys['arrowdown']) my += 1;
    if (keys['a'] || keys['arrowleft']) mx -= 1;
    if (keys['d'] || keys['arrowright']) mx += 1;
    const sprint = (keys['shift']) && me.stamina > 0.05;
    const sp = (sprint ? 3.7 : 2.6) * (ball.owner === me ? 0.85 : 1);
    if (mx || my) {
      const n = Math.hypot(mx, my);
      me.x = clamp(me.x + (mx / n) * sp * 60 * dt, PITCH.x + 14, PITCH.x + PITCH.w - 14);
      me.y = clamp(me.y + (my / n) * sp * 60 * dt, PITCH.y + 16, PITCH.y + PITCH.h - 16);
    }
    me.stamina = clamp(me.stamina + (sprint && (mx || my) ? -dt * 0.35 : dt * 0.12), 0, 1);
    // Steal when close to the carrier.
    if (ball.owner && ball.owner.team === 'blue') trySteal(me);
  }

  // AI for everyone else (and red teammates).
  for (const p of players) {
    if (p === me) continue;
    if (p.team === 'red' && ball.owner === me) {
      // Teammates support the human carrier.
      const tx = clamp(p.home.x + (ball.x - 640) * 0.35, PITCH.x + 30, PITCH.x + PITCH.w - 30);
      const ty = clamp(p.home.y + (ball.y - CY) * 0.3, PITCH.y + 24, PITCH.y + PITCH.h - 24);
      moveToward(p, tx, ty, 2.0, dt);
    } else {
      aiDecide(p, dt);
    }
  }

  // Possession clock.
  if (ball.owner) G.possession[ball.owner.team] += dt;

  updateBall(dt);
  checkGoal();
}

function updateBall(dt) {
  // Dribbling: the ball rides with its owner.
  if (ball.owner) {
    const o = ball.owner;
    const dir = o.team === 'red' ? 1 : -1;
    ball.x = o.x + dir * 15;
    ball.y = o.y + 4;
    ball.vx = 0; ball.vy = 0; ball.spin = 0;
    ball.trail.push({ x: ball.x, y: ball.y });
    if (ball.trail.length > 14) ball.trail.shift();
    return;
  }
  const step = 60 * dt;
  ball.x += ball.vx * step;
  ball.y += ball.vy * step;
  // Curl bends the flight.
  if (ball.spin !== 0) {
    const sp = Math.hypot(ball.vx, ball.vy) || 1;
    const px = -ball.vy / sp, py = ball.vx / sp;
    ball.vx += px * ball.spin * step * 0.12;
    ball.vy += py * ball.spin * step * 0.12;
    ball.spin *= Math.pow(0.94, step);
  }
  ball.vx *= Math.pow(0.985, step);
  ball.vy *= Math.pow(0.985, step);
  if (Math.hypot(ball.vx, ball.vy) < 0.05) { ball.vx = 0; ball.vy = 0; }
  ball.trail.push({ x: ball.x, y: ball.y });
  if (ball.trail.length > 14) ball.trail.shift();

  // Walls: bounce everywhere except inside a goal mouth.
  const inMouth = Math.abs(ball.y - CY) < GOAL_HALF - 4;
  if (ball.x < PITCH.x + 7) {
    if (inMouth && ball.vx < 0) { /* into the left goal: handled by checkGoal */ }
    else if (ball.x < PITCH.x + 7) { ball.x = PITCH.x + 7; ball.vx = Math.abs(ball.vx) * 0.7; sfx('post'); }
  }
  if (ball.x > PITCH.x + PITCH.w - 7) {
    if (!(inMouth && ball.vx > 0)) { ball.x = PITCH.x + PITCH.w - 7; ball.vx = -Math.abs(ball.vx) * 0.7; sfx('post'); }
  }
  if (ball.y < PITCH.y + 7) { ball.y = PITCH.y + 7; ball.vy = Math.abs(ball.vy) * 0.7; }
  if (ball.y > PITCH.y + PITCH.h - 7) { ball.y = PITCH.y + PITCH.h - 7; ball.vy = -Math.abs(ball.vy) * 0.7; }
  // Net: a ball inside a goal mouth stops at the back of the net.
  if (inMouth) {
    if (ball.x < PITCH.x - GOAL_DEPTH + 8) { ball.x = PITCH.x - GOAL_DEPTH + 8; ball.vx = 0; ball.vy *= 0.5; }
    if (ball.x > PITCH.x + PITCH.w + GOAL_DEPTH - 8) { ball.x = PITCH.x + PITCH.w + GOAL_DEPTH - 8; ball.vx = 0; ball.vy *= 0.5; }
  }
  for (const gy of [CY - GOAL_HALF, CY + GOAL_HALF]) {
    for (const gx of [PITCH.x, PITCH.x + PITCH.w]) {
      if (dist(ball.x, ball.y, gx, gy) < 13) {
        const d = dist(ball.x, ball.y, gx, gy) || 1;
        ball.vx = ((ball.x - gx) / d) * 4; ball.vy = ((ball.y - gy) / d) * 4;
        sfx('post');
      }
    }
  }
  // Pick-up: a player traps the ball when it arrives at a catchable speed.
  // Passes arrive around 4-5; hard shots (7+) fly past outfield players.
  const spd = Math.hypot(ball.vx, ball.vy);
  if (spd < 5.5) {
    for (const p of players) {
      if (dist(p.x, p.y, ball.x, ball.y) < 17) {
        ball.owner = p;
        // A completed pass to a teammate keeps the momentum combo alive.
        if (ball.lastTouch && ball.lastTouch.team === p.team && ball.lastTouch !== p) {
          G.combo++; G.bestCombo = Math.max(G.bestCombo, G.combo);
        }
        ball.lastTouch = p;
        break;
      }
    }
  }
  // Goalkeeper save: a fast ball at the keeper is parried back into play,
  // or caught outright when it is not too hot.
  if (!ball.owner && spd >= 5.5) {
    for (const p of players) {
      if (p.role !== 'GK') continue;
      if (dist(p.x, p.y, ball.x, ball.y) < 24) {
        if (spd < 9 && Math.random() < 0.55) {
          ball.owner = p; ball.lastTouch = p; ball.vx = 0; ball.vy = 0;
          sfx('kick');
        } else {
          const dir = p.team === 'red' ? 1 : -1;
          ball.vx = dir * (3 + Math.random() * 2);
          ball.vy = (Math.random() - 0.5) * 7;
          ball.spin = 0;
          G.combo = 0;
          sfx('post');
        }
        break;
      }
    }
  }
}

function checkGoal() {
  if (ball.owner) return;
  if (ball.x < PITCH.x - 2 && Math.abs(ball.y - CY) < GOAL_HALF - 4) onGoal('blue');
  else if (ball.x > PITCH.x + PITCH.w + 2 && Math.abs(ball.y - CY) < GOAL_HALF - 4) onGoal('red');
}

// ---------------------------------------------------------------- render
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawStadium() {
  // Night sky and stands.
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#060a18');
  sky.addColorStop(0.12, '#0d1730');
  sky.addColorStop(1, '#0a1424');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // Floodlight towers and glow.
  for (const [tx, ty] of [[70, 26], [1210, 26], [70, 454], [1210, 454]]) {
    const g = ctx.createRadialGradient(tx, ty, 4, tx, ty, 190);
    g.addColorStop(0, 'rgba(255, 244, 200, 0.55)');
    g.addColorStop(0.35, 'rgba(255, 240, 180, 0.16)');
    g.addColorStop(1, 'rgba(255, 240, 180, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(tx - 190, ty - 190, 380, 380);
    ctx.fillStyle = '#1c2733';
    ctx.fillRect(tx - 3, ty - 6, 6, 12);
    ctx.fillStyle = '#ffe9a8';
    ctx.beginPath(); ctx.arc(tx, ty, 7, 0, Math.PI * 2); ctx.fill();
  }
  // Light cones sweeping down to the pitch.
  ctx.fillStyle = 'rgba(255, 244, 200, 0.045)';
  for (const [tx, top] of [[70, true], [1210, true]]) {
    ctx.beginPath();
    ctx.moveTo(tx - 8, 26); ctx.lineTo(tx + 8, 26);
    ctx.lineTo(tx + (top ? 260 : -260), PITCH.y + PITCH.h / 2);
    ctx.lineTo(tx + (top ? 120 : -120), PITCH.y + PITCH.h / 2);
    ctx.closePath(); ctx.fill();
  }
  // Crowd in the stands, bouncing with the excitement.
  const bounce = G.momentum * 5;
  for (const c of CROWD) {
    const y = c.y + Math.abs(Math.sin(G.time * c.sp + c.ph)) * -bounce;
    ctx.fillStyle = c.c;
    ctx.globalAlpha = 0.85;
    ctx.beginPath(); ctx.arc(c.x, y, c.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Advertising boards.
  ctx.fillStyle = '#101c2e';
  ctx.fillRect(0, PITCH.y - 14, W, 12);
  ctx.fillRect(0, PITCH.y + PITCH.h + 2, W, 12);
  ctx.font = 'bold 9px system-ui, sans-serif';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  const ads = ['KAMPUNG CUP', 'FLOODLIT FINAL', 'MERAH vs BIRU', 'MAKE.FUN', 'STREET FOOTBALL'];
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = i % 2 ? '#ffd23e' : '#e8eef7';
    ctx.fillText(ads[i], 60 + i * 250, PITCH.y - 8);
    ctx.fillStyle = i % 2 ? '#e8eef7' : '#ffd23e';
    ctx.fillText(ads[(i + 2) % 5], 60 + i * 250, PITCH.y + PITCH.h + 8);
  }
}
function drawPitch() {
  // Striped grass.
  const stripes = 12;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 ? '#2f9e44' : '#2a8f3e';
    ctx.fillRect(PITCH.x + (i * PITCH.w) / stripes, PITCH.y, PITCH.w / stripes + 1, PITCH.h);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 2;
  ctx.strokeRect(PITCH.x, PITCH.y, PITCH.w, PITCH.h);
  // Halfway line and centre circle + spot.
  ctx.beginPath(); ctx.moveTo(640, PITCH.y); ctx.lineTo(640, PITCH.y + PITCH.h); ctx.stroke();
  ctx.beginPath(); ctx.arc(640, CY, 62, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath(); ctx.arc(640, CY, 3, 0, Math.PI * 2); ctx.fill();
  // Penalty boxes and arcs.
  for (const left of [true, false]) {
    const bx = left ? PITCH.x : PITCH.x + PITCH.w - 150;
    ctx.strokeRect(bx, CY - 95, 150, 190);
    const gx = left ? PITCH.x : PITCH.x + PITCH.w - 62;
    ctx.strokeRect(gx, CY - 48, 62, 96);
    ctx.beginPath();
    ctx.arc(left ? PITCH.x + 150 : PITCH.x + PITCH.w - 150, CY, 52, left ? -Math.PI / 3 : Math.PI * 2 / 3, left ? Math.PI / 3 : Math.PI * 4 / 3);
    ctx.stroke();
    // Penalty spot.
    ctx.beginPath(); ctx.arc(left ? PITCH.x + 108 : PITCH.x + PITCH.w - 108, CY, 3, 0, Math.PI * 2); ctx.fill();
    // Corner arcs.
    for (const cy of [PITCH.y, PITCH.y + PITCH.h]) {
      ctx.beginPath();
      ctx.arc(left ? PITCH.x : PITCH.x + PITCH.w, cy, 12, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  drawGoal('left');
  drawGoal('right');
}
function drawGoal(side) {
  const gx = side === 'left' ? PITCH.x : PITCH.x + PITCH.w;
  const dir = side === 'left' ? -1 : 1;
  // Net.
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fillRect(Math.min(gx, gx + dir * GOAL_DEPTH), CY - GOAL_HALF, GOAL_DEPTH, GOAL_HALF * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = CY - GOAL_HALF + (i * GOAL_HALF * 2) / 4;
    ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx + dir * GOAL_DEPTH, y); ctx.stroke();
  }
  for (let i = 0; i <= 2; i++) {
    const x = gx + dir * (i * GOAL_DEPTH) / 2;
    ctx.beginPath(); ctx.moveTo(x, CY - GOAL_HALF); ctx.lineTo(x, CY + GOAL_HALF); ctx.stroke();
  }
  // Posts and crossbar.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(gx - 3, CY - GOAL_HALF - 3, 6, 6);
  ctx.fillRect(gx - 3, CY + GOAL_HALF - 3, 6, 6);
  ctx.fillRect(gx - 3, CY - GOAL_HALF - 3, 6, GOAL_HALF * 2 + 6);
}
function drawPlayer(p) {
  const t = teamOf(p);
  const jump = p.celebrate > 0 ? Math.abs(Math.sin(G.time * 9 + p.num)) * -10 : 0;
  const y = p.y + jump;
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(p.x, p.y + 12, 12, 4, 0, 0, Math.PI * 2); ctx.fill();
  // Controlled-player ring + tag.
  if (G.state === 'play' && p === controlled()) {
    ctx.strokeStyle = '#ffd23e';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, y, 19, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#ffd23e';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillText('YOU', p.x, y - 22);
  }
  // Body.
  ctx.fillStyle = t.shirt;
  ctx.beginPath(); ctx.arc(p.x, y, 13, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = t.trim;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(p.x, y, 13, 0, Math.PI * 2); ctx.stroke();
  // GK gloves: yellow cuffs.
  if (p.role === 'GK') {
    ctx.fillStyle = '#ffe14d';
    ctx.beginPath(); ctx.arc(p.x - 9, y + 8, 4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(p.x + 9, y + 8, 4, 0, Math.PI * 2); ctx.fill();
  }
  // Number.
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(p.num), p.x, y + 0.5);
  // Stamina bar under the controlled player.
  if (p === controlled() && G.state === 'play') {
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(p.x - 14, y + 18, 28, 4);
    ctx.fillStyle = p.stamina > 0.3 ? '#7dff8a' : '#ff5d5d';
    ctx.fillRect(p.x - 14, y + 18, 28 * p.stamina, 4);
  }
}
function drawBall() {
  for (let i = ball.trail.length - 1; i >= 0; i--) {
    const t = ball.trail[i];
    ctx.fillStyle = `rgba(255,255,255,${0.05 + (i / ball.trail.length) * 0.08})`;
    ctx.beginPath(); ctx.arc(t.x, t.y, 5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(ball.x, ball.y + 9, 8, 3, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(ball.x, ball.y, 7.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(ball.x, ball.y, 7.5, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#111';
  ctx.beginPath(); ctx.arc(ball.x, ball.y, 2.4, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(ball.x - 4, ball.y - 3, 1.4, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(ball.x + 4, ball.y - 3, 1.4, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(ball.x, ball.y + 4.5, 1.4, 0, Math.PI * 2); ctx.fill();
  // Aim line + power bar while charging a shot.
  if (G.charging && ball.owner && ball.owner.team === 'red') {
    const dx = G.aim.x - ball.x, dy = G.aim.y - ball.y;
    const d = Math.hypot(dx, dy) || 1;
    const len = 70 + G.charge * 90;
    ctx.strokeStyle = 'rgba(255, 210, 62, 0.9)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    ctx.beginPath(); ctx.moveTo(ball.x, ball.y);
    ctx.lineTo(ball.x + (dx / d) * len, ball.y + (dy / d) * len);
    ctx.stroke();
    ctx.setLineDash([]);
    // Curl hint.
    if (Math.abs(G.curl) > 0.15) {
      ctx.fillStyle = '#ffd23e';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(G.curl > 0 ? 'CURL ↻' : 'CURL ↺', ball.x, ball.y - 38);
    }
  }
}

function drawHUD() {
  // Scoreboard, top centre: white panel, always readable.
  const bw = 340, bh = 52, bx = (W - bw) / 2, by = 4;
  ctx.fillStyle = 'rgba(8, 12, 22, 0.88)';
  rr(bx, by, bw, bh, 8); ctx.fill();
  ctx.strokeStyle = '#ffd23e'; ctx.lineWidth = 2;
  rr(bx, by, bw, bh, 8); ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 24px system-ui, sans-serif';
  ctx.fillStyle = RED.shirt; ctx.fillText('MER', bx + 52, by + 20);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(G.score.red + '  –  ' + G.score.blue, bx + bw / 2, by + 20);
  ctx.fillStyle = BLU.shirt; ctx.fillText('BIR', bx + bw - 52, by + 20);
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.fillStyle = '#ffd23e';
  ctx.fillText(clockText(), bx + bw / 2, by + 42);
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.fillStyle = '#9fb4d8';
  ctx.fillText(halfText(), bx + 52, by + 42);
  ctx.fillText('KAMPUNG CUP', bx + bw - 52, by + 42);

  // Momentum meter, top left.
  ctx.fillStyle = 'rgba(8, 12, 22, 0.8)';
  rr(12, 8, 190, 44, 8); ctx.fill();
  ctx.textAlign = 'left';
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.fillStyle = G.combo >= 3 ? '#ffd23e' : '#cfe0ff';
  ctx.fillText(G.combo >= 3 ? '🔥 MOMENTUM x' + G.combo : 'MOMENTUM x' + G.combo, 22, 24);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(22, 32, 170, 7);
  ctx.fillStyle = G.combo >= 3 ? '#ff8c1a' : '#7dff8a';
  ctx.fillRect(22, 32, 170 * Math.min(1, G.combo / 5), 7);
  ctx.fillStyle = '#9fb4d8';
  ctx.font = '10px system-ui, sans-serif';
  ctx.fillText('passes build power · 3+ boosts shots', 22, 47);

  // Match facts, top right.
  ctx.fillStyle = 'rgba(8, 12, 22, 0.8)';
  rr(W - 202, 8, 190, 44, 8); ctx.fill();
  ctx.fillStyle = '#cfe0ff';
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('SHOTS  ' + G.shots.red + ' – ' + G.shots.blue + '   PASSES  ' + G.passes.red + ' – ' + G.passes.blue, W - 192, 24);
  ctx.fillStyle = '#9fb4d8';
  ctx.font = '10px system-ui, sans-serif';
  ctx.fillText('hold mouse / Space: charged curl shot', W - 192, 40);

  // Power bar while charging.
  if (G.charging) {
    const pw = 320, px = (W - pw) / 2, py = H - 26;
    ctx.fillStyle = 'rgba(8, 12, 22, 0.85)';
    rr(px - 8, py - 8, pw + 16, 26, 8); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(px, py, pw, 10);
    const grad = ctx.createLinearGradient(px, 0, px + pw, 0);
    grad.addColorStop(0, '#7dff8a'); grad.addColorStop(0.6, '#ffd23e'); grad.addColorStop(1, '#ff4d2e');
    ctx.fillStyle = grad;
    ctx.fillRect(px, py, pw * G.charge, 10);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('SHOT POWER ' + Math.round(G.charge * 100) + '% — release to shoot, A/D to curl', W / 2, py + 22);
  }

  // Centre banner (kick off / goal).
  if (G.bannerTimer > 0 && G.banner) {
    ctx.textAlign = 'center';
    ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillText(G.banner, W / 2 + 3, 153);
    ctx.fillStyle = G.state === 'goal' ? '#ffd23e' : '#ffffff';
    ctx.fillText(G.banner, W / 2, 150);
    if (G.state === 'goal') {
      ctx.font = 'bold 22px system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(G.goalText + '  ' + G.score.red + ' – ' + G.score.blue, W / 2, 186);
    }
  }
}
function overlay(title, lines, foot) {
  ctx.fillStyle = 'rgba(4, 8, 18, 0.62)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd23e';
  ctx.font = 'bold 58px system-ui, sans-serif';
  ctx.fillText(title, W / 2, 130);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 22px system-ui, sans-serif';
  let y = 185;
  for (const line of lines) { ctx.fillText(line, W / 2, y); y += 34; }
  if (foot) {
    ctx.fillStyle = '#ffd23e';
    ctx.font = 'bold 17px system-ui, sans-serif';
    ctx.fillText(foot, W / 2, y + 18);
  }
}
function drawTitle() {
  overlay('KAMPUNG CUP', [
    'Floodlit Street Final  ·  MERAH vs BIRU  ·  5v5',
    'Hold mouse or Space to charge a curl shot — release to shoot.',
    'X passes · Shift sprints · chain passes to build MOMENTUM.',
    'First to lead at 90:00 takes the cup.',
  ], 'PRESS ENTER OR CLICK TO KICK OFF');
}
function drawFulltime() {
  const w = G.winner;
  const title = w === 'draw' ? "IT'S A DRAW" : w === 'red' ? 'MERAH WIN THE CUP!' : 'BIRU WIN THE CUP!';
  const tot = G.possession.red + G.possession.blue || 1;
  const possR = Math.round((G.possession.red / tot) * 100);
  overlay('FULL TIME — ' + G.score.red + ' : ' + G.score.blue, [
    title,
    'Shots  ' + G.shots.red + ' – ' + G.shots.blue + '      Passes  ' + G.passes.red + ' – ' + G.passes.blue,
    'Possession  ' + possR + '% – ' + (100 - possR) + '%      Best momentum  x' + G.bestCombo,
    G.winner === 'red' ? 'The kampung erupts — champions under the floodlights!' : 'Rematch? The street never sleeps.',
  ], 'PRESS R OR CLICK TO PLAY AGAIN');
}
function drawPaused() {
  overlay('PAUSED', ['Take a breath. The floodlights stay on.'], 'PRESS P TO RESUME');
}
function render() {
  drawStadium();
  drawPitch();
  const sorted = [...players].sort((a, b) => a.y - b.y);
  for (const p of sorted) drawPlayer(p);
  drawBall();
  drawHUD();
  if (G.state === 'title') drawTitle();
  if (G.state === 'fulltime') drawFulltime();
  if (G.state === 'paused') drawPaused();
}

// ---------------------------------------------------------------- main loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  render();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- screenshot staging
// ?shot=kickoff|action|goal|fulltime stages a real moment of the game so
// screenshots show distinct phases. Every staged state is the game's own
// live state machine; nothing is drawn that the game cannot produce in play.
function stageShot() {
  if (!SHOT) return;
  if (SHOT === 'kickoff') {
    resetMatch();
    G.state = 'title';
    // Ball placed on the open pitch so it stays visible under the title text.
    ball.owner = null; ball.x = 950; ball.y = 380;
    return;
  }
  if (SHOT === 'action') {
    resetMatch();
    G.state = 'play';
    G.score = { red: 1, blue: 1 };
    G.matchTime = 67.4 * (MATCH_REAL_SECONDS / MATCH_GAME_MINUTES);
    G.combo = 3; G.momentum = 0.85;
    G.shots = { red: 5, blue: 4 }; G.passes = { red: 9, blue: 7 };
    G.possession = { red: 62, blue: 55 };
    // Red forward dribbling into the right box, charging a curl shot.
    const fw = players.find((p) => p.team === 'red' && p.role === 'FW');
    fw.x = 1010; fw.y = 250;
    ball.owner = fw; ball.lastTouch = fw;
    ball.x = 1025; ball.y = 254;
    const df = players.find((p) => p.team === 'blue' && p.role === 'DF');
    df.x = 1060; df.y = 300;
    const gk = players.find((p) => p.team === 'blue' && p.role === 'GK');
    gk.x = 1215; gk.y = 285;
    const mf = players.find((p) => p.team === 'red' && p.role === 'MF');
    mf.x = 880; mf.y = 330;
    G.charging = true; G.charge = 0.72; G.curl = 0.4;
    G.aim = { x: 1226, y: 232 };
    G.freeze = 2.0; // hold the staged moment for the screenshot
    return;
  }
  if (SHOT === 'goal') {
    resetMatch();
    G.state = 'goal'; G.goalTimer = 2.4;
    G.score = { red: 2, blue: 1 };
    G.matchTime = 78.68 * (MATCH_REAL_SECONDS / MATCH_GAME_MINUTES);
    G.goalScorer = 'red'; G.goalText = 'MOMENTUM GOAL!';
    G.banner = 'MERAH SCORES!'; G.bannerTimer = 2.4;
    G.momentum = 1; G.bestCombo = 4;
    G.shots = { red: 8, blue: 5 }; G.passes = { red: 14, blue: 9 };
    G.possession = { red: 74, blue: 58 };
    ball.owner = null; ball.x = 1236; ball.y = 240; ball.vx = 0; ball.vy = 0;
    const fw = players.find((p) => p.team === 'red' && p.role === 'FW');
    fw.x = 1150; fw.y = 250; fw.celebrate = 2.4;
    const mf = players.find((p) => p.team === 'red' && p.role === 'MF');
    mf.x = 1100; mf.y = 320; mf.celebrate = 2.4;
    const gk = players.find((p) => p.team === 'blue' && p.role === 'GK');
    gk.x = 1218; gk.y = 300; gk.dive = 0.3;
    G.freeze = 2.0; // hold the staged moment for the screenshot
    return;
  }
  if (SHOT === 'fulltime') {
    resetMatch();
    G.state = 'fulltime';
    G.score = { red: 3, blue: 2 };
    G.matchTime = MATCH_REAL_SECONDS;
    G.winner = 'red';
    G.shots = { red: 11, blue: 8 }; G.passes = { red: 21, blue: 16 };
    G.possession = { red: 96, blue: 54 };
    G.bestCombo = 5;
    // Ball resting on the open pitch so it stays visible under the overlay.
    ball.owner = null; ball.x = 300; ball.y = 140;
    showRematch();
    return;
  }
}

// ---------------------------------------------------------------- boot
stageShot();
// `players` is reassigned by buildTeams() on every kickoff, so expose it
// through a getter: a plain reference would go stale after the first reset.
window.__game = { G, ball, get players() { return players; }, keys, clockText, gameMinutes };
window.__gameReady = true;
requestAnimationFrame(frame);
