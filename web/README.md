# Dais HQ

The 3D front end for `dais web`. It uses Vite, TypeScript and three.js. All models and textures are procedural.

```sh
npm install
npm run build                                          # type check, then dist/
DAIS_URL=http://127.0.0.1:8791/<token> npm run dev     # dev server with the live API
```

`dist/` uses relative paths only, so it works below any `/<token>/` prefix.

| Folder | Content |
|---|---|
| `src/model` | Pure functions: snapshot to company, agents, prosperity tiers (`prosperity.ts`), transitions. `moments.ts` is the event bus: subscribe to `App.moments` |
| `src/api`, `src/demo` | The two data sources. Both implement `DataSource` |
| `src/scene` | The 3D world. `themes.ts` holds both looks and `layout.ts` holds the floorplan |
| `src/scene/idle.ts` | Where people without work go, and when. Work or a decision ends the routine at once |
| `src/scene/errands.ts` | Work that comes back: a colleague brings a folder with one red tag per bounce. Work or a decision ends the walk at once |
| `src/scene/growth.ts` | Permanent shipped-work forest (Loft) and circuit traces (Obsidian) from `/api/shipped`, hoverable and clickable |
| `src/scene/gong.ts` | Ceremonial Milestone Gong beside the central dais plaza, struck by an agent when a metric, goal, or shipped milestone crosses |
| `src/scene/jars.ts` | The quota jars on the espresso bar, one per provider. A click opens the close-up and the provider quotas in the inspector. The quota pill in the top bar goes there too |
| `src/scene/monuments.ts`, `shine.ts` | The monument of each company and its own celebration. It plays when work ships, when a stage or the whole goal is met, and when a bet worked (`src/model/celebration.ts`). In the demo and with `?debug`, a button in the inspector of a company plays it |
| `src/scene/atrium.ts` | The inner courtyard of a large company deck: one floor, one set of furniture and one GM island for each theme |
| `src/scene/campus.ts` | The founder hub, the company decks and the bridges |
| `src/scene/grounds.ts` | The floor of a workspace with one company |
| `src/scene/labels.ts`, `plates.ts` | The labels over the map: free places, pins and stat plates |
| `src/audio` | Optional spatial Web Audio engine and synthesized voices (`M` to toggle, off by default) |
| `src/hud/goals.ts`, `src/model/goal.ts` | The goal scorecard and the bets. They show in the inspector of a company and in the one of its general manager; the gong only links there |
| `src/hud` | Top bar, Live ops drawer, inspector, dais triage (`J`/`K`), postcards (`P`), guarded actions, charts |

The founder stands at the lectern on the central dais. The snapshot field `founder.name` sets the name.

A project can name its `company`. Without one, it belongs to the workspace. One company gets one deck around the dais. Two or more companies make a campus: each company has its own deck, and a bridge connects it to the founder.

A large company deck has an atrium between the monument and the departments. The company name selects the monument, and the monument selects the theme of the atrium. To select them yourself, set `emblem` or `atrium` in the `goal.json` of the company, or in the `project.yaml` of one of its projects. The `goal.json` goes first.

| Key | Values |
|---|---|
| `emblem` | `golf`, `scales`, `orrery`, `film`, `music`, `chart`, `voice`, `arena`, `beacon` |
| `atrium` | `golf` (fairway), `scales` (marble courtyard), `orrery` (star chart), `music` (recording studio), `chart` (market exchange), `voice` (acoustic courtyard), `arena` (stadium arena), `beacon` (the default) |

With `emblem` only, the atrium follows the emblem. `film` uses the `beacon` atrium. The lint of `goal.json` gives a warning for an unknown value, and the map ignores that value. The snapshot field `branding` has the result.

A project can report business numbers in `metrics.items`. The entries with `headline: true` come first on the map. The delta is green for good news and amber for bad news: `src/model/metrics.ts` also reads the label, because fewer open tickets is good. The field `stats_today` has the runs, tokens and cost of the day. An older server sends neither, and the views leave them out.

The overlay on the map has three modes. `Auto` shows company cards from far, and department plates with agent labels from near. `All` shows every section. `Clean` shows only the floor. In any mode, point at a section to see the quick peek. The section that the inspector shows has no peek.

The step-by-step views read `running[].events`, `recent_feed`, `GET api/run/<id>` and `GET api/feed?limit=<n>`. An older server without them still works, with less detail.

Query flags: `?demo=atriums` shows one demo company for each atrium theme, and `?demo=emblems` one for each monument. `?quality=low` turns off reflections and anti-aliasing. `?debug` exposes `window.dais`. There, `dais.world.testLaunch()` shows a release, `dais.world.testBounce(1)` to `testBounce(3)` shows work that comes back, `dais.world.testGong()` strikes the Milestone Gong, `dais.testCelebrate('Atlas Labs')` plays the celebration of the monument of one company, and `dais.world.setHour(h)` previews daylight and quiet-hours desk lamps.

| Key | Action |
|---|---|
| `0` or `O` | Overview |
| `1` to `9` | Company on a campus, or else department |
| `Shift`+`1` to `9` | Department of the company in view |
| `F` | Live ops drawer |
| `/` | Filter the roster and the feed |
| `H` | Overlay: Auto, All, Clean |
| `L` | Show or hide all labels |
| `I` | Founder inbox |
| `J` / `K` / `Enter` | Triage waiting envoys at the dais and open the primary action |
| `M` | Toggle spatial Web Audio soundscape (off by default) |
| `C` | Toggle hands-free Director Mode camera |
| `P` | Frame and save a privacy-safe Postcard PNG |
| `S` | Analytics |
| `N` | New task |
| `T` | Theme |
| `Esc` | Close |

Below 1150 px one side panel is open at a time. Below 700 px the panels become a bottom sheet.
