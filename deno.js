// Optional single-process Deno host. One process owns the room list.
// deno run --allow-net=127.0.0.1:8080 deno.js
import { TICK_MS, originAllowed } from './city-room.js';
import { CityPool, requestedRoom } from './city-pool.js';

export function denoCity({origins = []} = {}) {
  const pool = new CityPool({onReport: event => console.warn('city-report', event)});
  let timer;
  function maintain() {
    if (!timer) timer = setInterval(() => {
      if (!pool.tick()) {
        clearInterval(timer);
        timer = undefined;
      }
    }, TICK_MS);
  }
  return request => {
    const {pathname, host, search} = new URL(request.url);
    if (request.method !== 'GET') return new Response(null, {status:405});
    if (pathname === '/health') return Response.json(pool.health(),
      {headers:{'Cache-Control':'no-store'}});
    const choice = requestedRoom(pathname + search);
    if (choice === null) return new Response(null, {status:404});
    if (!originAllowed(request.headers.get('origin'),host,origins)) return new Response(null,{status:403});
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return new Response(null,{status:426,headers:{Upgrade:'websocket'}});
    const {socket,response} = Deno.upgradeWebSocket(request);
    let admission;
    socket.onopen = () => {
      admission = pool.open(choice,{
        send: text => socket.send(text),
        close: (code,reason) => socket.close(code,reason),
        buffered: () => socket.bufferedAmount
      });
      if (admission) maintain();
    };
    socket.onmessage = event => admission?.city.message(admission.peer,event.data);
    socket.onerror = socket.onclose = () => admission?.city.leave(admission.peer);
    return response;
  };
}

if (import.meta.main) Deno.serve({hostname:'127.0.0.1', port:8080},denoCity());
