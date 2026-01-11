const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));
const PORT = process.env.PORT || 3000;

const arena = { w: 1100, h: 700, safePad: 60 };

const ROUND_MS = 3 * 60 * 1000;
const INTERMISSION_MS = 5000;

let roundEndsAt = Date.now() + ROUND_MS;
let inIntermission = false;
let intermissionTimer = null;

let roundMsg = { showUntil: 0, winnerName: "", text: "" };
let roundStartMsg = { showUntil: 0, text: "" };

// ✅ Ortadaki büyük banner’lar
let roundEndBanner = { showUntil: 0, winnerName: "" };
let roundStartBanner = { showUntil: 0 };

let comboBanner = { showUntil: 0, text: "" };

const CHAR = {
  soldier:  { speed: 9.0,  push: 26, frictionSafe: 0.86, frictionLava: 0.93, punchKnock: 10 },
  brawler:  { speed: 7.5,  push: 34, frictionSafe: 0.88, frictionLava: 0.95, punchKnock: 14 },
  ninjacat: { speed: 11.5, push: 18, frictionSafe: 0.82, frictionLava: 0.90, punchKnock: 8  },
  capybara: { speed: 8.5,  push: 22, frictionSafe: 0.92, frictionLava: 0.97, punchKnock: 11 },
};
const TYPES = Object.keys(CHAR);

const MAX_HP = 3;
const INV_MS = 650;

const PUNCH_RANGE = 70;
const PUNCH_DMG = 1;

const PUSH_RANGE = 120;
const EDGE_BONUS_PX = 90;
const EDGE_PUSH_MULT = 1.25;
const LAVA_PUSH_MULT = 1.85;

const LAVA_TICK_MS = 240;
const LAVA_DMG = 1;
const LAVA_INV_MS = 220;

const CREDIT_WINDOW_MS = 2500;

const PLAYER_RADIUS = 26;
const SEPARATION = 1.06;

const STREAK_WINDOW_MS = 6000;
const COMBO_BANNER_MS = 1100;
const BONUS_PER_EXTRA = 1;

let players = {};
let joinIndex = 0;
let feed = [];

const now = () => Date.now();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function sanitizeName(name) {
  const s = String(name || "").trim();
  const safe = s.replace(/[^\p{L}\p{N}_\- ]/gu, "").slice(0, 12);
  return safe.length ? safe : "Player";
}

function safeRect() {
  const ox = 20, oy = 120;
  return {
    left: ox + arena.safePad,
    right: ox + arena.w - arena.safePad,
    top: oy + arena.safePad,
    bottom: oy + arena.h - arena.safePad,
  };
}

function isInLava(p) {
  const r = safeRect();
  return p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom;
}

function edgeBonus(p) {
  const r = safeRect();
  const inside = p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
  if (!inside) return 1;
  const near = Math.min(p.x - r.left, r.right - p.x, p.y - r.top, r.bottom - p.y);
  return near <= EDGE_BONUS_PX ? EDGE_PUSH_MULT : 1;
}

function spawnPos() {
  const r = safeRect();
  return {
    x: r.left + 40 + Math.random() * (r.right - r.left - 80),
    y: r.top + 40 + Math.random() * (r.bottom - r.top - 80),
  };
}

function applyArenaBounds(p) {
  const ox = 20, oy = 120;
  p.x = clamp(p.x, ox, ox + arena.w);
  p.y = clamp(p.y, oy, oy + arena.h);
}

function addFeed(text) {
  feed.push({ text, at: now() });
  if (feed.length > 8) feed.shift();
}

function nameOf(id) {
  const p = players[id];
  if (!p) return "???";
  return p.name || p.id.slice(0, 4);
}

function computeWinnerNameOnly() {
  const arr = Object.values(players).filter(Boolean);
  arr.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const w = arr[0];
  if (!w) return null;
  return { name: w.name || "Player" };
}

function comboWord(n) {
  if (n === 2) return "DOUBLE";
  if (n === 3) return "TRIPLE";
  if (n === 4) return "QUADRA";
  if (n === 5) return "PENTA";
  if (n >= 6) return "MEGA";
  return "";
}

function showCombo(text) {
  comboBanner.text = text;
  comboBanner.showUntil = now() + COMBO_BANNER_MS;
}

function newPlayer(id) {
  const type = TYPES[joinIndex++ % TYPES.length];
  const s = spawnPos();
  return {
    id,
    name: "Player",
    type,
    x: s.x, y: s.y,
    vx: 0, vy: 0,
    hp: MAX_HP,
    alive: true,
    invUntil: 0,
    inv: false,
    lastLava: 0,
    score: 0,

    lastHitBy: null,
    lastHitAt: 0,
    lastHitKind: "",

    lastPunchAt: 0,
    lastPushAt: 0,

    streak: 0,
    streakUntil: 0,

    input: { dx: 0, dy: 0, punch: false, push: false },
  };
}

function resetPlayersForNewRound() {
  for (const id in players) {
    const p = players[id];
    const s = spawnPos();

    p.x = s.x; p.y = s.y;
    p.vx = 0; p.vy = 0;

    p.hp = MAX_HP;
    p.alive = true;
    p.invUntil = 0;
    p.inv = false;
    p.lastLava = 0;

    p.score = 0;

    p.lastHitBy = null;
    p.lastHitAt = 0;
    p.lastHitKind = "";

    p.lastPunchAt = 0;
    p.lastPushAt = 0;

    p.streak = 0;
    p.streakUntil = 0;

    p.input = { dx: 0, dy: 0, punch: false, push: false };
  }
}

function killAndRespawn(victim) {
  victim.alive = false;
  setTimeout(() => {
    if (!players[victim.id]) return;
    const p = players[victim.id];
    const s = spawnPos();

    p.x = s.x; p.y = s.y;
    p.vx = 0; p.vy = 0;

    p.hp = MAX_HP;
    p.alive = true;
    p.invUntil = now() + INV_MS;
    p.lastLava = 0;

    p.lastHitBy = null;
    p.lastHitAt = 0;
    p.lastHitKind = "";

    p.input.dx = 0; p.input.dy = 0;
  }, 900);
}

function awardRingOut(killerId, victimId, verbText) {
  const k = players[killerId];
  if (!k) return;
  const t = now();

  if (t <= k.streakUntil) k.streak += 1;
  else k.streak = 1;

  k.streakUntil = t + STREAK_WINDOW_MS;

  const bonus = Math.max(0, (k.streak - 1) * BONUS_PER_EXTRA);
  k.score += 1 + bonus;

  addFeed(`🔥 ${nameOf(killerId)} ${verbText} → ${nameOf(victimId)} (+${1 + bonus})`);

  if (k.streak >= 2) {
    const word = comboWord(k.streak);
    if (word) showCombo(`🔥 ${word} RING OUT!`);
  }
}

function resetRound() {
  if (inIntermission) return;

  inIntermission = true;

  const w = computeWinnerNameOnly();
  const winnerName = w ? w.name : "—";

  // sağ üst
  roundMsg.winnerName = winnerName;
  roundMsg.text = "Oyun yeniden başlıyor...";
  roundMsg.showUntil = now() + INTERMISSION_MS;

  // ✅ ortada büyük banner (intermission boyunca)
  roundEndBanner.winnerName = winnerName;
  roundEndBanner.showUntil = now() + INTERMISSION_MS;

  addFeed(`🏆 Round bitti! Kazanan: ${winnerName}`);

  roundEndsAt = now() + INTERMISSION_MS;

  // round sıfırla (hemen)
  resetPlayersForNewRound();

  if (intermissionTimer) clearTimeout(intermissionTimer);
  intermissionTimer = setTimeout(() => {
    roundEndsAt = now() + ROUND_MS;
    inIntermission = false;

    // ✅ sağ üst küçük “başladı” 2sn
    roundStartMsg.text = "✅ Yeni round başladı!";
    roundStartMsg.showUntil = now() + 2000;

    // ✅ ortada kısa “ROUND BAŞLADI” 800ms
    roundStartBanner.showUntil = now() + 800;

    intermissionTimer = null;
  }, INTERMISSION_MS);
}

io.on("connection", (socket) => {
  const id = socket.id;
  players[id] = newPlayer(id);
  socket.emit("init", { id });

  socket.on("setName", ({ name }) => {
    if (!players[id]) return;
    players[id].name = sanitizeName(name);
    addFeed(`✅ ${players[id].name} oyuna girdi (${players[id].type})`);
  });

  socket.on("input", (data) => {
    const p = players[id];
    if (!p) return;

    // ✅ intermission’da input yok (kimse oynuyor sanmasın)
    if (inIntermission) {
      p.input.dx = 0; p.input.dy = 0;
      p.input.punch = false; p.input.push = false;
      return;
    }

    p.input.dx = clamp(Number(data.dx || 0), -1, 1);
    p.input.dy = clamp(Number(data.dy || 0), -1, 1);
    if (data.punch) p.input.punch = true;
    if (data.push) p.input.push = true;
  });

  socket.on("disconnect", () => {
    if (players[id]) addFeed(`👋 ${players[id].name} çıktı`);
    delete players[id];
  });
});

setInterval(() => {
  const t = now();

  if (!inIntermission && t > roundEndsAt) resetRound();

  for (const id in players) {
    const p = players[id];
    p.inv = p.invUntil > t;
  }

  // movement
  for (const id in players) {
    const p = players[id];
    if (!p.alive) continue;

    const C = CHAR[p.type];
    const lava = isInLava(p);
    const friction = lava ? C.frictionLava : C.frictionSafe;

    let dx = p.input.dx, dy = p.input.dy;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) { dx /= len; dy /= len; }

    p.vx *= friction;
    p.vy *= friction;

    p.x += dx * C.speed;
    p.y += dy * C.speed;

    p.x += p.vx;
    p.y += p.vy;

    applyArenaBounds(p);
  }

  // separation
  const ids = Object.keys(players);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = players[ids[i]];
      const b = players[ids[j]];
      if (!a.alive || !b.alive) continue;

      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let dist = Math.hypot(dx, dy);

      if (dist < 0.001) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; dist = Math.hypot(dx, dy) || 1; }

      const minDist = PLAYER_RADIUS * 2;
      if (dist < minDist) {
        const overlap = (minDist - dist) * 0.5 * SEPARATION;
        const nx = dx / dist, ny = dy / dist;

        a.x -= nx * overlap; a.y -= ny * overlap;
        b.x += nx * overlap; b.y += ny * overlap;

        a.vx -= nx * (overlap * 0.15); a.vy -= ny * (overlap * 0.15);
        b.vx += nx * (overlap * 0.15); b.vy += ny * (overlap * 0.15);

        applyArenaBounds(a);
        applyArenaBounds(b);
      }
    }
  }

  // lava damage + credit
  for (const id in players) {
    const p = players[id];
    if (!p.alive) continue;

    if (isInLava(p) && (t - p.lastLava) >= LAVA_TICK_MS) {
      p.lastLava = t;

      if (p.invUntil <= t) {
        p.hp -= LAVA_DMG;
        p.invUntil = t + LAVA_INV_MS;

        if (p.hp <= 0) {
          const creditOk = p.lastHitBy && (t - p.lastHitAt <= CREDIT_WINDOW_MS);

          if (creditOk && players[p.lastHitBy] && p.lastHitBy !== p.id) {
            const killerId = p.lastHitBy;
            const verb = (p.lastHitKind === "push") ? "lav'a itti" : "lav'a düşürdü";
            awardRingOut(killerId, p.id, verb);
            killAndRespawn(p);
          } else {
            addFeed(`🔥 ${nameOf(p.id)} lavda yandı`);
            killAndRespawn(p);
          }
        }
      }
    }
  }

  // attacks
  for (const id in players) {
    const a = players[id];
    if (!a.alive) { a.input.punch = false; a.input.push = false; continue; }

    const didPunch = a.input.punch;
    const didPush = a.input.push;
    a.input.punch = false;
    a.input.push = false;

    if (!didPunch && !didPush) continue;

    if (didPunch) a.lastPunchAt = t;
    if (didPush) a.lastPushAt = t;

    for (const oid in players) {
      if (oid === id) continue;
      const b = players[oid];
      if (!b.alive) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = dx / dist, ny = dy / dist;

      const C = CHAR[a.type];
      const mult = isInLava(b) ? LAVA_PUSH_MULT : edgeBonus(b);

      if (didPunch && dist <= PUNCH_RANGE && b.invUntil <= t) {
        b.hp -= PUNCH_DMG;
        b.invUntil = t + INV_MS;

        b.vx += nx * C.punchKnock;
        b.vy += ny * C.punchKnock;

        b.lastHitBy = a.id;
        b.lastHitAt = t;
        b.lastHitKind = "punch";

        if (b.hp <= 0) {
          players[a.id].score += 1;
          addFeed(`💥 ${nameOf(a.id)} yumrukladı → ${nameOf(b.id)} (+1)`);
          killAndRespawn(b);
        }
      }

      if (didPush && dist <= PUSH_RANGE) {
        b.vx += nx * (C.push * mult);
        b.vy += ny * (C.push * mult);
        b.invUntil = Math.max(b.invUntil, t + 220);

        b.lastHitBy = a.id;
        b.lastHitAt = t;
        b.lastHitKind = "push";
      }
    }
  }

  io.emit("state", {
    arena,
    timeLeft: Math.max(0, roundEndsAt - t),
    inIntermission,
    players,
    feed,
    roundMsg: {
      show: now() < roundMsg.showUntil,
      winnerName: roundMsg.winnerName,
      text: roundMsg.text
    },
    roundStartMsg: {
      show: now() < roundStartMsg.showUntil,
      text: roundStartMsg.text
    },
    roundEndBanner: {
      show: now() < roundEndBanner.showUntil,
      winnerName: roundEndBanner.winnerName
    },
    roundStartBanner: {
      show: now() < roundStartBanner.showUntil
    },
    combo: {
      show: now() < comboBanner.showUntil,
      text: comboBanner.text
    }
  });
}, 50);

server.listen(PORT, () => {
  console.log(`Server çalışıyor: http://localhost:${PORT}`);
});
