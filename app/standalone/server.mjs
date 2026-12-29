import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import * as logic from './src/logic.js';

const root = resolve(fileURLToPath(new URL('../public/', import.meta.url)));
const port = Number(process.env.PORT || 3000);
const rooms = new Map();
const roomPattern = /^[A-Za-z0-9_-]{1,64}$/;
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.webp':'image/webp', '.png':'image/png', '.svg':'image/svg+xml', '.ico':'image/x-icon' };

function getRoom(name) {
  if (!rooms.has(name)) rooms.set(name, { status:'waiting', seats:[], state:null, result:null, sockets:new Map(), disconnectTimers:new Map(), name, visibility:'private' });
  return rooms.get(name);
}
function snapshot(room, playerId) {
  return { type:'state', status:room.status, seats:room.seats, you:playerId,
    connected:room.sockets.size, view:room.state ? logic.viewFor(room.state, playerId) : null,
    result:room.result, meta:logic.meta };
}
function send(ws, data) { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(data)); }
function broadcast(room) { for (const [ws, id] of room.sockets) send(ws, snapshot(room, id)); }
function error(ws, message) { send(ws, {type:'error', error:message}); }

const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/api/rooms' && req.method === 'GET') {
    const list = [...rooms.entries()].filter(([,r]) => r.visibility === 'public').map(([id,r]) => ({id,name:r.name || id,status:r.status,connected:r.sockets.size}));
    res.writeHead(200, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}).end(JSON.stringify({rooms:list})); return;
  }
  if (pathname === '/api/rooms' && req.method === 'POST') {
    let body=''; for await (const chunk of req) body += chunk;
    let data={}; try { data=JSON.parse(body || '{}'); } catch { res.writeHead(400).end(JSON.stringify({error:'Invalid request'})); return; }
    const id = `room-${Math.random().toString(36).slice(2,8)}`;
    const r=getRoom(id); r.name=String(data.name || 'Chaos House').slice(0,28); r.visibility=data.visibility === 'public' ? 'public' : 'private';
    res.writeHead(201, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}).end(JSON.stringify({id,name:r.name,visibility:r.visibility})); return;
  }
  let requested = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const path = resolve(root, requested);
  if (path !== root && !path.startsWith(root + sep)) { res.writeHead(403).end('forbidden'); return; }
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error('not a file');
    const body = await readFile(path);
    const ext = extname(path);
    const cache = (ext === '.html' || ext === '.js') ? 'no-store' : 'public, max-age=3600';
    res.writeHead(200, {'content-type':mime[ext] || 'application/octet-stream', 'cache-control':cache}).end(body);
  } catch { res.writeHead(404, {'content-type':'text/plain; charset=utf-8'}).end('not found'); }
});
const wss = new WebSocketServer({ noServer:true, maxPayload:16*1024 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  const match = url.pathname.match(/^\/ws(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (!match) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
  const name = match[1] || 'main';
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, name));
});
wss.on('connection', (ws, roomName) => {
  const room = getRoom(roomName);
  let playerId = null;
  room.sockets.set(ws, null);
  ws.on('message', raw => {
    if (raw.toString() === '__ping') { ws.send('__pong'); return; }
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { error(ws, 'invalid json'); return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) { error(ws, 'invalid message'); return; }
    if (msg.type === 'join') {
      if ((typeof msg.playerId !== 'string' && typeof msg.playerId !== 'number') || !String(msg.playerId)) { error(ws, 'playerId required'); return; }
      playerId = String(msg.playerId).slice(0,64);
      const pending = room.disconnectTimers.get(playerId);
      if (pending) { clearTimeout(pending); room.disconnectTimers.delete(playerId); }
      if (!room.seats.includes(playerId) && room.seats.length >= logic.meta.maxPlayers) { error(ws, 'room full'); return; }
      room.sockets.set(ws, playerId);
      if (!room.seats.includes(playerId)) room.seats.push(playerId);
      if (room.status === 'waiting' && room.seats.length >= logic.meta.minPlayers) { room.state = logic.setup(room.seats); room.status = 'playing'; }
      broadcast(room); return;
    }
    if (msg.type === 'world') { if (!playerId || !room.seats.includes(playerId)) { error(ws, 'join first'); return; } const state = msg.state && typeof msg.state === 'object' ? msg.state : {}; for (const [peer, peerId] of room.sockets) { if (peer !== ws && peer.readyState === peer.OPEN) send(peer, {type:'world', playerId, state}); } return; }
    if (msg.type === 'ping') { send(ws,{type:'pong'}); return; }
    if (!playerId || !room.seats.includes(playerId)) { error(ws, 'join first'); return; }
    if (msg.type === 'reset') {
      const enough = room.seats.length >= logic.meta.minPlayers;
      room.state = enough ? logic.setup(room.seats) : null;
      room.status = enough ? 'playing' : 'waiting'; room.result = null; broadcast(room); return;
    }
    if (msg.type !== 'action' || room.status !== 'playing') { error(ws, 'game is not in progress'); return; }
    const verdict = logic.validateAction(room.state, playerId, msg.action);
    if (!verdict.ok) { error(ws, verdict.error || 'invalid action'); return; }
    room.state = logic.applyAction(room.state, playerId, msg.action);
    const end = logic.isGameOver(room.state);
    if (end.over) { room.status = 'over'; room.result = end; }
    broadcast(room);
  });
  ws.on('close', () => {
    room.sockets.delete(ws);
    if (playerId && ![...room.sockets.values()].includes(playerId)) {
      const previous = room.disconnectTimers.get(playerId);
      if (previous) clearTimeout(previous);
      const timer = setTimeout(() => {
        room.disconnectTimers.delete(playerId);
        if ([...room.sockets.values()].includes(playerId)) return;
        room.seats = room.seats.filter(id => id !== playerId);
        if (room.seats.length < logic.meta.minPlayers) {
          room.status = 'waiting';
          room.state = null;
          room.result = null;
        }
        broadcast(room);
      }, 15000);
      room.disconnectTimers.set(playerId, timer);
    }
    broadcast(room);
  });
  ws.on('error', () => {});
});
server.listen(port, '0.0.0.0', () => console.log(`Chaos House standalone server listening on ${port}`));
