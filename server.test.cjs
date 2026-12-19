// Real sockets on an ephemeral loopback port. No external services or game saves.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const { readFileSync } = require('node:fs')
const WebSocket = require('ws')
const { createCityServer } = require('./server.cjs')

const gameOrigin = 'https://games.syncadesystems.com'
const player = { op: 'join', name: 7, color: 3 }
const motion = { op: 'move', x: 2, z: 9, y: 0, a: 0, v: 1, type: -1, hp: 100 }

async function fixture(t) {
  const server = createCityServer({ gameFile: __filename })
  const clients = new Set()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    for (const socket of clients) socket.terminate()
    const done = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await done
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const url = origin.replace('http:', 'ws:') + '/city'

  function connect(join = player, from = gameOrigin) {
    const socket = new WebSocket(url, { origin: from })
    clients.add(socket)
    // Keep messages that arrived before the test began to wait for them.
    const packets = []
    const events = new EventEmitter()
    const send = packet => socket.send(JSON.stringify(packet))
    const push = packet => { packets.push(packet); events.emit('next', packet) }
    socket.on('open', () => send(join))
    socket.on('message', data => push(JSON.parse(data.toString())))
    socket.on('error', error => push({ op: 'socket-error', reason: error.message }))
    socket.on('close', code => {
      clients.delete(socket)
      push({ op: 'closed', code })
    })
    function wait(op, predicate = () => true) {
      const matches = msg => msg.op === op && predicate(msg)
      const seen = packets.find(matches)
      if (seen) return Promise.resolve(seen)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          events.off('next', receive)
          reject(new Error('Timed out awaiting ' + op + '. Last frame: ' +
            JSON.stringify(packets.at(-1))?.slice(0, 220)))
        }, 5000)
        function receive(msg) {
          if (!matches(msg)) return
          clearTimeout(timer)
          events.off('next', receive)
          resolve(msg)
        }
        events.on('next', receive)
      })
    }
    return {
      send, wait, close: () => socket.close(), discard: () => { packets.length = 0 },
      state: async predicate => (await wait('state', msg => predicate(msg.players))).players
    }
  }

  async function join(from) {
    const client = connect(player, from)
    const welcome = await client.wait('welcome')
    assert.equal(welcome.limit, 30)
    assert.equal(welcome.seed, 76372)
    assert.ok(Number.isInteger(welcome.id))
    assert.ok(Number.isInteger(welcome.name) && welcome.name >= 0 && welcome.name < 64)
    assert.equal(welcome.color, player.color)
    client.send(motion)
    return { ...client, ...welcome }
  }
  const health = async () => (await fetch(origin + '/health')).json()
  return { origin, url, connect, join, health }
}

test('only the game and public occupancy are served', async t => {
  const { origin, health } = await fixture(t)
  const expected = readFileSync(__filename, 'utf8')
  for (const path of ['/', '/index.html']) {
    const response = await fetch(origin + path)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^text\/html/)
    assert.equal(await response.text(), expected)
  }
  for (const path of ['/server.cjs', '/city-room.js', '/package.json', '/unknown']) {
    const response = await fetch(origin + path)
    assert.equal(response.status, 404)
    assert.ok(!(await response.text()).includes(expected))
  }
  assert.deepEqual(await health(), { ok: true, players: 0, limit: 30 })
})

test('untrusted origins and extra profile fields cannot enter the city', async t => {
  const { url, health, connect } = await fixture(t)
  const bad = new WebSocket(url, { origin: 'https://games.syncadesystems.com.invalid' })
  await assert.rejects(once(bad, 'open'))
  const invalid = connect({ ...player, nickname: 'arbitrary text' })
  await invalid.wait('error')
  await invalid.wait('closed')
  assert.equal((await health()).players, 0)
})

test('30 simultaneous players get unique identities, the 31st can retry a freed slot', async t => {
  const { origin, join, connect, health } = await fixture(t)
  const crowd = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    join(i % 2 ? origin : gameOrigin)))
  assert.equal(new Set(crowd.map(c => c.name)).size, 30)
  assert.equal(new Set(crowd.map(c => c.id)).size, 30)
  const snapshot = await crowd[0].state(rows => rows.length === 30)
  assert.deepEqual(new Set(snapshot.map(row => row[0])), new Set(crowd.map(c => c.id)))
  assert.equal((await health()).players, 30)
  const extra = connect()
  await extra.wait('full')
  await extra.wait('closed')
  assert.equal((await health()).players, 30)
  const leaving = crowd.pop()
  crowd[0].discard()
  leaving.close()
  await leaving.wait('closed')
  await crowd[0].state(rows => rows.length === 29 && !rows.some(row => row[0] === leaving.id))
  assert.equal((await health()).players, 29)
  const replacement = await join()
  assert.ok(!crowd.some(c => c.id === replacement.id || c.name === replacement.name))
  await replacement.state(rows => rows.length === 30)
  assert.equal((await health()).players, 30)
})

test('motion and emotes reach peers, blocking hides both sides but not bystanders', async t => {
  const { join } = await fixture(t)
  const [one, two, third] = await Promise.all([join(), join(), join()])
  await Promise.all([one, two, third].map(c => c.state(rows => rows.length === 3)))
  one.send({ ...motion, x: 10, z: -20, a: 1, v: 6, type: 3, hp: 92 })
  one.send({ op: 'say', code: 5 })
  const rows = await two.state(list => list.some(row => row[0] === one.id && row[10] === 5))
  assert.deepEqual(rows.find(row => row[0] === one.id),
    [one.id, one.name, one.color, 10, -20, 0, 1, 6, 3, 92, 5])
  two.send({ op: 'block', id: one.id })
  // A fresh position ensures we don't mistake the initial join snapshots for a block.
  third.send({ ...motion, x: 27 })
  for (const [client, hidden] of [[one, two], [two, one]]) {
    const visible = await client.state(list => list.length === 2 &&
      list.some(row => row[0] === third.id && row[3] === 27))
    assert.ok(!visible.some(row => row[0] === hidden.id))
    assert.ok(visible.some(row => row[0] === client.id))
  }
  one.send({ ...motion, x: 18 })
  await third.state(list => list.length === 3 && list.some(row => row[0] === one.id && row[3] === 18))
})
