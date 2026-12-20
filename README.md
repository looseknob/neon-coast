# NEON COAST

NEON COAST is an original 2D pixel-art arcade flight game set over a glowing neon coastal city at night. You fly a small plane in a cockpit view over a city built entirely in code, pass 40 glowing rings, catch pink flamingo balloons, and tune three radio stations while Salty the seagull complains from the wing.

Every building, hotel, palm, bridge, ring, balloon, the plane, Salty and the dashboard are drawn as 2D pixel art by the game's own code. The game uses no image files, no libraries at runtime and no network calls.

## Play

You need Node.js 22 or newer.

```
npm install
npm run dev
```

Open the address Vite prints, usually http://localhost:3000.

To build a static version:

```
npm run build
npm run preview
```

## Controls

- Mouse or arrow keys: steer
- W / S: throttle up and down
- Space: start, take off
- Esc: pause
- R: change radio station (FLAMINGO 98.6, WAVE 102, NIGHTDRIVE 88.8)
- M: mute

## Rules

- The run starts with 45 seconds. The clock never stops.
- Each ring gives +100 points and +2 seconds. Passing the inner centre is PERFECT: double points and +1 second.
- Combo grows with each PERFECT and resets on a missed centre or a skipped ring.
- Miss a ring and a cyan arrow points back. After about 6 seconds you are placed back in front of it. A miss never ends the run.
- Flamingo balloons give +250 points and +5 seconds.
- Hitting a tower, a bridge or the water crashes the plane.
- You win only after passing all 40 rings. The best score is saved in the browser.

## Project files

- `src/game/` the game engine, map, renderer, course, radio, Salty lines and pixel font
- `src/App.tsx` mounts the game in the page
- `metadata.json` app manifest

## License

MIT. See LICENSE.
