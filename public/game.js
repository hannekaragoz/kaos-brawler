const socket = io();

let myId = null;
let arena = { w: 1100, h: 700, safePad: 60 };
let players = {};
const avatars = {};

const ASSETS = {
  soldier: { idle: "soldier_idle" },
  brawler: { idle: "brawler_idle" },
  capybara: { idle: "capybara_idle" },
  ninjacat: { idle: "ninjacat_idle" },
};

// ✅ Arena ortada
const config = {
  type: Phaser.AUTO,
  parent: "game-root",
  backgroundColor: "#0b0b0b",
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: 1280,
    height: 720
  },
  scene: { preload, create, update }
};

new Phaser.Game(config);

// ✅ DOM HUD
const HUD = {
  me: document.getElementById("hud-me"),
  time: document.getElementById("hud-time"),
  board: document.getElementById("hud-board"),
  round: document.getElementById("hud-round"),
  toast: document.getElementById("hud-toast"),
  feed: document.getElementById("hud-feed"),
  lava: document.getElementById("hud-lava"),
  combo: document.getElementById("hud-combo"),
  flash: document.getElementById("screen-flash"),
};

// ---- Ses Profilleri ----
const SFX_PROFILES = {
  soldier: {
    punch: [{ f: 210, d: 0.05, t: "square", g: 0.06 }, { f: 120, d: 0.05, t: "square", g: 0.05 }],
    push: [{ f: 140, d: 0.09, t: "sawtooth", g: 0.05 }]
  },
  brawler: {
    punch: [{ f: 140, d: 0.06, t: "square", g: 0.07 }, { f: 90, d: 0.06, t: "square", g: 0.06 }],
    push: [{ f: 110, d: 0.11, t: "sawtooth", g: 0.06 }]
  },
  capybara: {
    punch: [{ f: 260, d: 0.04, t: "triangle", g: 0.05 }, { f: 190, d: 0.05, t: "triangle", g: 0.05 }],
    push: [{ f: 200, d: 0.09, t: "triangle", g: 0.05 }]
  },
  ninjacat: {
    punch: [{ f: 320, d: 0.03, t: "sine", g: 0.05 }, { f: 240, d: 0.04, t: "sine", g: 0.05 }],
    push: [{ f: 420, d: 0.06, t: "sine", g: 0.05 }]
  },
};

const SFX = (() => {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  function beep(freq, dur, type, gainVal) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.value = gainVal;
    o.connect(g);
    g.connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + dur);
  }
  function play(kind) {
    if (ctx.state === "suspended") ctx.resume();
    const me = players[myId];
    const prof = SFX_PROFILES[me?.type] || SFX_PROFILES.soldier;
    const seq = prof[kind] || [];
    for (const s of seq) beep(s.f, s.d, s.t, s.g);
  }
  return { punch: () => play("punch"), push: () => play("push") };
})();

// ---- Round efektleri için latch (tekrar tekrar tetiklenmesin) ----
let __endLatch = false;
let __startLatch = false;
let __comboT = null;
let __toastT = null;

function flashScreen(alpha = 0.22, ms = 180) {
  if (!HUD.flash) return;
  HUD.flash.style.transition = "none";
  HUD.flash.style.opacity = "0";
  HUD.flash.style.background = `rgba(255, 100, 0, ${alpha})`;
  void HUD.flash.offsetHeight;
  HUD.flash.style.transition = `opacity ${ms}ms linear`;
  HUD.flash.style.opacity = "1";
  setTimeout(() => { HUD.flash.style.opacity = "0"; }, ms);
}

function toastRight(text, ms = 1400) {
  if (!HUD.toast) return;
  clearTimeout(__toastT);
  HUD.toast.textContent = text;
  HUD.toast.style.opacity = "1";
  __toastT = setTimeout(() => { HUD.toast.style.opacity = "0.95"; }, ms);
}

function preload() {
  // karakterler
  this.load.image("soldier_idle", "/assets/soldier_idle.png");
  this.load.image("brawler_idle", "/assets/brawler_idle.png");
  this.load.image("capybara_idle", "/assets/capybara_idle.png");
  this.load.image("ninjacat_idle", "/assets/ninjacat_idle.png");

  // ✅ arena + lava görselleri
  this.load.image("arena_floor", "/assets/arena_floor.png");
  this.load.image("lava_tile", "/assets/lava_tile.png");
}

function create() {
  this.game.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  // dünya ölçüleri (server ile aynı)
  this.ox = 20;
  this.oy = 120;

  this.worldW = this.ox + arena.w + 40;
  this.worldH = this.oy + arena.h + 40;

  this.cameras.main.setBounds(0, 0, this.worldW, this.worldH);
  this.cameras.main.setRoundPixels(true);

  // input
  this.input.keyboard.enabled = true;
  this.game.canvas.setAttribute("tabindex", "0");
  this.game.canvas.focus();
  this.input.on("pointerdown", () => this.game.canvas.focus());

  this.cursors = this.input.keyboard.createCursorKeys();
  this.keys = this.input.keyboard.addKeys("W,A,S,D");

  // sadece border için gfx bırakıyoruz
  this.borderGfx = this.add.graphics();

  this._dx = 0;
  this._dy = 0;
  this._shakeCd = 0;
  this._camFollowing = false;

  // ✅ ZEMİN + LAVA GÖRSEL ENTEGRASYONU (sadece görsel)
  const ox = this.ox, oy = this.oy;
  const pad = arena.safePad;

  this.floor = this.add.tileSprite(ox, oy, arena.w, arena.h, "arena_floor").setOrigin(0, 0);
  this.floor.setTileScale(0.65, 0.65);
  this.floor.setAlpha(0.62);
  this.floor.setTint(0x8a8a8a);

  this.lavaTop = this.add.tileSprite(ox, oy, arena.w, pad, "lava_tile").setOrigin(0, 0);
  this.lavaBottom = this.add.tileSprite(ox, oy + arena.h - pad, arena.w, pad, "lava_tile").setOrigin(0, 0);
  this.lavaLeft = this.add.tileSprite(ox, oy, pad, arena.h, "lava_tile").setOrigin(0, 0);
  this.lavaRight = this.add.tileSprite(ox + arena.w - pad, oy, pad, arena.h, "lava_tile").setOrigin(0, 0);

  [this.lavaTop, this.lavaBottom, this.lavaLeft, this.lavaRight].forEach(l => {
    l.setTileScale(0.75, 0.75);
    l.setAlpha(0.98);
  });

  // isim UI
  this.nameUI = makeNameUI(this);

  // mouse: sol punch, sağ push  ✅ (aynı kalıyor)
  this.input.on("pointerdown", (p) => {
    if (!myId) return;
    if (this.nameUI.isOpen()) return;

    if (p.leftButtonDown()) {
      socket.emit("input", { dx: this._dx, dy: this._dy, punch: true });
      SFX.punch();
      if (this._shakeCd <= 0) { this.cameras.main.shake(80, 0.005); this._shakeCd = 5; }
    }
    if (p.rightButtonDown()) {
      socket.emit("input", { dx: this._dx, dy: this._dy, push: true });
      SFX.push();
      if (this._shakeCd <= 0) { this.cameras.main.shake(120, 0.010); this._shakeCd = 8; }
    }
  });

  socket.on("init", ({ id }) => {
    myId = id;
    HUD.me && (HUD.me.textContent = "🎮 Bağlandı");
    this.nameUI.show();
  });

  socket.on("state", (s) => {
    arena = s.arena || arena;
    players = s.players || {};
    const feed = s.feed || [];
    const roundMsg = s.roundMsg || { show: false, winnerName: "", text: "" };
    const combo = s.combo || { show: false, text: "" };
    const roundEndBanner = s.roundEndBanner || { show: false, winnerName: "" };
    const roundStartBanner = s.roundStartBanner || { show: false };

    // ✅ lava anim (görsel kaydırma)
    const tt = Date.now() / 40;
    if (this.lavaTop) this.lavaTop.tilePositionX = tt;
    if (this.lavaBottom) this.lavaBottom.tilePositionX = -tt;
    if (this.lavaLeft) this.lavaLeft.tilePositionY = tt;
    if (this.lavaRight) this.lavaRight.tilePositionY = -tt;

    drawBorder(this);

    // ✅ LAV uyarısı (DOM) — server ile aynı eşik
    const me = myId ? players[myId] : null;
    if (HUD.lava) {
      if (me && isInLava(me, arena, this.ox, this.oy)) {
        HUD.lava.style.display = "block";
        const a = 0.35 + 0.55 * (Math.sin(Date.now() / 90) * 0.5 + 0.5);
        HUD.lava.style.opacity = String(a);
      } else {
        HUD.lava.style.display = "none";
      }
    }

    // ✅ HUD
    HUD.time && (HUD.time.textContent = "⏱ " + fmtTime(s.timeLeft ?? 0));
    HUD.board && (HUD.board.textContent = makeBoard(players));
    HUD.feed && (HUD.feed.textContent = feed.slice(-6).map(x => x.text).join("\n"));

    // ✅ Sağ üst round bilgi
    if (HUD.round && HUD.toast) {
      if (roundMsg.show) {
        HUD.round.textContent = `🏆 Kazanan: ${roundMsg.winnerName}`;
        HUD.toast.textContent = roundMsg.text || "";
        HUD.toast.style.opacity = "1";
      } else {
        HUD.round.textContent = "";
      }
    }

    // ✅ COMBO (DOM)
    if (HUD.combo && combo.show && combo.text) {
      HUD.combo.textContent = combo.text;
      HUD.combo.style.display = "block";
      HUD.combo.style.opacity = "1";
      HUD.combo.style.transform = "scale(1.06)";
      clearTimeout(__comboT);
      __comboT = setTimeout(() => {
        HUD.combo.style.opacity = "0";
        HUD.combo.style.transform = "scale(1.0)";
        setTimeout(() => { HUD.combo.style.display = "none"; }, 180);
      }, 700);
    }

    // ✅ ROUND BİTTİ: ekran titre + flaş
    if (roundEndBanner.show && !__endLatch) {
      __endLatch = true;
      this.cameras.main.shake(420, 0.018);
      flashScreen(0.20, 180);
      if (HUD.toast) {
        HUD.toast.textContent = "Round bitti! 5 sn sonra yeniden başlıyor…";
        HUD.toast.style.opacity = "1";
      }
    }
    if (!roundEndBanner.show) __endLatch = false;

    // ✅ ROUND BAŞLADI: kısa toast + flaş
    if (roundStartBanner.show && !__startLatch) {
      __startLatch = true;
      flashScreen(0.12, 140);
      toastRight("Round başladı!", 1500);
    }
    if (!roundStartBanner.show) __startLatch = false;

    // oyuncular render
    for (const id in players) {
      const p = players[id];

      if (!avatars[id]) avatars[id] = makeAvatar(this, p.type, id);
      const av = avatars[id];

      const t = Date.now();
      const bob = p.alive ? Math.sin((t / 140) + av.seed) * 2.0 : 0;

      const spd = Math.min(1, Math.hypot(p.vx || 0, p.vy || 0) / 8.0);
      av.tilt = lerp(av.tilt, (p.input?.dx || 0) * 0.16, 0.20);

      const baseScale = 0.75;
      const stretch = 1 + spd * 0.06;
      const squash = 1 - spd * 0.04;

      // p.x / p.y zaten server’dan “dünya koordinatı” geliyor (ox/oy dahil)
      av.shadow.setPosition(p.x, p.y + 22);
      av.sprite.setPosition(p.x, p.y + bob);
      av.sprite.setRotation(av.tilt);
      av.sprite.setScale(baseScale * stretch, baseScale * squash);

      av.hpbar.setPosition(p.x, p.y - 56);
      av.hpbar.scaleX = Math.max(0, (p.hp ?? 0) / 3);

      const shownName =
        (p.name && String(p.name).trim().length) ? p.name :
        (id === myId ? "ME" : id.slice(0, 4));

      av.label.setText(shownName).setPosition(p.x, p.y - 80);
      av.typeText.setText(p.type).setPosition(p.x, p.y + 62);

      const base = (id === myId) ? 0x00ff99 : 0xff5555;

      if (!p.alive) {
        setAvatarUI(av, 0x444444);
        av.sprite.setAlpha(0.35);
        av.shadow.setAlpha(0.12);
      } else if (p.inv) {
        const blink = Math.floor(Date.now() / 120) % 2 === 0;
        setAvatarUI(av, blink ? base : 0x222222);
        av.sprite.setAlpha(blink ? 1 : 0.55);
        av.shadow.setAlpha(blink ? 0.28 : 0.18);
      } else {
        setAvatarUI(av, base);
        av.sprite.setAlpha(1);
        av.shadow.setAlpha(0.30);
      }

      if (id === myId && HUD.me) {
        HUD.me.textContent = `🎮 ${p.type}   ❤️ ${p.hp}   ⭐ ${p.score}   👤 ${shownName}`;
      }
    }

    // kamera takip
    if (myId && avatars[myId]) {
      const mySprite = avatars[myId].sprite;
      if (!this._camFollowing) {
        this._camFollowing = true;
        this.cameras.main.startFollow(mySprite, true, 0.12, 0.12);
      }
    }

    // cleanup
    for (const id in avatars) {
      if (!players[id]) {
        destroyAvatar(avatars[id]);
        delete avatars[id];
      }
    }
  });
}

function update() {
  if (!myId) return;
  if (this._shakeCd > 0) this._shakeCd--;

  if (this.nameUI?.isOpen() || document.activeElement?.tagName === "INPUT") {
    socket.emit("input", { dx: 0, dy: 0 });
    return;
  }

  let dx = 0, dy = 0;
  if (this.cursors.left.isDown || this.keys.A.isDown) dx = -1;
  if (this.cursors.right.isDown || this.keys.D.isDown) dx = 1;
  if (this.cursors.up.isDown || this.keys.W.isDown) dy = -1;
  if (this.cursors.down.isDown || this.keys.S.isDown) dy = 1;

  this._dx = dx;
  this._dy = dy;

  socket.emit("input", { dx, dy });
}

// ---- Avatar helpers ----
function makeAvatar(scene, type, id) {
  const key = (ASSETS[type] || ASSETS.soldier).idle;
  const shadow = scene.add.ellipse(0, 0, 54, 18, 0x000000, 0.30);
  const sprite = scene.add.image(0, 0, key).setOrigin(0.5, 0.5).setScale(0.75);
  const hpbar = scene.add.rectangle(0, 0, 60, 7, 0x00ff99).setOrigin(0.5, 0.5);
  const label = scene.add.text(0, 0, "", uiSmall()).setOrigin(0.5, 0.5);
  const typeText = scene.add.text(0, 0, type, uiSmall()).setOrigin(0.5, 0.5);

  return {
    shadow, sprite, hpbar, label, typeText, type,
    seed: hash01(id) * 10,
    tilt: 0
  };
}

function destroyAvatar(av) {
  av.shadow.destroy();
  av.sprite.destroy();
  av.hpbar.destroy();
  av.label.destroy();
  av.typeText.destroy();
}

function setAvatarUI(av, tint) {
  av.hpbar.fillColor = tint;
  const c = (tint === 0x444444) ? "#666" : (tint === 0x222222 ? "#555" : "#bbb");
  av.label.setColor(c);
  av.typeText.setColor(c);
}

// ---- Arena Border (sadece çizgi) ----
function drawBorder(scene) {
  const g = scene.borderGfx;
  g.clear();

  const ox = scene.ox, oy = scene.oy;
  const pad = arena.safePad;

  g.lineStyle(3, 0x2a2a2a, 1);
  g.strokeRect(ox, oy, arena.w, arena.h);

  g.lineStyle(2, 0x1f3b2f, 1);
  g.strokeRect(ox + pad, oy + pad, arena.w - pad * 2, arena.h - pad * 2);
}

function isInLava(p, arena, ox, oy) {
  const left = ox + arena.safePad;
  const right = ox + arena.w - arena.safePad;
  const top = oy + arena.safePad;
  const bottom = oy + arena.h - arena.safePad;
  return (p.x < left || p.x > right || p.y < top || p.y > bottom);
}

// ---- HUD helpers ----
function makeBoard(playersObj) {
  const arr = Object.values(playersObj).map(p => ({
    name: (p.name && String(p.name).trim().length) ? p.name : (p.id ? p.id.slice(0, 4) : "----"),
    score: p.score ?? 0,
    hp: p.hp ?? 0,
    type: p.type ?? "?"
  }));
  arr.sort((a, b) => b.score - a.score);
  const lines = arr.slice(0, 8).map((p, i) => `${i + 1}. ${p.name}  ⭐${p.score}  ❤️${p.hp}  (${p.type})`);
  return "📌 Skor\n" + (lines.length ? lines.join("\n") : "(oyuncu yok)");
}

function uiSmall() {
  return { fontFamily: "sans-serif", fontSize: "12px", color: "#bbb" };
}

function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = (h ^ str.charCodeAt(i)) * 16777619;
  return (h >>> 0) / 4294967295;
}

// ---- Name UI ----
function makeNameUI(scene) {
  const wrap = document.createElement("div");
  wrap.style.position = "fixed";
  wrap.style.left = "50%";
  wrap.style.top = "18px";
  wrap.style.transform = "translateX(-50%)";
  wrap.style.padding = "10px 12px";
  wrap.style.background = "rgba(0,0,0,0.65)";
  wrap.style.border = "1px solid rgba(255,255,255,0.15)";
  wrap.style.borderRadius = "10px";
  wrap.style.display = "none";
  wrap.style.zIndex = "99999";
  wrap.style.fontFamily = "sans-serif";

  const label = document.createElement("div");
  label.textContent = "İsmini yaz (1–12):";
  label.style.color = "#fff";
  label.style.fontSize = "12px";
  label.style.marginBottom = "6px";

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "İsim Giriniz";
  input.maxLength = 12;
  input.style.padding = "8px 10px";
  input.style.borderRadius = "8px";
  input.style.border = "1px solid rgba(255,255,255,0.2)";
  input.style.outline = "none";
  input.style.width = "180px";

  const btn = document.createElement("button");
  btn.textContent = "OK";
  btn.style.marginLeft = "8px";
  btn.style.padding = "8px 12px";
  btn.style.borderRadius = "8px";
  btn.style.border = "0";
  btn.style.cursor = "pointer";

  const row = document.createElement("div");
  row.appendChild(input);
  row.appendChild(btn);

  wrap.appendChild(label);
  wrap.appendChild(row);
  document.body.appendChild(wrap);

  let open = false;

  function setOpen(v) {
    open = v;
    wrap.style.display = v ? "block" : "none";
    scene.input.keyboard.enabled = !v;
  }

  function submit() {
    const name = input.value.trim();
    socket.emit("setName", { name });
    setOpen(false);
    scene.game.canvas.focus();
  }

  btn.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") submit();
    if (e.key === "Escape") setOpen(false);
  });

  return {
    show() { setOpen(true); input.focus(); input.select(); },
    isOpen() { return open; }
  };
}
