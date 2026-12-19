# Harbour City multiplayer

This service runs **one city for up to 30 players**. Every connected player gets a session ID, a unique preset nickname and one of eight colours. The server shares player movement, vehicle type, health and preset greetings. It never receives the player's save file, account information or free text.

## Start a local game

1. Install Node.js 22.13 or newer. Open a terminal in the folder containing this README.
2. Include the multiplayer game as `public/index.html` to serve the client from the same process. If the client is hosted separately, you can leave that file out.
3. Run the commands below.

```sh
npm install
npm test
npm start
```

Open [the game](http://127.0.0.1:8080/) in two tabs and join the city in each. [The health check](http://127.0.0.1:8080/health) should show two players. The tests also connect 30 real local WebSocket clients, reject a 31st and refill a vacant slot.

## Host a public city

Use a single persistent Node.js web service with WebSocket upgrades enabled. Run `npm install` during setup, `npm start` as the start command and use `/health` for health checks. Set the service to **one instance** with one Node process. Extra processes would create separate cities. Keep the service awake when you need immediate joins.

Use HTTPS at the host or reverse proxy. Route the public WebSocket endpoint `wss://YOUR-HOST/city` to the same service without changing the path. The game client must point to that endpoint when it is hosted on another domain. A game served over HTTPS needs a secure WebSocket connection. Allow WebSocket upgrades and an idle timeout longer than 45 seconds at the proxy.

| Environment variable | Purpose |
| --- | --- |
| `PORT` | Hosting provider's HTTP port. Defaults to 8080. |
| `HOST` | Bind address. Defaults to loopback for local use and all interfaces when PORT is set. |
| `GAME_FILE` | Optional alternative HTML entry file. Only this one file can be served at the site root. |
| `ALLOWED_ORIGINS` | Optional comma-separated list of additional trusted game origins including scheme and port, with no trailing slash. |

The server already accepts the official game at `https://games.syncadesystems.com`, an HTTPS game on the same host, and loopback clients connecting to a local server. To test another device on a trusted local network, bind the server to the LAN interface and add the exact game origin to `ALLOWED_ORIGINS`. Keep server files out of any public static folder.

## Session behaviour

- The 31st person gets a full-city response. They can try again when someone leaves. The server never creates an overflow room.
- Positions are relayed up to eight times a second, only when changed. A newcomer must join within eight seconds. An unresponsive connection loses its place after 45 seconds.
- Blocking hides both players from each other for that session. Reporting also blocks and writes a `city-report` event to the server log with a timestamp, session IDs and any active preset speech code. An operator must review these events. There is no automated ban or external moderation service.
- Presence and blocks are held in memory. Leaving or restarting releases those sessions. The room does not synchronise money, trades, private buildings, NPCs or career progress. Positions and health are client-reported. They are unsuitable as proof of rewards or competitive outcomes.
- `deno.js` is an optional server-only adapter for a single persistent Deno process. Its clients should send `{"op":"ping"}` every 12 seconds when idle. The Node service is the tested deployment path.
