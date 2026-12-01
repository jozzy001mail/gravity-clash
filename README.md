# Gravity Clash

A 2D arena fighter where gravity flips mid-fight. First to 3 rounds wins,
against the CPU or a friend on the same keyboard.

Built fresh for **OpenGame Game Jam #1** (December 2026) — vanilla JS +
Canvas 2D, no libraries, no build step, no network, no assets. Everything
you see and hear is drawn or synthesized in code.

## Play it

Open `index.html` in a desktop browser, or serve the folder:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

## How to play

Gravity flips on its own every 8 seconds — the floor becomes the ceiling.
Spikes on the edges hurt whoever touches them. Your meter fills when you
hit, get hit, or block; spend a full meter to flip gravity yourself. Win a
round by emptying the other fighter's health, or by having more health when
the 60-second clock runs out.

| Action | Player 1 — NOVA | Player 2 — VOLT |
| --- | --- | --- |
| Move | A / D | Left / Right arrows |
| Jump | W | Up arrow |
| Block | S (hold) | Down arrow (hold) |
| Light attack | F | K |
| Heavy attack | G | L |
| Dash | Space | Right Shift |
| Gravity flip (full meter) | E | Period (.) |

Esc or P pauses. M mutes. Menus work with mouse or keyboard.

## Modes

- **Vs CPU** — Easy, Normal, or Hard AI.
- **2 Players** — both fighters on one keyboard.

## Tech

- `index.html` — page and menus
- `style.css` — menu and overlay styling
- `game.js` — the whole game: physics, combat, AI, particles, synthesized audio

## Licence

MIT — see `LICENSE`.
