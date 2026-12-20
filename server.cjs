'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {WebSocketServer, WebSocket} = require('ws');
const {CityRoom, CITY_LIMIT, LINKS_VERSION, MAX_FRAME, TICK_MS, originAllowed} = require('./city-room.js');

function createCityServer({
  gameFile = process.env.GAME_HTML || process.env.GAME_FILE || path.join(__dirname,'public','index.html'),
  allowLan = process.env.ALLOW_LAN === '1',
  origins = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  onReport = event => console.warn(JSON.stringify({event:'city-report', ...event}))
} = {}) {
  const room = new CityRoom({onReport});
  const game = fs.existsSync(gameFile) ? fs.readFileSync(gameFile) : null;
  const server = http.createServer({headersTimeout:10000, requestTimeout:15000}, (req,res) => {
    const route = req.url.split('?')[0];
    const reply = (status, type, data, extra={}) => {
      res.writeHead(status, {
        'Cache-Control':'no-store', 'Content-Type':type, 'X-Content-Type-Options':'nosniff',
        'Content-Length':Buffer.byteLength(data), ...extra
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    };
    const problem = (status,text,headers) => reply(status, 'text/plain; charset=utf-8', text, headers);
    if (req.method !== 'GET' && req.method !== 'HEAD') return problem(405,'GET only',{Allow:'GET, HEAD'});
    if (route === '/health') return reply(200,'application/json',JSON.stringify(
      {ok:true, players:room.size, limit:CITY_LIMIT, links:LINKS_VERSION}));
    if (game && (route === '/' || route === '/index.html'))
      return reply(200,'text/html; charset=utf-8',game);
    if (route === '/city') return problem(426,'WebSocket required',{Upgrade:'websocket'});
    problem(404,'Not found');
  });
  const sockets = new WebSocketServer({
    noServer:true, maxPayload:MAX_FRAME, perMessageDeflate:false, autoPong:false
  });
  const timer = setInterval(() => room.tick(),TICK_MS);
  timer.unref();
  server.on('upgrade',(req,socket,head) => {
    function reject(status) {
      socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    }
    if (req.url !== '/city') return reject('404 Not Found');
    if (!originAllowed(req.headers.origin,req.headers.host,origins,allowLan)) return reject('403 Forbidden');
    sockets.handleUpgrade(req,socket,head,ws => {
      ws.on('error',() => ws.terminate());
      const peer = room.open({
        send(text) {
          if (ws.readyState !== WebSocket.OPEN) throw Error('Disconnected');
          ws.send(text);
        },
        buffered:() => ws.bufferedAmount,
        ping:() => ws.ping(),
        close(code,reason) {
          ws.close(code,reason);
          const forced = setTimeout(() => ws.terminate(),2000);
          forced.unref();
          ws.once('close',() => clearTimeout(forced));
        }
      });
      if (!peer) return;
      ws.on('close',() => room.leave(peer));
      ws.on('message',(payload,binary) => room.message(peer,binary ? null : payload.toString('utf8')));
      ws.on('pong',() => room.pong(peer));
      ws.on('ping',data => { if (room.pong(peer)) ws.pong(data); });
    });
  });
  server.once('close',() => {
    clearInterval(timer);
    sockets.close();
  });
  server.shutdown = () => {
    for (const ws of sockets.clients) ws.close(1001,'restart');
    server.close();
    const deadline = setTimeout(() => { for (const ws of sockets.clients) ws.terminate(); },2000);
    deadline.unref();
  };
  return server;
}

module.exports = {createCityServer};
if (require.main === module) {
  const server = createCityServer();
  const host = process.env.HOST || (process.env.PORT || process.env.ALLOW_LAN === '1' ? '0.0.0.0' : '127.0.0.1');
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid PORT');
  server.listen(port,host,() => console.log('Harbour City listening on ' + host + ':' + server.address().port));
  process.once('SIGTERM',server.shutdown);
  process.once('SIGINT',server.shutdown);
}
