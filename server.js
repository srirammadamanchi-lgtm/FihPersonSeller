'use strict';

require('dotenv').config();

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const PROFILE_FILE = path.join(DATA_DIR, 'profiles.json');
const SESSION_FILE = path.join(DATA_DIR, 'dev-session-secret');
const MAX_PLAYERS = 8;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const googleClient = new OAuth2Client();
fs.mkdirSync(DATA_DIR, { recursive: true });
let profiles = {};
try { profiles = JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8')); } catch {}
function getSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === 'production') throw new Error('Set SESSION_SECRET before starting in production.');
  if (!fs.existsSync(SESSION_FILE)) fs.writeFileSync(SESSION_FILE, crypto.randomBytes(48), { mode: 0o600, flag: 'wx' });
  return fs.readFileSync(SESSION_FILE);
}
const sessionSecret = getSessionSecret();
const sessionCookie = process.env.NODE_ENV === 'production' ? '__Host-fps_session' : 'fps_session';
const googleClientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
const weaponCosts = [0, 120, 400, 1200, 3500, 650];
const teamTargets = [10, 50, 100];
const roomOptions = data => ({ mode: data && data.mode === 'team-deathmatch' ? 'team-deathmatch' : 'battle-royale', target: teamTargets.includes(Number(data && data.target)) ? Number(data.target) : 10 });
const emptyProfile = sub => ({ sub, coins: 0, totalCoinsEarned: 0, kills: 0, deaths: 0, wins: 0, bestWave: 0, bestScore: 0, bestBrKills: 0, owned: [0], levels: [0, 0, 0, 0, 0, 0], equipped: 0, updatedAt: Date.now() });
function saveProfiles() {
  const tmp = PROFILE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(profiles, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, PROFILE_FILE);
}
function publicProfile(p) {
  return { coins: p.coins, totalCoinsEarned: p.totalCoinsEarned, kills: p.kills, deaths: p.deaths, wins: p.wins,
    bestWave: Number(p.bestWave) || 0, bestScore: Number(p.bestScore) || 0, bestBrKills: Number(p.bestBrKills) || 0,
    kdr: p.deaths ? +(p.kills / p.deaths).toFixed(2) : p.kills, owned: p.owned, levels: p.levels, equipped: p.equipped };
}
function cookieMap(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(part => {
    const i = part.indexOf('='); return i < 0 ? ['', ''] : [part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim())];
  }));
}
function signSession(sub) {
  const payload = Buffer.from(JSON.stringify({ sub, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function currentUser(req) {
  const token = cookieMap(req)[sessionCookie];
  if (!token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', sessionSecret).update(payload).digest();
  let actual;
  try { actual = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() && typeof data.sub === 'string' ? data.sub : null;
  } catch { return null; }
}
function sameOrigin(req) {
  try { return !!req.headers.origin && new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}
function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}
function readBody(req, limit = 24000) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { raw += chunk; if (raw.length > limit) { reject(new Error('Request body too large')); req.destroy(); } });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}
function setSessionCookie(res, value, maxAge = 30 * 24 * 60 * 60) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${sessionCookie}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}
function authErrorPage(res, message) {
  const safe = String(message).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign-in issue</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;background:#0b1d2a;color:#e8f4f8"><h1>Could not sign in</h1><p>${safe}</p><a style="color:#7fe0df" href="/">Return to the game</a></body>`);
}
async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/config') return sendJson(res, 200, { googleClientId: googleClientId || null });
  if (req.method === 'POST' && pathname === '/api/auth/google') {
    if (!googleClientId) return authErrorPage(res, 'Google sign-in is not configured on this server yet. See README.md.');
    let form;
    try { form = new URLSearchParams(await readBody(req)); } catch { return authErrorPage(res, 'The sign-in response was too large or could not be read.'); }
    const cookies = cookieMap(req), csrfCookie = cookies.g_csrf_token, csrfBody = form.get('g_csrf_token');
    if (!csrfCookie || !csrfBody || csrfCookie !== csrfBody) return authErrorPage(res, 'Google could not verify this sign-in request. Please try again.');
    const credential = form.get('credential');
    if (!credential || credential.length > 16000) return authErrorPage(res, 'Google did not return a valid sign-in token.');
    try {
      const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: googleClientId });
      const claims = ticket.getPayload();
      if (!claims || !claims.sub) return authErrorPage(res, 'Google returned an incomplete account profile.');
      const profile = profiles[claims.sub] || emptyProfile(claims.sub);
      profiles[claims.sub] = profile;
      saveProfiles();
      setSessionCookie(res, signSession(claims.sub));
      res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' }); return res.end();
    } catch (err) {
      console.error('Google token verification failed:', err.message);
      return authErrorPage(res, 'The Google sign-in could not be verified. Check the client ID and authorized site address, then try again.');
    }
  }
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Request origin was not accepted.' });
    setSessionCookie(res, '', 0); return sendJson(res, 200, { ok: true });
  }
  if ((req.method === 'GET' || req.method === 'POST') && pathname.startsWith('/api/profile')) {
    const sub = currentUser(req);
    if (!sub || !profiles[sub]) return sendJson(res, 401, { error: 'Sign in with Google to use a saved player profile.' });
    if (req.method === 'GET' && pathname === '/api/profile') return sendJson(res, 200, publicProfile(profiles[sub]));
    if (req.method !== 'POST' || pathname !== '/api/profile/action') return sendJson(res, 404, { error: 'Not found.' });
    if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Request origin was not accepted.' });
    let action;
    try { action = JSON.parse(await readBody(req, 3000)); } catch { return sendJson(res, 400, { error: 'Invalid request body.' }); }
    const p = profiles[sub], index = Number(action.index), amount = Number(action.amount);
    switch (action.type) {
      case 'earn-coins':
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > 5000) return sendJson(res, 400, { error: 'Invalid coin amount.' });
        p.coins += amount; p.totalCoinsEarned += amount; break;
      case 'kill': p.kills++; break;
      case 'death': p.deaths++; break;
      case 'win': p.wins++; break;
      case 'record': {
        const fields = { bestWave: 50, bestScore: 10000000, bestBrKills: 1000 };
        const key = String(action.key || ''), limit = fields[key], value = Number(action.value);
        if (!limit || !Number.isSafeInteger(value) || value < 0 || value > limit) return sendJson(res, 400, { error: 'Invalid saved record.' });
        p[key] = Math.max(Number(p[key]) || 0, value); break;
      }
      case 'sync-records': {
        const records = action.records || {};
        const fields = { bestWave: 50, bestScore: 10000000, bestBrKills: 1000, wins: 100000 };
        for (const [key, limit] of Object.entries(fields)) {
          const value = Number(records[key] || 0);
          if (!Number.isSafeInteger(value) || value < 0 || value > limit) return sendJson(res, 400, { error: 'Invalid saved records.' });
          p[key] = Math.max(Number(p[key]) || 0, value);
        }
        break;
      }
      case 'buy': {
        if (!Number.isInteger(index) || index < 1 || index >= weaponCosts.length || p.owned.includes(index)) return sendJson(res, 400, { error: 'Invalid weapon purchase.' });
        if (p.coins < weaponCosts[index]) return sendJson(res, 409, { error: 'Not enough saved coins.' });
        p.coins -= weaponCosts[index]; p.owned.push(index); p.equipped = index; break;
      }
      case 'equip':
        if (!Number.isInteger(index) || !p.owned.includes(index)) return sendJson(res, 400, { error: 'That weapon is not unlocked.' });
        p.equipped = index; break;
      case 'upgrade': {
        if (!Number.isInteger(index) || !p.owned.includes(index) || index >= weaponCosts.length) return sendJson(res, 400, { error: 'That weapon is not unlocked.' });
        const level = Number(p.levels[index] || 0), cost = Math.round((weaponCosts[index] * .4 + 60) * (level + 1));
        if (level >= 5) return sendJson(res, 409, { error: 'That weapon is already at its highest level.' });
        if (p.coins < cost) return sendJson(res, 409, { error: 'Not enough saved coins.' });
        p.coins -= cost; p.levels[index] = level + 1; break;
      }
      default: return sendJson(res, 400, { error: 'Unknown player action.' });
    }
    p.updatedAt = Date.now(); saveProfiles(); return sendJson(res, 200, publicProfile(p));
  }
  return sendJson(res, 404, { error: 'Not found.' });
}
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.glb': 'model/gltf-binary',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml'
};

const server = http.createServer(async (req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { res.writeHead(400); return res.end('Bad request'); }
  if (pathname.startsWith('/api/')) {
    try { return await handleApi(req, res, pathname); }
    catch (err) { console.error('API request failed:', err.message); if (!res.headersSent) return sendJson(res, 500, { error: 'The server could not complete that request.' }); return res.end(); }
  }
  if (pathname === '/data' || pathname.startsWith('/data/') || pathname === '/.env' || pathname.startsWith('/.env.')) {
    res.writeHead(404); return res.end('Not found');
  }
  const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(ROOT, requested);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.stat(file, (err, stat) => {
    const actual = !err && stat.isDirectory() ? path.join(file, 'index.html') : file;
    fs.readFile(actual, (readErr, data) => {
      if (readErr) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': mime[path.extname(actual).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
      res.end(data);
    });
  });
});

const io = new Server(server, { maxHttpBufferSize: 32_000 });
const nameOf = value => String(value || 'Fisher').trim().slice(0, 14) || 'Fisher';
const colorOf = value => Number.isFinite(Number(value)) ? (Number(value) >>> 0) & 0xffffff : 0xff8a6b;
const listOf = room => [...room.players.entries()].map(([id, p]) => ({ id, name: p.name, color: p.color, alive: p.alive, kills: p.kills }));
function newCode() {
  for (let tries = 0; tries < 200; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
  return null;
}
function getRoom(socket) {
  const code = socket.data.room;
  return code && rooms.get(code);
}
function validPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.t !== 'string') return false;
  try { return JSON.stringify(payload).length <= 12_000; } catch { return false; }
}

io.on('connection', socket => {
  socket.on('latency-ping', ack => { if (typeof ack === 'function') ack(); });

  socket.on('create-room', (data, ack = () => {}) => {
    if (socket.data.room) return ack({ ok: false, message: 'You are already in a room.' });
    const code = newCode();
    if (!code) return ack({ ok: false, message: 'All room codes are in use. Try again shortly.' });
    const room = { code, hostId: socket.id, started: false, options: roomOptions(data), players: new Map() };
    room.players.set(socket.id, { name: nameOf(data && data.name), color: colorOf(data && data.color), alive: true, kills: 0 });
    rooms.set(code, room); socket.data.room = code; socket.join(code);
    ack({ ok: true, code, list: listOf(room), options: room.options });
    io.to(code).emit('lobby', { code, list: listOf(room), options: room.options });
    console.log(`Room ${code} created (${socket.id})`);
  });

  socket.on('join-room', (data, ack = () => {}) => {
    const code = String(data && data.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, message: 'Room not found. Check the code or ask the host to create a room.' });
    if (room.started) return ack({ ok: false, message: 'That match has already started.' });
    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, message: 'That room is full.' });
    room.players.set(socket.id, { name: nameOf(data && data.name), color: colorOf(data && data.color), alive: true, kills: 0 });
    socket.data.room = code; socket.join(code);
    ack({ ok: true, code, list: listOf(room), options: room.options });
    io.to(code).emit('lobby', { code, list: listOf(room), options: room.options });
    console.log(`${socket.id} joined room ${code}`);
  });

  socket.on('room-options', data => {
    const room = getRoom(socket);
    if (!room || room.started || socket.id !== room.hostId) return;
    room.options = roomOptions({ ...room.options, ...data });
    io.to(room.code).emit('lobby', { code: room.code, list: listOf(room), options: room.options });
  });

  socket.on('start-match', (data, ack = () => {}) => {
    const room = getRoom(socket);
    if (!room || socket.id !== room.hostId) return ack({ ok: false, message: 'Only the host can start this room.' });
    if (room.started) return ack({ ok: false, message: 'This match has already started.' });
    if (room.players.size < 2) return ack({ ok: false, message: 'At least two players are needed.' });
    const map = Number.isInteger(data && data.map) ? Math.max(0, Math.min(3, data.map)) : 0;
    const seed = Number.isSafeInteger(data && data.seed) ? data.seed : Math.floor(Math.random() * 2_000_000_000) + 1;
    const list = listOf(room).map(({ id, name, color }, i) => ({ id, name, color, ...(room.options.mode === 'team-deathmatch' ? { team: i % 2 } : {}) }));
    const match = { seed, map, list, order: list.map(p => p.id), mode: room.options.mode, target: room.options.target };
    room.started = true;
    ack({ ok: true });
    io.to(room.code).emit('match-start', match);
  });

  socket.on('room-event', payload => {
    const room = getRoom(socket);
    if (!room || !room.started || !validPayload(payload)) return;
    const message = { ...payload, id: socket.id };
    if (payload.t === 'team-hit') {
      if (socket.id !== room.hostId) io.to(room.hostId).emit('room-event', message);
      return;
    }
    if (payload.t === 'dead') {
      if (socket.id !== room.hostId) io.to(room.hostId).emit('room-event', message);
      return;
    }
    if (!['st', 'fish', 'pick', 'melee'].includes(payload.t)) return;
    socket.to(room.code).emit('room-event', message);
  });

  socket.on('host-broadcast', payload => {
    const room = getRoom(socket);
    if (!room || !room.started || socket.id !== room.hostId || !validPayload(payload)) return;
    if (!['out', 'over', 'team-state', 'team-respawn', 'team-over'].includes(payload.t)) return;
    io.to(room.code).except(socket.id).emit('room-event', payload);
  });

  socket.on('disconnect', () => {
    const room = getRoom(socket);
    if (!room) return;
    if (socket.id === room.hostId) {
      io.to(room.code).emit('room-closed', { message: 'The host left the room.' });
      rooms.delete(room.code);
      console.log(`Room ${room.code} closed`);
    } else {
      room.players.delete(socket.id);
      if (room.started) io.to(room.code).emit('room-event', { t: 'player-left', id: socket.id });
      else io.to(room.code).emit('lobby', { code: room.code, list: listOf(room) });
      console.log(`${socket.id} left room ${room.code}`);
    }
    delete socket.data.room;
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Fih Person Seller + Socket.IO listening on http://localhost:${PORT}`);
});
