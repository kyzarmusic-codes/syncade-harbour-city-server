// This room owns presence, colours and preset speech. Personal saves, purchased
// goods and economy data never cross this protocol. Times below are milliseconds.
export const CITY_LIMIT = 30;
export const CITY_SEED = 76372;
export const TICK_MS = 125;
export const MAX_FRAME = 512;
const JOIN_MS = 8000, IDLE_MS = 45000, PING_MS = 12000;
const MAX_BUFFER = 65536;
const local = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

export function originAllowed(origin, host, extra = []) {
  if (typeof origin !== 'string') return false;
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) return false;
  if (origin === 'https://games.syncadesystems.com' || extra.includes(origin)) return true;
  if (url.protocol === 'https:' && url.host === host) return true;
  try { return local(url.hostname) && local(new URL('http://' + host).hostname); }
  catch { return false; }
}

const number = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const integer = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const round = n => Math.round(n * 100) / 100;
const count = message => Object.keys(message).length;

function movement(m) {
  if (count(m) !== 8 ||
      !number(m.x, -4096, 4096) || !number(m.z, -4096, 4096) ||
      !number(m.y, -64, 2048) || !number(m.a, -1e6, 1e6) ||
      !number(m.v, -1024, 1024) || !number(m.hp, 0, 100) ||
      !Number.isInteger(m.type) || m.type < -2 || m.type > 15) return null;
  const angle = Math.atan2(Math.sin(m.a), Math.cos(m.a));
  return [round(m.x), round(m.z), round(m.y), Math.round(angle * 1000) / 1000,
          round(m.v), m.type, Math.round(m.hp)];
}

function close(transport, code, reason) {
  try { transport.close(code, reason); } catch { /* Already gone. */ }
}

function reject(transport, reason) {
  const full = reason === 'full';
  try {
    transport.send(JSON.stringify(full ? {op:'full'} : {op:'error', reason}));
  } catch { /* Failed sockets can be discarded immediately. */ }
  close(transport, full ? 4001 : 4002, reason);
}

export class CityRoom {
  constructor({now = Date.now, onReport = () => {}} = {}) {
    this.now = now;
    this.onReport = onReport;
    this.connections = new Set();
    this.members = new Map();
    this.nextId = 1;
    this.dirty = false;
  }
  get size() { return this.members.size; }
  get pending() { return this.connections.size - this.size; }

  open(transport) {
    if (this.size >= CITY_LIMIT || this.pending >= CITY_LIMIT * 2) {
      reject(transport, 'full');
      return null;
    }
    const now = this.now();
    const peer = {
      transport, id:0, opened:now, active:now, pinged:now,
      tokens:45, refill:now, said:-Infinity, reported:-Infinity,
      hidden:new Set(), last:''
    };
    this.connections.add(peer);
    return peer;
  }

  leave(peer) {
    if (!this.connections.delete(peer) || !peer.id) return;
    this.members.delete(peer.id);
    for (const other of this.members.values()) other.hidden.delete(peer.id);
    this.dirty = true;
  }

  fail(peer, reason) {
    if (!this.connections.has(peer)) return;
    this.leave(peer);
    reject(peer.transport, reason);
  }

  send(peer, text) {
    if (!this.connections.has(peer)) return;
    try {
      if ((peer.transport.buffered?.() || 0) > MAX_BUFFER) {
        this.leave(peer);
        close(peer.transport, 4003, 'slow');
        return;
      }
      peer.transport.send(text);
    } catch {
      this.leave(peer);
      close(peer.transport, 1011, 'socket');
    }
  }

  // A shared bucket limits movement, application messages and control frames.
  consume(peer) {
    if (!this.connections.has(peer)) return false;
    const now = this.now();
    peer.tokens = Math.min(45, peer.tokens + Math.max(0, now - peer.refill) * .03);
    peer.refill = now;
    if (peer.tokens < 1) {
      this.fail(peer, 'rate');
      return false;
    }
    peer.tokens -= 1;
    peer.active = now;
    return true;
  }

  pong(peer) { return this.consume(peer); }

  message(peer, text) {
    if (!this.consume(peer)) return;
    if (typeof text !== 'string' || !text || text.length > MAX_FRAME)
      return this.fail(peer, 'packet');
    let m;
    try { m = JSON.parse(text); } catch { return this.fail(peer, 'packet'); }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return this.fail(peer, 'packet');
    if (!peer.id) {
      if (m.op !== 'join' || count(m) !== 3 || !integer(m.name,63) || !integer(m.color,7))
        return this.fail(peer, 'join');
      if (this.size >= CITY_LIMIT) return this.fail(peer, 'full');
      const used = new Set(Array.from(this.members.values(), p => p.row[1]));
      let name = m.name;
      while (used.has(name)) name = (name + 1) % 64;
      peer.id = this.nextId++;
      // No position is announced until the client has finished spawning.
      peer.row = [peer.id,name,m.color,0,9,0,0,0,-2,100,0];
      this.members.set(peer.id, peer);
      this.dirty = true;
      this.send(peer, JSON.stringify({op:'welcome', id:peer.id, name, color:m.color,
        seed:CITY_SEED, limit:CITY_LIMIT}));
      return;
    }
    switch (m.op) {
      case 'move': {
        const move = movement(m);
        if (!move) return this.fail(peer, 'move');
        if (move.some((n,i) => n !== peer.row[i+3])) {
          for (let i=0; i<move.length; ++i) peer.row[i+3] = move[i];
          this.dirty = true;
        }
        return;
      }
      case 'say':
        if (count(m) !== 2 || !integer(m.code,8) || m.code === 0)
          return this.fail(peer, 'say');
        if (peer.active - peer.said >= 1500) {
          peer.said = peer.active;
          peer.row[10] = m.code;
          this.dirty = true;
        }
        return;
      case 'block':
      case 'report': {
        if (count(m) !== 2 || !Number.isSafeInteger(m.id) || m.id < 1)
          return this.fail(peer, 'target');
        const target = this.members.get(m.id);
        if (!target || target === peer) return; // Player might have just left.
        if (!peer.hidden.has(m.id)) {
          peer.hidden.add(target.id);
          target.hidden.add(peer.id);
          this.dirty = true;
        }
        if (m.op === 'report' && peer.active - peer.reported >= 10000) {
          peer.reported = peer.active;
          try {
            this.onReport({at:peer.active, reporter:peer.id, target:target.id, code:target.row[10]});
          } catch { /* A logging failure must not prevent blocking. */ }
        }
        return;
      }
      case 'ping':
        if (count(m) !== 1) return this.fail(peer, 'ping');
        return this.send(peer, '{"op":"pong"}');
      default:
        this.fail(peer, 'packet');
    }
  }

  tick() {
    const now = this.now();
    for (const peer of this.connections) {
      if (!peer.id && now - peer.opened >= JOIN_MS || now - peer.active >= IDLE_MS) {
        this.fail(peer, 'timeout');
        continue;
      }
      if (!peer.id) continue;
      if (peer.row[10] && now - peer.said >= 3000) {
        peer.row[10] = 0;
        this.dirty = true;
      }
      if (peer.transport.ping && now - peer.pinged >= PING_MS) {
        peer.pinged = now;
        try { peer.transport.ping(); } catch { this.fail(peer, 'socket'); }
      }
    }
    if (!this.dirty) return;
    this.dirty = false;
    const rows = Array.from(this.members.values(), peer => peer.row);
    const snapshot = players => JSON.stringify({op:'state', players});
    const all = snapshot(rows);
    for (const peer of this.members.values()) {
      const text = peer.hidden.size ? snapshot(rows.filter(row => !peer.hidden.has(row[0]))) : all;
      if (peer.last === text) continue;
      peer.last = text;
      this.send(peer, text);
    }
  }
}
