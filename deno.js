// Optional single-process Deno host. One process must own the whole city.
// deno run --allow-net=127.0.0.1:8080 deno.js
import { CityRoom, CITY_LIMIT, LINKS_VERSION, TICK_MS, originAllowed } from './city-room.js';

export function denoCity({origins = []} = {}) {
  const room = new CityRoom({onReport: event => console.warn('city-report', event)});
  let timer;
  function maintain() {
    if (!timer) timer = setInterval(() => {
      room.tick();
      if (!room.connections.size) {
        clearInterval(timer);
        timer = undefined;
      }
    }, TICK_MS);
  }
  return request => {
    const {pathname, host, search} = new URL(request.url);
    if (request.method !== 'GET') return new Response(null, {status:405});
    if (pathname === '/health') return Response.json({ok:true,players:room.size,limit:CITY_LIMIT,links:LINKS_VERSION},
      {headers:{'Cache-Control':'no-store'}});
    if (pathname !== '/city' || search) return new Response(null, {status:404});
    if (!originAllowed(request.headers.get('origin'),host,origins)) return new Response(null,{status:403});
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return new Response(null,{status:426,headers:{Upgrade:'websocket'}});
    const {socket,response} = Deno.upgradeWebSocket(request);
    let peer;
    socket.onopen = () => {
      peer = room.open({
        send: text => socket.send(text),
        close: (code,reason) => socket.close(code,reason),
        buffered: () => socket.bufferedAmount
      });
      if (peer) maintain();
    };
    socket.onmessage = event => room.message(peer,event.data);
    socket.onerror = socket.onclose = () => room.leave(peer);
    return response;
  };
}

if (import.meta.main) Deno.serve({hostname:'127.0.0.1', port:8080},denoCity());
