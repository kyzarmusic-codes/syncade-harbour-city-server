# Harbour City multiplayer

This service runs **one city for up to 30 players**. Every connected player gets a session ID, a preset nickname and one of eight colours. Players can request seats, assist a shift and claim one of 30 forest plots. The server shares game positions, vehicle and activity numbers, health and preset greetings. It accepts no free text, account details or personal save files.

## Start a local game

1. Install Node.js 22.13 or newer. Open a terminal in the folder containing this README.
2. To serve the game from the same process, set `GAME_HTML` to the path of the online game’s `index.html`. The default path is `public/index.html`. The game is distributed separately and the server can also run on its own.
3. Run the commands below.

```sh
npm install
npm test
npm start
```

Open [the game](http://127.0.0.1:8080/) in two tabs and join the city in each. [The health check](http://127.0.0.1:8080/health) should show two players. The tests also connect 30 real local WebSocket clients, reject a 31st and refill a vacant slot.

### Share on a trusted local Wi-Fi network

Set `ALLOW_LAN=1` and `GAME_HTML` before starting the server. Open the host computer’s local IP address and port on each device. For example, a computer at 192.168.1.25 using the default port serves the game at `http://192.168.1.25:8080/`. Use the online build configured for a same-host WebSocket connection. This mode uses plain HTTP. Use it only on a trusted network and keep the port off the public internet.

## Host a public city

Use a single persistent Node.js web service with WebSocket upgrades enabled. Run `npm install` during setup, `npm start` as the start command and use `/health` for health checks. Set the service to **one instance** with one Node process. Extra processes would create separate cities. Keep the service awake when you need immediate joins.

Use HTTPS at the host or reverse proxy. Route the public WebSocket endpoint `wss://YOUR-HOST/city` to the same service without changing the path. The game client must point to that endpoint when it is hosted on another domain. A game served over HTTPS needs a secure WebSocket connection. Allow WebSocket upgrades and an idle timeout longer than 45 seconds at the proxy.

| Environment variable | Purpose |
| --- | --- |
| `PORT` | Hosting provider's HTTP port. Defaults to 8080. |
| `HOST` | Bind address. Defaults to loopback for local use and all interfaces when `PORT` is set or `ALLOW_LAN=1`. |
| `GAME_HTML` | Optional HTML entry file, served only at the root and `/index.html`. The older `GAME_FILE` variable also works. |
| `ALLOW_LAN` | Set to `1` to accept HTTP clients connecting to the same host and port on a local network. Disabled by default. |
| `ALLOWED_ORIGINS` | Optional comma-separated list of additional trusted game origins including scheme and port, with no trailing slash. |

The server already accepts the official game at `https://games.syncadesystems.com`, an HTTPS game on the same host, and loopback clients connecting to a local server. Keep server files out of any public static folder.

## Session behaviour

- The 31st person gets a full-city response. They can try again when someone leaves. The server never creates an overflow room.
- Positions are relayed up to eight times a second, only when changed. A newcomer must join within eight seconds. An unresponsive connection loses its place after 45 seconds.
- Blocking hides both players from each other for that session. Reporting also blocks and writes a `city-report` event to the server log with a timestamp, session IDs and any active preset speech code. An operator must review these events. There is no automated ban or external moderation service.
- Rides and work teams require a request and the host's approval. Requests expire after 20 seconds. A player can be a passenger and a helper on the same trip. The host can remove a guest, or a guest can leave voluntarily. Changing vehicle or ending work releases the relevant guests. Blocking also ends direct links between the two players.
- One driver controls the shared train. Seats are limited to 29 passengers on the train, 12 on a bus, one in a car and three in a rocket, boat or aircraft. Only the driver sends the vehicle movement. The passenger’s legacy position is hidden to prevent duplicate vehicles.
- Each host can take five helpers. A helper who marks their assistance before the host completes a task receives a fixed $25 game bonus, at most once in ten seconds per connection. A repeated completion cannot pay the same assistance twice.
- The room reserves at most one forest plot per player. A claim can be empty, occupied by a cabin or occupied by a treehouse. An occupied plot cannot be taken by another player. Disconnecting frees the live claim, so a returning player might need a different plot. The game keeps local saves. For a contested claim, a `plotBusy` notice suggests an available number in `free`. Claim it with another plot request.
- Presence, blocks, seat assignments, job assistance and plot reservations are held in memory. A server restart clears them. Balances, trades, inventory, local buildings, NPCs and career progress remain on the client. The server tracks consent, capacity and bonus limits. It relies on the game to report movement, health and completed tasks. These reports are unsuitable as proof for competitive outcomes.
- `deno.js` is an optional server-only adapter for a single persistent Deno process. Its clients should send `{"op":"ping"}` every 12 seconds when idle. The Node service is the tested deployment path.

## Client compatibility

The health endpoint and the WebSocket welcome message include `"links":1`. Wait for this flag in the welcome message before sending the new operations. The existing join and movement formats still work. A separate `links` packet carries the current train driver ID and visible players’ role and plot data. The server batches changes every 125 ms. A zero ID means that role is free.

| Client message | Result |
| --- | --- |
| `{"op":"offer","kind":"bus","job":5,"aux":[42,0]}` | Advertise a vehicle or job and up to 10 numeric activity values. Send an empty kind to end a ride, or job 0 to end a shift. |
| `{"op":"ask","id":2,"mode":"seat"}` | Ask player 2 for a ride. Use mode `team` to request a job. |
| `{"op":"answer","id":3,"mode":"seat","yes":true}` | Approve the request from player 3. Only the named host can answer it. |
| `{"op":"detach","mode":"seat","id":0}` | Leave a ride or withdraw a request. Hosts supply a guest ID to remove that guest. |
| `{"op":"plot","plot":12,"home":1}` | Claim lot 12 for a cabin. Home 0 means vacant and 2 means treehouse. Plot 0 with home 0 releases the claim. |
| `{"op":"assist"}` | Register one helper’s contribution. |
| `{"op":"finish"}` | Complete work and pay eligible helpers before updating the offer. |

## Multiplayer in space

Earth, orbit and every destination share a single room. A pilot sends a `rocket` offer and a passenger sends an empty vehicle kind with their own activity data. A player on Earth can request a seat during boarding, launch, orbit, descent or surface exploration. The pilot must accept each request. Each rocket has three passenger seats.

Every visible player's `links.rows` entry is available from orbit, including players travelling independently. A flight's `aux` array starts with stage, world index and role. Stage 0 is boarding, 1 is launch, 2 is orbit, 3 is descent and 4 is surface exploration. Launch and descent include flight progress. A surface packet carries `[4, world, role, x, z, heading, height, driving, speed]`. Render a surface visitor only when they have a full position on the local world. The main city movement type `-2` hides the Earth avatar while away.

When a passenger boards or a pilot changes stage or world, each seat immediately follows the pilot. The server sends the three flight values until the passenger reports their own position. A delayed update from a previous world cannot place a passenger back there. Leaving the seat clears the passenger's flight data.
