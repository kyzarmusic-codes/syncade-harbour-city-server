// Keep the shared map and its 30 plots intact in every instance. Socket
// admission reserves a place synchronously, even before the join packet.
import {CityRoom, CITY_LIMIT, LINKS_VERSION} from './city-room.js';

export const ROOM_COUNT = 5;

// Zero means automatic, null means an invalid route. Never turn a malformed
// room number into a silent join somewhere else.
export function requestedRoom(path) {
  if (path === '/city') return 0;
  const match = /^\/city\?room=([1-9][0-9]*)$/.exec(path);
  return match && Number(match[1]) <= ROOM_COUNT ? Number(match[1]) : null;
}

export class CityPool {
  constructor({onReport, now} = {}) {
    this.cities = Array.from({length:ROOM_COUNT}, (_, i) => new CityRoom({
      now, onReport: event => onReport?.({...event, room:i + 1})
    }));
  }

  health() {
    const rooms = this.cities.map(city => city.size);
    return {
      ok:true, players:rooms.reduce((sum,n) => sum + n, 0),
      limit:CITY_LIMIT, capacity:ROOM_COUNT * CITY_LIMIT, rooms,
      links:LINKS_VERSION, sports:1, version:'1.6.1', avatars:1, wardrobe:6144, caves:1, dining:1
    };
  }

  open(choice, socket) {
    const i = choice === 0
      ? this.cities.findIndex(city => city.connections.size < CITY_LIMIT)
      : choice - 1;
    const city = this.cities[i];
    if (!city || city.connections.size >= CITY_LIMIT) {
      try {
        socket.send(JSON.stringify({op:'full', room:choice, rooms:ROOM_COUNT}));
      } catch { /* The client may have gone away during admission. */ }
      try { socket.close(4001,'full'); } catch {}
      return null;
    }
    // Only the first outgoing packet needs room metadata. Leave state,
    // emotes, links and games on the room's shared pre-serialized path.
    const transport = {...socket, send(text) {
      transport.send = socket.send;
      const message = JSON.parse(text);
      if (message.op === 'welcome') {
        message.room = i + 1;
        message.rooms = ROOM_COUNT;
        text = JSON.stringify(message);
      }
      socket.send(text);
    }};
    const peer = city.open(transport);
    return peer && {city, peer};
  }

  tick() {
    let active = false;
    for (const city of this.cities) {
      // Process last-player cleanup before declaring the pool idle.
      if (city.connections.size || city.dirty || city.linksDirty) city.tick();
      if (city.connections.size) active = true;
    }
    return active;
  }
}
