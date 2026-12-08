# A Long Way Down

A one-tap 3D betting-style game for the Rollerz platform. Tap to place the stake; the character steps off
a clifftop or rooftop and ragdolls down through procedurally generated sections of cliff face and
apartment blocks, bouncing off rocks, lamps and signs, smashing gnome huts, clotheslines and the odd
bag of sugar, until a ledge or balcony stops the fall. Runs on desktop and mobile and installs as a PWA.

```bash
npm install
npm run dev      # play at http://localhost:5173 (demo session on the Rollerz testing environment)
npm run build    # production build + service worker in dist/
npm run sim      # check the planner can build a fall for any stake and multiple
```

## Platform and maths (Rollerz SDK, Single Shot)

The game holds no maths of its own. Balance, stakes and the result of every round come from the
Rollerz platform through its SDK, using the **Single Shot** engine; the client only decides what the
result looks like. `src/platform.js` is the one file that talks to the SDK:

| Step | Call | Notes |
| --- | --- | --- |
| Connect | `sdk.init({ engineId: sdk.Engines.SINGLE_SHOT })` then `sdk.openGame()` | Gives the balance, currency format, play amounts and demo/real mode. |
| Stake | `sdk.getPlayAmounts()` | The bet selector only offers these amounts. |
| Play | `sdk.play(stake)` | The server takes the stake and returns `totalWinAmount` (stake x `data.multiple`). That amount is the target total of the fall. |
| Show | `ragency.updateWin` / `ragency.reportResult` | Reports the win counter as it climbs and the final total, so the platform can verify the screen matched the result. |
| Collect | `sdk.collect(roundId)` | Pays the win and closes the round; retried on failure, and no new round starts until it succeeds. |

Safeguards: a round id is kept in `localStorage` until collected, so a round interrupted by a closed
tab is settled on the next launch; a play is never re-sent after a timeout; session-end, blocked and
"already open elsewhere" errors stop the game with a message (and a lobby link when the launch gave
one); if the SDK cannot be reached nothing can be played. All amounts are integers in the currency's
minor units and are formatted with the session's own currency settings.

**Environment.** `index.html` loads the SDK and Ragency scripts from `VITE_ROLLERZ_URL` (set in
`.env`, testing by default). For a production release build with:

```bash
VITE_ROLLERZ_URL=https://prod.rollerz.dev npm run build
```

**Preset.** Single Shot presets are payout ladders (`classic`, `steady`, `spiky`, `always-pays`,
`ragency`). The session opens on the engine default (`classic`); set `PRESET` at the top of
`src/main.js` to use another.

**Testing outcomes.** On a demo launch of the testing environment, add `?cheat=TOP_BAND`, `?cheat=NO_WIN`
or `?cheat=BAND_0` ... `BAND_11` to force the next rounds. The server ignores these everywhere else.

## How a round works

1. **Result** (`src/platform.js`) - `sdk.play(stake)` fixes the win on the server *before* anything moves.
2. **Brief** (`src/outcome.js`) - picks how deep the fall goes for that win (bigger multiples fall
   further; a round that pays nothing drops one or two sections without touching anything). Seeded by
   the round id. It never changes the amount.
3. **Plan** (`src/planner.js`) - a piecewise-ballistic fall is laid out through the sections. Objects
   are placed *on* the trajectory (and decoys safely off it), the floor opening goes where the path
   crosses the floor, and a stopper is placed where the total has been reached. The win is then split
   across every bounce, smash and section clear so they add up to exactly the server's amount.
4. **Show** (`src/main.js`, `src/ragdoll.js`, `src/world/`) - the torso follows the planned path while
   the rest of the body is a verlet ragdoll colliding with the scenery; chunks are generated from the
   plan plus a decor seed.
5. **Settle** - when he comes to rest the shown total is reported and the round is collected.

Add `?biome=cliff` or `?biome=building` to pick the starting scene.
