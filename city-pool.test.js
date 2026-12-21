// The burst test opens only local loopback sockets. No game account or save
// is needed. Names, colours, positions and plots are synthetic.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import WebSocket from 'ws';
import serverAPI from './server.cjs';
import {CityPool, requestedRoom} from './city-pool.js';
import {denoCity} from './deno.js';

const join = {op:'join', name:3, color:2};

async function server(t) {
  const app = serverAPI.createCityServer({gameFile:''});
  const sockets = new Set();
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    const end = once(app,'close');
    app.close();
    app.closeAllConnections();
    await end;
  });
  const origin = 'http://127.0.0.1:' + app.address().port;
  const health = async () => (await fetch(origin + '/health')).json();
  function connect(index, query = '') {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/city' + query, {origin});
    sockets.add(socket);
    const client = {
      index, socket, players:[], roster:[], frames:0,
      send: m => socket.send(JSON.stringify(m))
    };
    return new Promise((resolve,reject) => {
      socket.on('error',reject);
      socket.once('open', () => client.send({...join,name:index%64,color:index%8}));
      socket.once('close', code => {
        sockets.delete(socket);
        client.closed = code;
        reject(new Error('No welcome before socket close ' + code));
      });
      socket.on('message', data => {
        const m = JSON.parse(data.toString());
        if (m.op === 'welcome' || m.op === 'full') {
          client.hello = m;
          resolve(client);
        } else if (m.op === 'state') {
          client.players = m.players;
          client.looks = m.looks;
          client.frames++;
        } else if (m.op === 'links') client.roster = m.rows;
        else if (m.op === 'error' || m.op === 'notice') client.error = m;
      });
    });
  }
  return {connect, health};
}

async function until(ready, why) {
  const start = performance.now();
  while (!await ready()) {
    if (performance.now()-start > 8000) assert.fail(why);
    await pause(25);
  }
}

test('100 concurrent joins and movement, isolated rooms and fill to 150', {timeout:45000}, async t => {
  const {connect,health} = await server(t);
  const clients = await Promise.all(Array.from({length:100}, (_,i) => connect(i+1)));
  const expected = [30,30,30,10,0];
  for (const c of clients) {
    assert.equal(c.hello.op,'welcome');
    assert.equal(c.hello.rooms,5);
    assert.equal(c.hello.limit,30);
    assert.equal(c.hello.avatars,1);
    c.send({op:'look',code:c.index*29});
  }
  const info = await health();
  assert.equal(info.players,100);
  assert.equal(info.capacity,150);
  assert.deepEqual(info.rooms,expected);
  const groups = expected.map((count,i) => {
    const group = clients.filter(c => c.hello.room === i+1);
    assert.equal(group.length,count);
    assert.equal(new Set(group.map(c => c.hello.id)).size,count);
    return group;
  });
  // Each active room may claim plot 7 without colliding with a different
  // instance. Every player sends a distinct X marker across 16 updates.
  for (const g of groups) g[0]?.send({op:'plot',plot:7,home:1});
  for (let step=1;step<=16;step++) {
    for (const c of clients) c.send({op:'move', x:c.index, z:step, y:0, a:0, v:1, type:-1, hp:100});
    await pause(125);
  }
  await until(() => clients.every(c => c.players.length === expected[c.hello.room-1] &&
    c.players.every(row => row[4] === 16)), 'Did not receive the final movement update');
  for (const group of groups) for (const c of group) {
    assert.equal(c.error,undefined);
    assert.equal(c.closed,undefined);
    assert.deepEqual(new Set(c.players.map(row => row[3])), new Set(group.map(p => p.index)));
    assert.deepEqual(c.looks,c.players.map(row => row[3]*29));
    assert.equal(c.roster.length, group.length);
    assert.deepEqual(c.roster.filter(r => r.plot === 7).map(r => r.id), [group[0].hello.id]);
  }
  t.diagnostic('100 clients exchanged 100 avatars and 1,600 moves. All observed only their own room.');
  const pinned = await connect(101,'?room=5');
  assert.equal(pinned.hello.room,5);
  const targetFull = await connect(102,'?room=2');
  assert.deepEqual(targetFull.hello,{op:'full',room:2,rooms:5});
  await until(() => targetFull.closed === 4001,'Full room did not close');
  assert.deepEqual((await health()).rooms,[30,30,30,10,1]);
  await Promise.all(Array.from({length:49},(_,i) => connect(103+i)));
  assert.deepEqual((await health()).rooms,[30,30,30,30,30]);
  const overflow = await connect(152);
  assert.deepEqual(overflow.hello,{op:'full',room:0,rooms:5});
  await until(() => overflow.closed === 4001,'Full server did not close');
  assert.equal((await health()).players,150);
  const exiting = groups[1][0];
  exiting.socket.close();
  await until(async () => (await health()).players === 149,'Room slot not released');
  const next = await connect(153);
  assert.equal(next.hello.room,2);
  assert.notEqual(next.hello.id,exiting.hello.id);
  assert.equal((await health()).players,150);
});

test('room queries must be exact, including on the real WebSocket route', async t => {
  const {connect,health} = await server(t);
  assert.equal(requestedRoom('/city'),0);
  for (const suffix of ['?room=0','?room=6','?room=01','?room=-4','?room=1&room=2','?room=1x','?other=1']) {
    assert.equal(requestedRoom('/city'+suffix),null);
    await assert.rejects(connect(1,suffix),/404/);
  }
  assert.deepEqual((await health()).rooms,[0,0,0,0,0]);
});

test('pending joins reserve slots once, expire and release capacity', () => {
  let time = 0;
  const pool = new CityPool({now:() => time});
  const first = Array.from({length:30}, () => pool.open(0,{send(){},close(){}}));
  assert.equal(first[0].city.pending,30);
  assert.equal(pool.health().players,0);
  const next = pool.open(0,{send(){},close(){}});
  next.city.message(next.peer,JSON.stringify(join));
  assert.deepEqual(pool.health().rooms,[0,1,0,0,0]);
  time += 8100;
  assert.equal(pool.tick(),true);
  assert.equal(first[0].city.pending,0);
  const replacement = pool.open(0,{send(){},close(){}});
  assert.equal(replacement.city,first[0].city);
});

test('Deno adapter routes a room and reports the same occupancy with a simulated upgrade', t => {
  const previous = globalThis.Deno;
  const messages = [];
  const socket = {send: data => messages.push(JSON.parse(data)), bufferedAmount:0};
  globalThis.Deno = {upgradeWebSocket: () => ({socket,response:'upgraded'})};
  t.after(() => {
    socket.onclose?.();
    if (previous === undefined) delete globalThis.Deno;
    else globalThis.Deno = previous;
  });
  const handle = denoCity();
  const url = 'http://127.0.0.1:8080';
  const request = path => new Request(url + path,{headers:{origin:url,upgrade:'websocket'}});
  assert.equal(handle(request('/city?room=8')).status,404);
  assert.equal(handle(request('/city?room=3')),'upgraded');
  socket.onopen();
  socket.onmessage({data:JSON.stringify(join)});
  assert.equal(messages[0].room,3);
  return handle(request('/health')).json().then(result => assert.deepEqual(result.rooms,[0,0,1,0,0]));
});
