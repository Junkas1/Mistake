# Mistake

A browser-based typing arena. Words fall into the playfield; type their letters to clear them.

## Run locally

Because the app uses JavaScript modules, serve the repository through a local static server rather than opening `index.html` directly. For example:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`.

## Structure

- `index.html` — semantic application layout and screen containers.
- `css/style.css` — responsive visual system and Cyberpunk, Minimalist, Retro and Pixel Art themes.
- `js/app.js` — game loop, keyboard input, profile/statistics, local progression, cosmetics, themes and leaderboard integration.
- `deno-api/` — existing leaderboard backend; not changed by this redesign.

## Current scope

- The original falling-word typing loop and stage progression are retained in the redesigned play screen.
- Player name, statistics, progression, currencies, selected theme and effect are stored locally in the browser.
- Four word-clear effects and four visual themes are available without payment.
- The existing Deno leaderboard endpoints are still used. The interface shows an offline state if the service cannot be reached.
- Currency and shop foundations are local prototypes only. There is no real-money purchase or server-authoritative economy.
- Audio control is currently a UI placeholder; sound effects are not yet implemented.

## Notes

This is an initial redesign pass. Test in a browser at desktop and mobile sizes before deploying.