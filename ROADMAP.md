# Dais Roadmap

Public engineering roadmap for Dais v2 and the 3D Dais HQ (`web/`). Historical pre-v2 planning lives in `design/dev-plan-2026-09.md`.

---

## Shipped — Phase 1: Live Feed & Shared Moments Foundation
- [x] Fix `task_events` SQL column (`at AS ts`) in `harness/board.py` and `harness/web.py` so live transitions appear in `/api/feed` and `/api/run/<id>`.
- [x] Add shared `web/src/model/moments.ts` event bus (`MomentTracker` + `MomentBus`) for scene, camera, and audio reactions without replaying history on page load.
- [x] Enrich Demo Mode with `links`, live `last_tick`, and fictional `t3_usage` provider quotas.

## Shipped — Phase 2: Alive Floor & Honest Props
- [x] **Founder decision gestures:** distinct gestures per decision verb (`approved`, `returned`, `rejected`, `greenlit`), silent on yolo `auto-approved`.
- [x] **Run-end reactions:** stretch on success, head-in-hands on failure, yawn and walk to lounge on provider cap.
- [x] **Live step pulse & stuck-run cue:** desk ring/screen pulse per reported step; calm pondering pose after extended heartbeat silence.
- [x] **Hover glances:** agents briefly glance up or raise a folder/mug when hovered.
- [x] **Idle agent office life:** ambient routines (espresso bar, whiteboard, bookcase, company monument, lounge sofa, plants) that interrupt immediately when real work or a gate arrives.
- [x] **Espresso bean jars as live provider quotas:** per-provider fill levels and bean-pour animation on window reset.
- [x] **Desk in-trays:** instanced priority-colored slates/folders showing queued work per role.
- [x] **Honest walls:** replace synthetic ops charts, rack lights, and fixed whiteboard notes with real `recent_runs` and `tasks_by_status`.
- [x] **Pending learnings book stack:** instanced books/slates beside the department bookcase tracking `pending_learnings`.

## Next — Phase 3: Growth, Prosperity & Milestone Gong
- [ ] **The campus that grows:** replace random trees (Loft) and circuit traces (Obsidian) with permanent shipped history from `/api/shipped`, hoverable for task ID and ship date.
- [ ] **Company prosperity tiers:** four visual tiers (seed → growing → thriving → flagship) reflecting shipped count and headline KPI trends.
- [ ] **3D Metric Milestone Gong:** ceremonial gong beside the plaza (brass on walnut in Loft; resonant disc in Obsidian) struck by an agent when a metric or shipped count crosses a threshold, sending a campus shockwave and monument flare. Configurable via:
  - clicking the gong / company inspector in 3D HQ (`POST /api/milestones`),
  - MCP (`dais_metrics_set` thresholds) or CLI (`dais milestone add`),
  - optional automatic defaults on shipped-task milestones (`10`, `25`, `50`, `100`).

## Planned — Phase 4: Tactile Dais Flow & Spatial Audio
- [ ] **Keyboard triage at the dais (`J`/`K`/`Enter`):** cycle waiting envoys with spotlight and camera focus without blocking fast input.
- [ ] **Hold-to-stamp (`confirm` gates):** 600ms press-and-hold seal/ink stamp (keeping `typed_confirm` and `attest:` strict).
- [ ] **Yolo veto timer:** draining ring (Obsidian) or sand timer (Loft) beside auto-approving gates.
- [ ] **Optional spatial Web Audio soundscape (`M`):** off by default; zero audio files; glass/sine tones (Obsidian) or marimba/wood/brass bell (Loft) panned to each deck, including synthesized gong resonance for milestones.

## Planned — Phase 5: Workflow Storytelling & Atmosphere
- [ ] **QA walks failed work back:** carries a red-tagged folder (one tag per bounce) to the engineer's desk, or walks to the dais on the bounce limit.
- [ ] **Overflow seats for parallel runs:** fold-out desk when one role runs multiple concurrent tasks.
- [ ] **Blocked-task threads:** glowing filaments (Obsidian) or red yarn (Loft) linking blocked work to blockers.
- [ ] **Real daylight & quiet hours:** time-of-day sun/skylight angle and dimmed desk-lamp mode for scheduled roles during `quiet_hours`.
- [ ] **Loop heartbeat ring & pause/wake wave:** subtle campus pulse per scheduler tick and sequential dim/wake on pause/resume.

## Planned — Phase 6: Showstoppers & Sharing
- [ ] **Launch Day:** greenlight loads encompassed crates onto a deck launch pad, agents gather at the rail, and shipping lifts an illuminated barge (Obsidian) or paper-and-brass balloon (Loft) skyward (settling back on failure).
- [ ] **Director Mode (`C`) & catch-up tour:** hands-free second-monitor camera plus a 5-stop summary tour after returning from hours away.
- [ ] **Postcards from the office (`P`):** privacy-safe framed snapshot with daily stats (neutral text mode by default).
- [ ] **The Day Reel:** timeline scrubber (`ReplaySource`) replaying a workday in 30 seconds with optional privacy-safe clip export.
