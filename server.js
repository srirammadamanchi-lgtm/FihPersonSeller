'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const MAX_PLAYERS = 8;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.glb': 'model/gltf-binary',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml'
};

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { res.writeHead(400); return res.end('Bad request'); }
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
  socket.on('create-room', (data, ack = () => {}) => {
    if (socket.data.room) return ack({ ok: false, message: 'You are already in a room.' });
    const code = newCode();
    if (!code) return ack({ ok: false, message: 'All room codes are in use. Try again shortly.' });
    const room = { code, hostId: socket.id, started: false, players: new Map() };
    room.players.set(socket.id, { name: nameOf(data && data.name), color: colorOf(data && data.color), alive: true, kills: 0 });
    rooms.set(code, room); socket.data.room = code; socket.join(code);
    ack({ ok: true, code, list: listOf(room) });
    io.to(code).emit('lobby', { code, list: listOf(room) });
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
    ack({ ok: true, code, list: listOf(room) });
    io.to(code).emit('lobby', { code, list: listOf(room) });
    console.log(`${socket.id} joined room ${code}`);
  });

  socket.on('start-match', (data, ack = () => {}) => {
    const room = getRoom(socket);
    if (!room || socket.id !== room.hostId) return ack({ ok: false, message: 'Only the host can start this room.' });
    if (room.started) return ack({ ok: false, message: 'This match has already started.' });
    if (room.players.size < 2) return ack({ ok: false, message: 'At least two players are needed.' });
    const map = Number.isInteger(data && data.map) ? Math.max(0, Math.min(3, data.map)) : 0;
    const seed = Number.isSafeInteger(data && data.seed) ? data.seed : Math.floor(Math.random() * 2_000_000_000) + 1;
    const list = listOf(room).map(({ id, name, color }) => ({ id, name, color }));
    const match = { seed, map, list, order: list.map(p => p.id) };
    room.started = true;
    ack({ ok: true });
    io.to(room.code).emit('match-start', match);
  });

  socket.on('room-event', payload => {
    const room = getRoom(socket);
    if (!room || !room.started || !validPayload(payload)) return;
    const message = { ...payload, id: socket.id };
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
    if (!['clock', 'out', 'over'].includes(payload.t)) return;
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
