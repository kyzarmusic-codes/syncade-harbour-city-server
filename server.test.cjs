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

  function connect(join = player, from = gameOrigin, query = '') {
    const socket = new WebSocket(url + query, { origin: from })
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
  assert.deepEqual(await health(), { ok: true, players: 0, limit: 30, capacity: 150, rooms: [0,0,0,0,0], links: 1, sports: 1, version: '1.6.1', avatars: 1, wardrobe: 6144, caves: 1, dining: 1 })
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
  const extra = connect(player, gameOrigin, '?room=1')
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

test('real sockets share a bus, a shift and distinct plots without changing old player packets', async t => {
  const { join } = await fixture(t)
  const [driver,rider,helper] = await Promise.all([join(),join(),join()])
  assert.equal(rider.links,1)
  const row = (pkt,p) => pkt.rows.find(r => r.id === p.id)
  driver.send({op:'offer',kind:'bus',job:5,aux:[42,0]})
  driver.send({op:'plot',plot:2,home:2})
  await helper.wait('links',pkt => row(pkt,driver)?.home === 2)
  helper.send({op:'plot',plot:2,home:1})
  await helper.wait('notice',pkt => pkt.code === 'plotBusy')
  helper.send({op:'plot',plot:18,home:1})
  rider.send({op:'ask',mode:'seat',id:driver.id})
  helper.send({op:'ask',mode:'team',id:driver.id})
  for (const [mode,client] of [['seat',rider],['team',helper]]) {
    await driver.wait('ask',pkt => pkt.mode===mode && pkt.id===client.id)
    driver.send({op:'answer',mode,id:client.id,yes:true})
  }
  const roster = await helper.wait('links',pkt =>
    row(pkt,rider)?.seat===driver.id && row(pkt,helper)?.team===driver.id)
  assert.equal(row(roster,helper).plot,18)
  assert.deepEqual(row(roster,driver).aux,[42,0])
  await helper.state(list => list.length===3 && list.some(s => s[0]===rider.id && s[8]===-2))
  helper.send({op:'assist'})
  await driver.wait('links',pkt => row(pkt,helper)?.assisted)
  driver.send({op:'finish'})
  assert.deepEqual(await helper.wait('bonus'),{op:'bonus',amount:25,job:5})
  rider.discard()
  driver.close()
  await driver.wait('closed')
  const released = await rider.wait('links',pkt => !row(pkt,driver))
  assert.equal(row(released,rider).seat,0)
  assert.equal(row(released,helper).team,0)
  assert.equal(row(released,helper).plot,18)
  await rider.state(list => list.some(s => s[0]===rider.id && s[8]===-1))
})

test('real sockets board a flight in orbit and relay the crew to another rocket', async t => {
  const {join} = await fixture(t)
  const [captain,guest,other] = await Promise.all([join(),join(),join()])
  const link = (packet,p) => packet.rows.find(r => r.id===p.id)
  const fly = (p,aux) => p.send({op:'offer',kind:'rocket',job:10,aux})
  const position = (body,x) => [4,body,0,x,25,0.73,0,0,1]
  captain.send({...motion,type:-2})
  other.send({...motion,type:-2})
  guest.send(motion)
  fly(captain,[2,0,0])
  fly(other,position(21,2))
  await guest.wait('links',pkt => link(pkt,captain)?.aux[0]===2 && link(pkt,other)?.aux[1]===21)
  guest.send({op:'ask',mode:'seat',id:captain.id})
  await captain.wait('ask',pkt => pkt.id===guest.id)
  captain.send({op:'answer',mode:'seat',id:guest.id,yes:true})
  await guest.wait('links',pkt => link(pkt,guest)?.seat===captain.id)
  fly(captain,position(21,9))
  await guest.wait('links',pkt => link(pkt,captain)?.aux[0]===4)
  guest.send({op:'offer',kind:'',job:0,aux:position(21,15)})
  const crew = await other.wait('links',pkt => link(pkt,guest)?.aux[3]===15)
  assert.deepEqual(link(crew,guest).aux,position(21,15))
  assert.deepEqual(link(crew,captain).aux,position(21,9))
  assert.deepEqual(link(crew,other).aux,position(21,2))
  fly(other,[2,0,1])
  fly(captain,position(22,3))
  const orbit = await other.wait('links',pkt =>
    link(pkt,other)?.aux[0]===2 && link(pkt,captain)?.aux[1]===22)
  assert.deepEqual(link(orbit,guest).aux,[4,22,0])
  assert.equal(link(orbit,guest).seat,captain.id)
})

test('GAME_HTML can select the LAN index without exposing its directory', async t => {
  const old = process.env.GAME_HTML
  process.env.GAME_HTML = __filename
  let server
  try { server=createCityServer() }
  finally {
    if (old===undefined) delete process.env.GAME_HTML
    else process.env.GAME_HTML=old
  }
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async () => {
    const closed=once(server,'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  const base='http://127.0.0.1:'+server.address().port
  const html=await fetch(base+'/index.html')
  assert.equal(await html.text(),readFileSync(__filename,'utf8'))
  assert.equal((await fetch(base+'/server.cjs')).status,404)
})
