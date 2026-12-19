'use strict';
/*
 * 24/7 AFK Minecraft bot + web control panel.
 * - Auto-reconnects forever (works while an Aternos server is offline/starting too)
 * - Anti-AFK movement
 * - Live first-person 3D view (prismarine-viewer) + remote control panel (socket.io)
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { mineflayer: startViewer } = require('prismarine-viewer');

// ---------- config (config.json, overridable by env vars) ----------
const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const env = process.env;
const cfg = {
  ...file,
  host: env.MC_HOST || file.host,
  port: Number(env.MC_PORT || file.port),
  username: env.MC_USERNAME || file.username,
  password: env.MC_PASSWORD || file.password,
  auth: env.MC_AUTH || file.auth,
  version: env.MC_VERSION || file.version,
  panelPort: Number(env.PORT || env.PANEL_PORT || file.panelPort),
  viewerPort: Number(env.VIEWER_PORT || file.viewerPort),
  panelToken: env.PANEL_TOKEN || file.panelToken,
  authmePassword: env.AUTHME_PASSWORD || file.authmePassword,
};

// ---------- state ----------
let bot = null;
let status = 'starting'; // starting | connecting | online | offline | error
let reconnectDelay = cfg.reconnectMinDelayMs;
let reconnectTimer = null;
let antiAfkOn = !!cfg.antiAfk;
let manualUntil = 0; // pause anti-afk while a human is driving
const logs = [];

function log(line) {
  const entry = { t: Date.now(), line: String(line) };
  logs.push(entry);
  if (logs.length > 300) logs.shift();
  console.log(new Date(entry.t).toISOString(), line);
  io.emit('log', entry);
}

// ---------- web panel ----------
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));
app.get('/config.js', (_req, res) => {
  res.type('js').send(`window.VIEWER_PORT=${cfg.viewerPort};`);
});

io.use((socket, next) => {
  if (socket.handshake.auth && socket.handshake.auth.token === cfg.panelToken) return next();
  next(new Error('unauthorized'));
});

io.on('connection', (socket) => {
  socket.emit('history', logs);
  socket.emit('state', snapshot());
  socket.on('cmd', (c) => {
    try { handleCommand(c); } catch (e) { log('command error: ' + e.message); }
  });
});

setInterval(() => io.emit('state', snapshot()), 1000);

function snapshot() {
  const s = { status, antiAfk: antiAfkOn, host: cfg.host, port: cfg.port, username: cfg.username };
  if (bot && bot.entity && status === 'online') {
    const p = bot.entity.position;
    s.pos = { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) };
    s.health = bot.health;
    s.food = bot.food;
    s.dimension = bot.game && bot.game.dimension;
    s.players = Object.keys(bot.players || {});
    s.inventory = bot.inventory.items().map((i) => ({ name: i.name, count: i.count }));
    s.controls = { ...bot.controlState };
  }
  return s;
}

// ---------- commands from the panel ----------
const CONTROLS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];

function handleCommand(c) {
  if (c.type === 'reconnect') {
    log('Manual reconnect requested');
    killBot();
    scheduleReconnect(500);
    return;
  }
  if (c.type === 'antiafk') {
    antiAfkOn = !!c.value;
    log('Anti-AFK ' + (antiAfkOn ? 'enabled' : 'disabled'));
    return;
  }
  if (!bot || status !== 'online') return;
  manualUntil = Date.now() + 30000;

  switch (c.type) {
    case 'control':
      if (CONTROLS.includes(c.key)) bot.setControlState(c.key, !!c.state);
      break;
    case 'stop':
      bot.clearControlStates();
      bot.pathfinder.setGoal(null);
      break;
    case 'look':
      bot.look(bot.entity.yaw + (c.yaw || 0), Math.max(-1.5, Math.min(1.5, bot.entity.pitch + (c.pitch || 0))), true);
      break;
    case 'chat':
      if (typeof c.text === 'string' && c.text.length) bot.chat(c.text.slice(0, 256));
      break;
    case 'attack': {
      const e = bot.nearestEntity((x) => x.type === 'mob' || x.type === 'hostile');
      if (e) { bot.lookAt(e.position.offset(0, e.height * 0.8, 0)); bot.attack(e); }
      break;
    }
    case 'swing':
      bot.swingArm('right');
      break;
    case 'goto':
      if ([c.x, c.y, c.z].every((n) => Number.isFinite(Number(n)))) {
        bot.pathfinder.setGoal(new goals.GoalBlock(Number(c.x), Number(c.y), Number(c.z)));
        log(`Going to ${c.x} ${c.y} ${c.z}`);
      }
      break;
    case 'follow': {
      const p = bot.players[c.name];
      if (p && p.entity) bot.pathfinder.setGoal(new goals.GoalFollow(p.entity, 2), true);
      else log('Cannot see player ' + c.name);
      break;
    }
    case 'hotbar':
      if (c.slot >= 0 && c.slot <= 8) bot.setQuickBarSlot(c.slot);
      break;
    case 'useItem':
      bot.activateItem();
      break;
    case 'respawn':
      bot.respawn && bot.respawn();
      break;
  }
}

// ---------- bot lifecycle ----------
function killBot() {
  if (!bot) return;
  const b = bot;
  bot = null;
  try { b.viewer && b.viewer.close && b.viewer.close(); } catch (_) {}
  try { b.removeAllListeners(); b.on('error', () => {}); b.quit(); } catch (_) {}
  try { b._client && b._client.end && b._client.end(); } catch (_) {}
}

function scheduleReconnect(delay) {
  if (reconnectTimer) return;
  const d = delay != null ? delay : reconnectDelay;
  log(`Reconnecting in ${Math.round(d / 1000)}s...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, d);
  reconnectDelay = Math.min(reconnectDelay * 1.5, cfg.reconnectMaxDelayMs);
}

function connect() {
  status = 'connecting';
  log(`Connecting to ${cfg.host}:${cfg.port} as ${cfg.username}...`);

  const opts = {
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    auth: cfg.auth,
    hideErrors: true,
    checkTimeoutInterval: 60000,
  };
  if (cfg.version) opts.version = cfg.version;
  if (cfg.auth !== 'offline' && cfg.password) opts.password = cfg.password;

  let b;
  try {
    b = mineflayer.createBot(opts);
  } catch (e) {
    status = 'error';
    log('Failed to create bot: ' + e.message);
    return scheduleReconnect();
  }
  bot = b;
  b.loadPlugin(pathfinder);

  let ended = false;
  const onEnd = (why) => {
    if (ended) return;
    ended = true;
    if (bot !== b) return; // already replaced / killed manually
    status = 'offline';
    log('Disconnected: ' + why);
    killBot();
    scheduleReconnect();
  };

  b.once('spawn', () => {
    status = 'online';
    reconnectDelay = cfg.reconnectMinDelayMs;
    log('Spawned in the world');
    const mc = b.registry;
    b.pathfinder.setMovements(new Movements(b, mc));
    try {
      startViewer(b, { port: cfg.viewerPort, firstPerson: true, viewDistance: 4 });
    } catch (e) {
      log('Viewer error: ' + e.message);
    }
    // cracked-server login plugins (AuthMe etc.)
    if (cfg.authmePassword) {
      setTimeout(() => {
        b.chat(`/register ${cfg.authmePassword} ${cfg.authmePassword}`);
        setTimeout(() => b.chat(`/login ${cfg.authmePassword}`), 1500);
      }, 2000);
    }
    (cfg.joinCommands || []).forEach((cmd, i) => setTimeout(() => b.chat(cmd), 4000 + i * 1500));
  });

  b.on('chat', (user, msg) => { if (user !== b.username) log(`<${user}> ${msg}`); });
  b.on('message', (m) => {
    const text = m.toString();
    if (text && !/^<.+> /.test(text)) log(text);
  });
  b.on('death', () => { log('Bot died - respawning'); setTimeout(() => b.respawn && b.respawn(), 1000); });
  b.on('health', () => { if (b.health <= 0) setTimeout(() => b.respawn && b.respawn(), 1000); });
  b.on('kicked', (reason) => {
    let r = reason;
    try { r = JSON.stringify(typeof reason === 'string' ? JSON.parse(reason) : reason); } catch (_) {}
    log('Kicked: ' + r);
  });
  b.on('error', (e) => log('Error: ' + (e && e.message ? e.message : e)));
  b.on('end', (reason) => onEnd(reason || 'connection closed'));

  // never hang forever on a half-open connection
  setTimeout(() => {
    if (bot === b && status === 'connecting') onEnd('connect timeout');
  }, 45000);
}

// ---------- anti-AFK ----------
function randInt(a, z) { return Math.floor(Math.random() * (z - a + 1)) + a; }

function antiAfkTick() {
  if (!antiAfkOn || !bot || status !== 'online' || Date.now() < manualUntil) return;
  const b = bot;
  const roll = Math.random();
  if (roll < 0.35) {
    b.look(Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.8, false);
  } else if (roll < 0.6) {
    b.setControlState('jump', true);
    setTimeout(() => b.setControlState('jump', false), 250);
  } else if (roll < 0.8) {
    b.swingArm('right');
  } else if (roll < 0.9) {
    b.setControlState('sneak', true);
    setTimeout(() => b.setControlState('sneak', false), randInt(500, 1500));
  } else {
    const dir = ['forward', 'back', 'left', 'right'][randInt(0, 3)];
    b.setControlState(dir, true);
    setTimeout(() => b.setControlState(dir, false), randInt(200, 600));
  }
}
(function loop() {
  antiAfkTick();
  setTimeout(loop, randInt(8000, 22000));
})();

// ---------- never die from stray errors ----------
process.on('uncaughtException', (e) => log('uncaughtException: ' + e.message));
process.on('unhandledRejection', (e) => log('unhandledRejection: ' + (e && e.message ? e.message : e)));

// ---------- go ----------
server.listen(cfg.panelPort, '0.0.0.0', () => {
  log(`Control panel: http://localhost:${cfg.panelPort}  (live view on port ${cfg.viewerPort})`);
  if (cfg.panelToken === 'change-this-password') log('WARNING: change panelToken in config.json!');
  connect();
});
