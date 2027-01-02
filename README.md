# Mini Game Mayhem

A 3D multiplayer browser party game platform built with **Three.js + Node.js + Socket.IO**.
Create a lobby with friends, spin the wheel to draw your game lineup, and battle it out across 6 plug-and-play 3D mini games!

## Features

- **Server-authoritative** real-time multiplayer movement (20Hz tick, client-side prediction + soft sync for a smooth feel)
- Up to **8 players** per lobby, and players can create their own lobbies
- A 3D hub scene to gather in (walk around, jump, chat); the host starts the session with one click
- **Spin-wheel game picks**: the mini-game lineup is drawn by the wheel; with 4 or fewer players in the lobby each person spins **twice**, otherwise once
- **Public lobbies** show up in the lobby browser; **private lobbies** are joinable only via a 6-character invite code
- 6 built-in mini games, all implementing one unified interface — new games plug in with no extra wiring
- Points **and coins** system: each game awards points by placement (5 / 3 / 2 / 1...) and pays a coin placement payout (15 / 10 / 6 / 4...) into every player's wallet — coins picked up in Coin Rush land there too. The final standings crown a champion
- **Coins & scores board**: the top-right of the lobby shows every player's coin wallet and session points, plus the all-time per-game highscores (biggest coin haul, most splats, fastest maze / race times, quickest sumo clear, win counts) — wallets and records persist across relogs and server restarts, keyed to each browser's guest account
- The host can kick players; players who join mid-game auto-spectate (and auto-join next round); disconnects are cleaned up automatically
- No build step: `npm install && npm start` and you are running

## Quick Start

```bash
npm install
npm start
# Open http://localhost:3000
```

**Running in a GitHub Codespace**:

```bash
git pull
npm install
npm start
```

Then set the visibility of port **3000** to Public in the Ports panel, and share the preview URL with your friends to play together.

> Tip: the environment variable `MGM_TIME_SCALE=0.25` scales all game durations to 1/4,
> which is handy for quick demos and testing (e.g. `MGM_TIME_SCALE=0.25 npm start`).
> `MGM_MIN_PLAYERS=1` lets a lone host spin the wheel for solo testing (by default a party session needs 2 players).

## Controls

| Key | Action |
| --- | --- |
| W A S D / Arrow keys | Move |
| Space | Jump |
| Mouse move | Aim (Snowball Splat) |
| Left click / F | Game action (sumo push, throw snowball) |
| Mouse drag / scroll | Orbit camera / zoom |

## Built-in Mini Games

| Game | How it plays |
| --- | --- |
| Sumo Arena | Shove rivals off the platform: F / click to push (knocks back anyone in front of you) |
| Floor is Lava | 3 rounds on an 8x8 grid — 80% of the tiles flood with lava after a warning; be the last one standing |
| Bomb Tag | 3 rounds — hug others to pass the bomb away; at zero it explodes, blowing up the holder and knocking back anyone nearby |
| Coin Rush | Grab coins against the clock; gold coins count triple |
| Maze Dash | A fresh random maze every round; race to the finish beacon |
| Snowball Splat | Aim with the mouse and throw snowballs; three hits freezes you |

## Grand Prix Racing

The host can start a **5-lap race** with the whole lobby from the room panel
(**Start Racing**) — the party wheel flow stays untouched. Up to 8 cars on
original circuits (Aurora Bay, Vulcan Ridge) with launch ramps, glowing boost
pads and a physics-based driving model: a dynamic bicycle model with Pacejka
tires, friction-ellipse combined grip, aero downforce, weight transfer and a
handbrake drift that emerges from the tire model (SPACE or SHIFT). Wall
contacts resolve as rigid-body impulses — skims wobble, grinds slide, head-on
slams crash into a tumble and hand back control — with a marshal nudge for
jammed karts and an **R** reset onto the track. Cars collide with each other
too: the server tests every pair as oriented boxes and trades bounded contact
impulses, so wheel-to-wheel racing and punts are physical. The engine note is
a **procedurally synthesized V12** — a 12-cylinder firing loop that scales
with the tach, a screaming high-rev wail, throttle-following exhaust load and
overrun crackle on lift-off. The race light rig rides along with the action
(long shadows, ACES tone mapping) and a top-right mini-map tracks every car
on the circuit. The server authoritatively validates ordered checkpoints
and laps; after the winner crosses, cars that never move are retired with a
**DNF** (zero points) and the race returns the whole lobby with the final
scoreboard. Full details, physics equations and tuning guide:
**[docs/RACING.md](docs/RACING.md)**.

## Lobby System

- The top-right **Coins & Scores board** tracks every player's coin wallet and session points, plus the all-time per-game highscores (biggest coin haul, most splats, fastest maze / race times, quickest sumo clear, win counts). Wallets and records are **persistent**: they survive closing the tab, rejoining later and even a full server restart (see [Persistence](#persistence) below)
- Below the coin rows sits the **Customise** button — it opens the shop pop-up (see [Shop & Customisation](#shop--customisation))
- When creating a lobby you choose **Public** (appears in the lobby browser) or **Private** (invite code only)
- Every lobby gets a 6-character invite code (e.g. `7H9ZHA`) that anyone in it can copy and share
- If the host leaves, ownership passes to the next player automatically; the host can also remove troublemakers
- Players who join mid-game are seated in spectate mode and return to the hub for the next round

## Persistence

Coins, session scores and the all-time highscore records are kept in a single JSON
file on the server, `data/state.json` (gitignored), through a tiny no-dependency
store ([server/persist.js](server/persist.js)):

- **Your browser is your account** — the client keeps a random guest ID in localStorage and sends it with every join, so your coin wallet and the current session's score come back on any rejoin with the same browser, even under a different nickname, a different IP or after a full server restart
- **Clearing your browser's site data resets progress** — the guest ID is the only identity, so wiping it (cookies & site data, not just the cache) starts a fresh account; there is nothing to log in to
- **Duplicate nicknames are fine** — two browsers using the same name get separate seats and separate wallets; the nickname is just a display label, rename freely
- **Payouts are banked to disk immediately** at the end of every round, so a crash, a Ctrl-C or a killed browser can never lose coins that were already earned
- **Highscores are all-time and shared**: every lobby shows the same records board, and a new record set in any lobby outlives the lobby and the server process
- Session points reset naturally when a new party session starts (the wheel or a race) — that's the match score, not your wallet
- `data/` is gitignored; delete `data/state.json` anytime to wipe the board. Set `MGM_DATA_FILE=/path/to/state.json` to relocate the store (tests do exactly that to stay isolated)
- Pre-upgrade saves keyed by nickname are adopted by the first browser that joins with the matching name; clients with no guest ID (old clients, test bots) keep the legacy nickname behavior
- **Shop purchases and worn outfits are part of the wallet**: `owned` (items bought) and `equipped` (worn per slot) ride along with coins on every save, rejoin and restart

## Shop & Customisation

Spend coins on cosmetics: the **Customise** button sits directly under the
coins/scores rows in the lobby and opens a pop-up with tabs per category
(**Hats / Wigs / Shirts / Pants / Dresses**), a **live 3D try-on** of your own
character with the selected item, and **Buy** / **Wear** / **Remove** per item.
Prices are multiples of 10 against the round payouts (15/10/6/4/3/2/1/1).

- **Slots stack**: hat + wig + shirt + pants are worn together. One exception: a **dress is a full outfit** — equipping it removes shirt + pants (hair/wig and hat stay), and putting a shirt or pants back on removes the dress. The rules are enforced **server-side** (`server/shop.js`)
- **You wear it everywhere**: equipped items are rendered on your character in the hub and in every mini-game (the one exception is Grand Prix, where you drive a car)
- **Try before you buy**: click any item to see it on your character in the preview pane; owned items switch between Wear/Remove
- **Everything is catalog data** — `client/assets/shop/catalog.json` (one entry per item: id, name, category, price, model file). To add items later: drop a GLB into `client/assets/shop/` and append an entry; to edit prices/names, edit the entry. Ownership is keyed by the item `id`, so renaming never breaks a purchase; removing an item just leaves it unworn
- **Item models self-provision**: the 56 GLBs are not in git — `npm start` runs `scripts/fetch-shop-assets.mjs` first, which downloads any missing model from the public asset bundle (`https://mgm-shop-assets-wlt5.zai-ai.site`, override with `MGM_ASSETS_URL`). It is idempotent and never blocks the server; re-run it any time to fill gaps
- **Wearing is anchor-based, hand-tunable**: every category has one entry in the catalog's `mount` table — the anchor bone, `from: bottom|top` (hats/wigs sit bottom-up on the skull; shirts/pants/dresses hang top-down from shoulders/waist), `up` (anchor height above the bone), `fwd` (forward nudge) and `w` (worn world width — items scale UNIFORMLY by it so every garment clears the body sideways, heights follow its natural proportions). A single item can override any field via `fit: {bone, from, up, fwd, w}`. Nudge `up`/`fwd`/`w` if a specific hat sits low or a dress clips
- Models are compressed GLBs (meshopt + WebP textures) and load lazily — the lobby only downloads items that are actually worn or previewed. The loader also normalises every model to its real bounding box and rescues broken Sketchfab materials (alpha-0 / textureless), so hand-fetched models keep working

## Project Structure

```
server/
  index.js              Express + Socket.IO entry (event wiring)
  lobby.js              Players / lobbies / invite codes
  shop.js               Shop catalog, prices and slot rules (server-authoritative)
  persist.js            Wallet/score/records store (single JSON file)
  physics.js            Server-authoritative movement, collisions, bounds
  rounds.js             Per-lobby round state machine (hub → wheel → countdown → game → results → awards)
  lottery.js            Spin-wheel draw queue (two spins per person with ≤ 4 players)
  mini-games/
    index.js            Game registry (the wheel's data source)
    base-game.js        The unified base class
    sumo-arena / floor-is-lava / bomb-tag / coin-rush
    maze-dash / snowball-splat
client/
  index.html            Page and UI overlays (English UI)
  css/style.css
  js/
    main.js             Client state machine and flow orchestration
    net.js              Socket.IO wrapper (ack timeout handling)
    scene.js            Three.js scene: local prediction + soft sync, environments, aiming and actions
    hud.js room.js wheel.js sfx.js shared.js
    games/              Visual modules mirroring the server-side games
    character/          Character loader / controller / animations
    shop/               Shop UI, item loading, worn-item rendering
  assets/shop/          catalog.json + the item GLBs (auto-downloaded on npm start)
test/
  simulate.js           Headless end-to-end simulation of all 6 games (logic test)
  shop.js               Shop rules + persistence suite
  smoke.js              Integration smoke test: real server + two bot clients
scripts/check.js        Repo-wide syntax check
```

## Protocol (Socket.IO Events)

| Direction | Event | Description |
| --- | --- | --- |
| C→S | `join` (implicit, registers on connect) | Server sends the `registry` game list |
| C→S | `lobby:list` / `lobby:create` / `lobby:join` / `lobby:leave` | Lobby CRUD (results returned via ack) |
| C→S | `lobby:start` / `lobby:kick` | Host starts the session / removes a player |
| C→S | `lottery:spin` | The current player spins the wheel |
| C→S | `player:input` `{mx, mz, j, aim}` | Move vector / jump / aim (50ms heartbeat) |
| C→S | `game:action` `{aim}` | Game action (sumo push / throw snowball) — validated server-side |
| C→S | `race:start` / `race:car` `{x,y,z,yaw,vx,vz,…}` | Grand Prix: host launches the race / car-state heartbeat (server validates laps itself) |
| S→C | `race:lap` / `race:cp` / `race:finish` / `race:dnf` / `race:bump` | Grand Prix race events (retirements, car-to-car impulses) |
| C→S | `chat:send` `{text}` | Lobby chat |
| C→S | `shop:list` / `shop:buy` `{itemId}` / `shop:equip` `{itemId}` / `shop:unequip` `{slot}` | Shop: read catalog / purchase / wear / take off (all validated server-side, results via ack; every change broadcasts a fresh `lobby:state`) |
| S→C | `registry` / `lobby:state` / `player:kicked` | Registry and lobby state (lobby:state also carries the `records` for the coins/scores board and every player's `equipped` outfit) |
| S→C | `lottery:turn` / `lottery:result` / `lottery:complete` | Wheel flow |
| S→C | `game:state` `{game, meta, ...}` | Round start (includes one-shot static data `meta`) |
| S→C | `game:countdown` `{t}` / `game:begin` `{endsAt}` | 3-2-1 countdown / go |
| S→C | `world:snapshot` `{players, g}` | 20Hz snapshot (players + dynamic game state) |
| S→C | `game:push` `{a, d, hits}` | Sumo push impact: attacker id, direction, victims hit (server-authoritative) |
| S→C | `game:boom` `{x, z, victim, rd, kn}` | Bomb Tag explosion: epicentre, victim, round, knocked-back ids (drives blast visuals + sound) |
| S→C | `round:end` / `game:over` / `chat:message` | Round results (with per-player `coinsEarned`) / final standings (with wallets) / chat |

## Adding a New Mini Game

1. Create a file in `server/mini-games/`, extend `BaseGame`, and implement as needed:
   - `init()`: place entities, reset players, build static data
   - `start()`: the countdown is over and the round is live
   - `update(dt)`: per-frame game logic (eliminations, entities, timers)
   - `onAction(p, {aim})`: a player's click/F action
   - `onPlayerLeft(id)`: a player disconnected mid-round
   - `isOver()`: when this round ends
   - `getResults()`: return `[{id, detail}]` sorted by placement
   - `payout()` *(optional)*: return a `Map` of playerId -> coins collected in-game, paid into wallets on top of the placement payout (see `coin-rush.js`)
   - `highscore()` *(optional)*: return the round's record candidate `{id, name, colorIndex, value, display, better}` for the lobby's Highscores board — `better: 'max'` or `'min'` picks the comparison. The default banks a win per survivor and records the top win count; games with a natural metric override it (see `coin-rush.js`, `maze-dash.js`)
   - `serializeStatic()`: one-shot static data (sent with `game:state`)
   - `state()`: per-frame dynamic data (sent as `world:snapshot.g`)
   - Static properties: `id` / `duration` (seconds) / `bump` (players shove each other) / `movement` (`standard` or `custom` for custom movement)
2. Register it in `GAMES` in `server/mini-games/index.js` — the wheel and the round flow pick it up automatically.
3. Create the matching visual module in `client/js/games/` (exporting `build(scene, meta)`,
   `apply(scene, g, dt)`, `reset()`), and register it in `client/js/games/index.js`.

## Tests

```bash
npm test                # Syntax check + headless simulation of all 6 games + regression suites + two-bot integration smoke test
npm run check           # Syntax check only
node test/simulate.js   # Game logic simulation only
node test/smoke.js      # Integration smoke test only (auto-starts and stops a real server)
```

## Roadmap

- [ ] In-game quick chat and emotes
- [ ] Reconnect on disconnect, free spectate camera
- [ ] Room customization (disable specific games, round count, durations)
- [ ] More mini games (one file each, following the guide above)
