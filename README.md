# Hunter-Gatherer AI

A browser game where you oversee, rather than control, an AI hunter-gatherer. It starts with instincts only and learns everything else about its world through experience.

Play: https://g-snail05.github.io/hunter-game/

## How it plays
- Before birth, pick a climate (temperate or cold) and spend a 25-point gene budget on strength, stamina, intelligence, speed and size.
- Watch the human drink, forage, hunt, and experiment. It learns beliefs such as "spear vs boar: works (seen 3 times)", whose confidence grows with repetition and fades when unused.
- It discovers the spear, stone knife, fire, cooking and hide clothing by experimenting. Cold pushes fire and clothing earlier.
- Nudge the weather or the animals, and answer multiple-choice events.
- When it dies, the summary lists days survived, the cause, and what it learned and when.
- Speed controls: pause, 1x, 4x, 16x. HC toggles the high-contrast art.

## Tech
Plain JavaScript ES modules, no build step. The world is drawn on Canvas; panels are DOM. All tuning numbers live in `data/tuning.json`. Art is Ælfstan's Style A pixel pack in `assets/pack`.

## Local development
```bash
python3 -m http.server 8920
node tests/run.mjs          # headless seeded tests and balance report
node tools/balance.mjs '{}' # survival report up to 30 days
```
