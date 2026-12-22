// This room owns presence, shared seats, work teams and temporary plot claims.
// A public avatar is one bounded number. Private save data stays on the device.
// All durations below are milliseconds.
export const CITY_LIMIT = 30;
export const CITY_SEED = 76372;
export const LINKS_VERSION = 1;
export const TICK_MS = 125;
export const MAX_FRAME = 512;
const JOIN_MS = 8000, IDLE_MS = 45000, PING_MS = 12000;
const MAX_BUFFER = 65536;
const ASK_MS = 20000, ASK_PAUSE = 1500, BONUS_PAUSE = 10000;
const SEATS = Object.freeze({'':0, car:1, air:3, bus:12, train:29, boat:3, rocket:3});
const TEAM_LIMIT = 5;
const modeOK = mode => mode === 'seat' || mode === 'team';
const targetOK = n => Number.isSafeInteger(n) && n > 0;
const local = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

export function originAllowed(origin, host, extra = [], allowLan = false) {
  if (typeof origin !== 'string') return false;
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) return false;
  if (origin === 'https://games.syncadesystems.com' || extra.includes(origin)) return true;
  if (url.host === host && (url.protocol === 'https:' || allowLan === true)) return true;
  try { return local(url.hostname) && local(new URL('http://' + host).hostname); }
  catch { return false; }
}

const number = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const integer = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const round = n => Math.round(n * 100) / 100;
const count = message => Object.keys(message).length;
// Space packets start with stage, destination and role. A seat follows the
// pilot between worlds, but each person owns their own surface coordinates.
// Keep legacy, unrecognised payloads opaque.
const flight = link => link?.kind === 'rocket' && link.aux.length >= 3 &&
  integer(link.aux[0],4) && Number.isSafeInteger(link.aux[1]);
const sameStage = (a,b) => a[0] === b[0] && a[1] === b[1];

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

// Eight numbered tables per downtown counter. Reservations belong to one
// city session. The client owns its bag, the room owns the shared bonus.
const COUNTERS = [[-48,-76],[48,-76],[-48,84],[48,84]];
const TABLES = 8, MEAL_PAUSE = 120000;
class Dining {
  constructor(room) {
    this.room = room;
    this.until = new Map();
    this.serial = 0;
    this.changed = false;
  }
  near(peer, key) {
    const [x,z] = COUNTERS[Math.floor(key/TABLES)];
    const r = peer.row;
    return !peer.match && !peer.link.kind && !peer.link.seat &&
      r[8] === -1 && r[9] > 0 && Math.abs(r[5]) <= 2 &&
      Math.hypot(r[3]-x,r[4]-z) <= 10;
  }
  leave(peer) {
    if (!peer.meal) return;
    peer.meal = null;
    this.changed = true;
  }
  check(peer) {
    if (peer.meal && !this.near(peer,peer.meal.key)) this.leave(peer);
  }
  expire(now) {
    for (const [key,end] of this.until) if (end <= now) {
      this.until.delete(key);
      for (const p of this.room.members.values()) {
        if (p.meal?.key === key) p.meal = {key,ate:false,drank:false,rewarded:false};
      }
      this.changed = true;
    }
  }
  command(peer, m) {
    const error = reason => this.room.send(peer,JSON.stringify({op:'tableError',reason}));
    const joining = m.act === 'join';
    const simple = m.act === 'sync' || m.act === 'leave';
    if ((!simple && !joining && m.act !== 'eat' && m.act !== 'drink') ||
        count(m) !== (simple ? 2 : 4) ||
        (!simple && (!integer(m.venue,COUNTERS.length-1) ||
         !integer(m.number,TABLES) || !m.number))) return this.room.fail(peer,'dine');
    peer.tableUpdates = true;
    if (m.act === 'sync') { this.changed = true; return; }
    if (m.act === 'leave') return this.leave(peer);
    const key = m.venue*TABLES+m.number-1;
    this.expire(peer.active);
    const party = [];
    for (const p of this.room.members.values()) {
      this.check(p);
      if (p.meal?.key === key) party.push(p);
    }
    if (!this.near(peer,key)) return error('distance');
    if (joining) {
      if (peer.meal?.key === key) return;
      if (party.some(p=>peer.hidden.has(p.id))) return error('unavailable');
      if (party.length >= 4) return error('full');
      peer.meal = {key,ate:false,drank:false,rewarded:false};
      this.changed = true;
      return;
    }
    if (peer.meal?.key !== key) return error('seat');
    const flag = m.act === 'eat' ? 'ate' : 'drank';
    if (peer.meal[flag]) return;
    peer.meal[flag] = true;
    this.changed = true;
    if (flag !== 'ate' || this.until.has(key) ||
        party.length !== 4 || party.some(p=>!p.meal.ate)) return;
    // A repeat tap, leaving and returning or an extra drink cannot pay twice.
    this.until.set(key,peer.active + MEAL_PAUSE);
    const receipt = JSON.stringify({op:'mealPaid',serial:++this.serial,venue:m.venue,number:m.number});
    for (const p of party) p.meal.rewarded = true;
    for (const p of party) this.room.send(p,receipt);
  }
  tick(now) {
    this.expire(now);
    for (const p of this.room.members.values()) this.check(p);
    if (!this.changed) return;
    this.changed = false;
    const waits = Array.from(this.until,([key,until])=>[key,Math.max(0,until-now)]);
    const seated = Array.from(this.room.members.values()).filter(p=>p.meal);
    for (const p of this.room.members.values()) {
      if (!p.tableUpdates) continue;
      const key = p.meal?.key ?? -1, counts = Array(COUNTERS.length*TABLES).fill(0), people = [];
      for (const q of seated) {
        if (!q.meal || p.hidden.has(q.id)) continue;
        counts[q.meal.key]++;
        if (q.meal.key === key) people.push([q.id,q.row[1],q.meal.ate,q.meal.drank]);
      }
      const text = JSON.stringify({op:'tables',key,counts,people,waits,rewarded:!!p.meal?.rewarded});
      if (text !== p.lastTables) {
        p.lastTables = text;
        this.room.send(p,text);
      }
    }
  }
}

import {Games} from './games.js'
export class CityRoom {
  constructor({now = Date.now, onReport = () => {}} = {}) {
    this.now = now;
    this.onReport = onReport;
    this.connections = new Set();
    this.members = new Map();
    this.nextId = 1;
    this.games = new Games(this);
    this.dining = new Dining(this);
    this.dirty = false;
    this.linksDirty = false;
    this.cavesDirty = false;
    this.train = 0;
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
      hidden:new Set(), last:'', lastLinks:'', look:2,
      cave:null, lastCaves:'',
      meal:null, tableUpdates:false, lastTables:'',
      asked:{seat:-Infinity,team:-Infinity}, rewarded:-Infinity, requests:{seat:null, team:null}
    };
    this.connections.add(peer);
    return peer;
  }

  leave(peer) {
    if (!this.connections.delete(peer) || !peer.id) return;
    this.games.leave(peer);
    this.dining.leave(peer);
    this.retire(peer, 'seat');
    this.retire(peer, 'team');
    this.members.delete(peer.id);
    if (peer.cave?.plot) this.cavesDirty = true;
    for (const other of this.members.values()) other.hidden.delete(peer.id);
    this.dirty = this.linksDirty = true;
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

  notice(peer, code) {
    this.send(peer, JSON.stringify({op:'notice', code}));
  }

  // A visitor can assist a job and ride in a vehicle independently. Each
  // relationship is one-hop, so a guest can never assign a guest of their own.
  detach(guest, mode) {
    if (!guest.link[mode]) return;
    if (mode === 'seat' && this.members.get(guest.link.seat)?.link.kind === 'rocket')
      guest.link.aux = [];
    guest.link[mode] = 0;
    if (mode === 'team') guest.link.assisted = false;
    else this.dirty = true;
    this.linksDirty = true;
  }

  // Cancel outstanding invitations too. An answer from an earlier trip must
  // not carry a guest onto a new service or into an unrelated job.
  retire(host, mode) {
    if (mode === 'seat' && this.train === host.id) this.train = 0;
    for (const guest of this.members.values()) {
      if (guest.link[mode] === host.id) this.detach(guest, mode);
      if (guest.requests[mode]?.host === host.id) guest.requests[mode] = null;
    }
  }

  // Presentation data is bounded and rounded. A driver sends at most ten
  // numbers, for example train track position or rocket stage and elapsed time.
  offer(peer, m) {
    if (count(m) !== 4 || typeof m.kind !== 'string' || !Object.hasOwn(SEATS,m.kind) ||
        !integer(m.job,31) || !Array.isArray(m.aux) || m.aux.length > 10 ||
        !m.aux.every(n => number(n,-1e6,1e6))) return this.fail(peer,'offer');
    if (peer.match && (m.kind||m.job)) return this.notice(peer,'busy');
    const l = peer.link;
    if ((m.kind && l.seat) || (m.job && l.team)) return this.notice(peer,'busy');
    if (m.kind === 'train' && this.train && this.train !== peer.id)
      return this.notice(peer,'trainBusy');
    let aux = m.aux.map(n => Math.round(n*1000)/1000);
    const pilot = this.members.get(l.seat)?.link;
    // The pilot may have moved on while the guest's last update was in flight.
    if (flight(pilot) && !sameStage(pilot.aux,aux)) aux = pilot.aux.slice(0,3);
    if (l.kind === m.kind && l.job === m.job && aux.length === l.aux.length &&
        aux.every((n,i) => n === l.aux[i])) return;
    if (l.kind !== m.kind) {
      this.retire(peer,'seat');
      if (m.kind) peer.requests.seat = null;
      if (m.kind === 'train') this.train = peer.id;
    }
    if (l.job !== m.job) {
      this.retire(peer,'team');
      if (m.job) peer.requests.team = null;
    }
    const changedStage = !sameStage(l.aux,aux);
    l.kind = m.kind;
    l.job = m.job;
    l.aux = aux;
    if (changedStage && flight(l)) {
      // Clear old surface positions immediately, even if a passenger is idle.
      for (const p of this.members.values())
        if (p.link.seat === peer.id) p.link.aux = aux.slice(0,3);
    }
    this.linksDirty = true;
  }

  conflict(guest, host, mode) {
    if (!host || host === guest || guest.hidden.has(host.id)) return 'unavailable';
    if (guest.match || host.match) return 'busy';
    const ride = mode === 'seat';
    if (!(ride ? host.link.kind : host.link.job)) return 'unavailable';
    if (guest.link[mode] || (ride ? guest.link.kind : guest.link.job)) return 'busy';
    const limit = ride ? SEATS[host.link.kind] : TEAM_LIMIT;
    let used = 0;
    for (const p of this.members.values()) if (p.link[mode] === host.id) used++;
    return used >= limit ? 'full' : '';
  }

  ask(guest, m) {
    if (count(m) !== 3 || !modeOK(m.mode) || !targetOK(m.id)) return this.fail(guest,'ask');
    if (guest.active - guest.asked[m.mode] < ASK_PAUSE) return this.notice(guest,'wait');
    const host = this.members.get(m.id);
    const code = this.conflict(guest,host,m.mode);
    if (code) return this.notice(guest,code);
    guest.asked[m.mode] = guest.active;
    guest.requests[m.mode] = {host:m.id, until:guest.active+ASK_MS};
    this.send(host,JSON.stringify({op:'ask', id:guest.id, mode:m.mode}));
    if (guest.requests[m.mode]) this.notice(guest,'sent');
    else this.notice(guest,'unavailable');
  }

  answer(host, m) {
    if (count(m) !== 4 || !modeOK(m.mode) || !targetOK(m.id) || typeof m.yes !== 'boolean')
      return this.fail(host,'answer');
    const guest = this.members.get(m.id);
    const request = guest?.requests[m.mode];
    if (!request || request.host !== host.id || request.until <= host.active)
      return this.notice(host,'expired');
    guest.requests[m.mode] = null;
    if (!m.yes) return this.notice(guest,'declined');
    // Acceptances are serialized. The final seat can never go to two guests.
    const code = this.conflict(guest,host,m.mode);
    if (code) {
      this.notice(host,code);
      this.notice(guest,code);
      return;
    }
    guest.link[m.mode] = host.id;
    if (m.mode === 'seat') {
      if (flight(host.link)) guest.link.aux = host.link.aux.slice(0,3);
      this.dirty = true;
    }
    this.linksDirty = true;
  }

  release(peer, m) {
    if (count(m) !== 3 || !modeOK(m.mode) || !(m.id === 0 || targetOK(m.id)))
      return this.fail(peer,'detach');
    if (!m.id) {
      peer.requests[m.mode] = null;
      this.detach(peer,m.mode);
      return;
    }
    const guest = this.members.get(m.id);
    if (guest?.link[m.mode] === peer.id) this.detach(guest,m.mode);
  }

  plot(peer, m) {
    if (count(m) !== 3 || !integer(m.plot,CITY_LIMIT) || !integer(m.home,2) ||
        (!m.plot && m.home)) return this.fail(peer,'plot');
    if (m.plot) for (const p of this.members.values()) {
      if (p !== peer && p.link.plot === m.plot) {
        // A fresh client may have no roster yet. Match the order of unplaced
        // players to available lots so simultaneous reconnects get distinct
        // suggestions, even if some players have blocked one another.
        let free = peer.link.plot;
        if (!free) {
          const used = new Set();
          let rank = 0;
          for (const other of this.members.values()) {
            if (other.link.plot) used.add(other.link.plot);
            else if (other.id < peer.id) rank++;
          }
          for (let lot = 1; lot <= CITY_LIMIT; lot++) {
            if (!used.has(lot) && rank-- === 0) { free = lot; break; }
          }
        }
        this.send(peer,JSON.stringify({op:'notice',code:'plotBusy',free}));
        return;
      }
    }
    // A failed move preserves the player's previous plot and building.
    peer.link.plot = m.plot;
    peer.link.home = m.home;
    this.linksDirty = true;
    // Even an idempotent request can be a reconnect confirming an empty lot.
    peer.lastLinks = '';
  }

  // Cave and forest reservations are independent. A zero plot on first
  // contact subscribes a new client without reserving a site. A disconnect
  // releases the reservation, while its local blueprint remains on device.
  cave(peer, m) {
    if (count(m) !== 3 || !integer(m.plot,CITY_LIMIT) || !integer(m.home,2) ||
        (!m.plot && m.home)) return this.fail(peer,'cave');
    let plot = m.plot;
    if (plot) {
      const taken = new Set();
      for (const other of this.members.values())
        if (other !== peer && other.cave?.plot) taken.add(other.cave.plot);
      // Reserve the fallback atomically. Two reconnecting clients can never
      // race to accept the same suggested lot, even after mutual blocking.
      if (taken.has(plot)) {
        plot = peer.cave?.plot || 1;
        while (taken.has(plot)) plot++;
      }
    }
    if (peer.cave?.plot !== plot || peer.cave.home !== m.home) {
      peer.cave = {plot, home:m.home};
      this.cavesDirty = true;
    }
    if (plot !== m.plot)
      this.send(peer,JSON.stringify({op:'caveMoved',requested:m.plot,plot,home:m.home}));
  }

  assist(peer, m) {
    if (count(m) !== 1) return this.fail(peer,'assist');
    if (!peer.link.team) return this.notice(peer,'unavailable');
    if (peer.link.assisted) return;
    peer.link.assisted = true;
    this.linksDirty = true;
    this.notice(peer,'helped');
  }

  finish(host, m) {
    if (count(m) !== 1) return this.fail(host,'finish');
    if (!host.link.job) return this.notice(host,'unavailable');
    for (const guest of this.members.values()) {
      if (guest.link.team !== host.id || !guest.link.assisted) continue;
      guest.link.assisted = false;
      this.linksDirty = true;
      if (host.active - guest.rewarded < BONUS_PAUSE) {
        this.notice(guest,'wait');
        continue;
      }
      guest.rewarded = host.active;
      this.send(guest,JSON.stringify({op:'bonus',amount:25,job:host.link.job}));
    }
  }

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
      peer.link = {id:peer.id,kind:'',job:0,aux:[],seat:0,team:0,plot:0,home:0,assisted:false};
      this.members.set(peer.id, peer);
      this.dirty = this.linksDirty = true;
      this.send(peer, JSON.stringify({op:'welcome', id:peer.id, name, color:m.color,
        seed:CITY_SEED, limit:CITY_LIMIT, links:LINKS_VERSION, sports:1, avatars:1, wardrobe:6144, caves:1, dining:1}));
      return;
    }
    switch (m.op) {
      // 8 tones x 6 cuts x 8 hair colours x 2 builds x 8 outfits.
      case 'look':
        if (count(m) !== 2 || !integer(m.code,6143)) return this.fail(peer,'look');
        if (peer.look !== m.code) {
          peer.look = m.code;
          this.dirty = true;
        }
        return;
      case 'match': return this.games.command(peer,m);
      case 'offer': return this.offer(peer,m);
      case 'ask': return this.ask(peer,m);
      case 'answer': return this.answer(peer,m);
      case 'detach': return this.release(peer,m);
      case 'plot': return this.plot(peer,m);
      case 'cave': return this.cave(peer,m);
      case 'dine': return this.dining.command(peer,m);
      case 'assist': return this.assist(peer,m);
      case 'finish': return this.finish(peer,m);
      case 'move': {
        const move = movement(m);
        if (!move) return this.fail(peer, 'move');
        if (move.some((n,i) => n !== peer.row[i+3])) {
          for (let i=0; i<move.length; ++i) peer.row[i+3] = move[i];
          this.dining.check(peer);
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
          if(peer.match&&peer.match===target.match)this.games.leave(peer,true);
          peer.hidden.add(target.id);
          target.hidden.add(peer.id);
          if (peer.meal && peer.meal.key === target.meal?.key) this.dining.leave(peer);
          this.dining.changed = true;
          this.cavesDirty = true;
          for (const mode of ['seat','team']) {
            if (peer.link[mode] === target.id) this.detach(peer,mode);
            if (target.link[mode] === peer.id) this.detach(target,mode);
            if (peer.requests[mode]?.host === target.id) peer.requests[mode] = null;
            if (target.requests[mode]?.host === peer.id) target.requests[mode] = null;
          }
          this.dirty = this.linksDirty = true;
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
      for (const mode of ['seat','team']) {
        if (peer.requests[mode]?.until <= now) {
          peer.requests[mode] = null;
          this.notice(peer,'expired');
        }
      }
      if (peer.row[10] && now - peer.said >= 3000) {
        peer.row[10] = 0;
        this.dirty = true;
      }
      if (peer.transport.ping && now - peer.pinged >= PING_MS) {
        peer.pinged = now;
        try { peer.transport.ping(); } catch { this.fail(peer, 'socket'); }
      }
    }
    this.games.tick(now);
    this.dining.tick(now);
    if (!this.dirty && !this.linksDirty && !this.cavesDirty) return;
    const motion = this.dirty, links = this.linksDirty;
    const lots = this.cavesDirty && Array.from(this.members.values())
      .filter(p=>p.cave?.plot).map(p=>[p.id,p.cave.plot,p.cave.home]);
    this.dirty = this.linksDirty = this.cavesDirty = false;
    // Preserve the original 11-number state row. Guests travel inside their
    // driver's vehicle and never materialise as a second colliding vehicle.
    const rows = motion && Array.from(this.members.values(), p => {
      if (!p.link.seat) return p.row;
      const [id,name,color,,,,,,,hp,code] = p.row;
      return [id,name,color,0,9,0,0,0,-2,hp,code];
    });
    // Match the order of the visible rows, including when a block hides a player.
    // Old clients can ignore this extra field and continue reading 11 numbers.
    const snapshot = players => {
      // Keep the legacy array valid on older clients and only add the
      // expanded palette when someone visible is wearing one of the new looks.
      const styles=players.map(row => this.members.get(row[0])?.look ?? 2);
      const extended=styles.some(code=>code>=3072);
      return JSON.stringify({op:'state',players,looks:extended?styles.map(code=>code%3072):styles,
        styles:extended?styles:undefined});
    };
    const all = motion && snapshot(rows);
    const linkRows = links && Array.from(this.members.values(), p => p.link);
    const linkText = (rows,train) => JSON.stringify({op:'links', rows, train});
    const shared = links && linkText(linkRows,this.train);
    for (const peer of this.members.values()) {
      if (lots && peer.cave) {
        const rows = lots.filter(([id])=>id !== peer.id && !peer.hidden.has(id));
        const text = JSON.stringify({op:'caves',rows});
        if (peer.lastCaves !== text) {
          peer.lastCaves = text;
          this.send(peer,text);
        }
      }
      if (links) {
        let text = shared;
        if (peer.hidden.size) {
          const mask = id => peer.hidden.has(id) ? 0 : id;
          const visible = linkRows.filter(l => !peer.hidden.has(l.id)).map(l => ({
            ...l, seat:mask(l.seat), team:mask(l.team), assisted:l.assisted && !!mask(l.team)
          }));
          text = linkText(visible,mask(this.train));
        }
        if (text !== peer.lastLinks) {
          peer.lastLinks = text;
          this.send(peer,text);
        }
      }
      if (!motion) continue;
      const text = peer.hidden.size ? snapshot(rows.filter(row => !peer.hidden.has(row[0]))) : all;
      if (peer.last === text) continue;
      peer.last = text;
      this.send(peer, text);
    }
  }
}
