# Changelog

All notable changes to Dais are documented in this file.

## [2.2.0] - 2027-01-01

### Added
- **Goal Engine HUD & GM Command Island:**
  - Goal Scorecard and Bets sections in the Company and GM inspectors, surfacing per-stage progress, active bottleneck diagnosis, constraint status, and the bet lifecycle (#15).
  - Inner-courtyard GM command island with a scalable mid-ring atrium and clear walk corridors across 1–8 outer wings (#11).
- **3D HQ — Customizable Atriums, Monument Celebrations & Espresso Bar:**
  - Emblem-themed, configurable inner company atriums (golf court, legal courtyard, celestial orrery, and more) with an outer promenade and minimal path crossings (#14, #16).
  - Signature per-emblem celebration animations on company center monuments when work ships, bets win, or goal stages complete (#17).
  - Clickable espresso bar with close-up quota jar camera shot and live provider quota inspector (#13).
- **Automatic Provider Failover:**
  - Role-, project-, and workspace-level `fallback_provider`, `fallback_model`, `fallback_effort`, and `failover_at` (`capped` | `near`) config with automatic return to primary on recovery and cooldown when both providers are capped (#19).
  - Active failover surfaced in `dais plan`, `dais tick --dry-run`, dispatch payloads, run logs, watch journal, and `/api/snapshot` (#19).
  - `dais lint` warning when a non-Claude `fallback_provider` is configured without an explicit `fallback_model`.
- **GitHub Actions CI & Public Repo Hygiene Guard:**
  - GitHub Actions workflow (`.github/workflows/ci.yml`) running the full Python `pytest` suite (including `test_hygiene.py`) and the `web/` test, typecheck, and `web/dist/` cleanliness check on every push to `main` and pull request.
  - Public-repo hygiene test (`harness/tests/test_hygiene.py`) scanning tracked files for private names, personal paths, personal emails, and credentials (#18).

### Fixed & Hardened
- **Security & Concurrency Hardening (#20):**
  - Unified `require_project()` slug and path-containment gate across every MCP tool and HTTP route accepting a project name.
  - Loopback `Host` validation, same-origin `POST` enforcement, and `application/json` content-type validation on the HQ HTTP server.
  - Per-workspace dispatch lock with atomic `BEGIN IMMEDIATE` claim transactions, scoped stale-run reaping, workspace-hashed packet names, and strict targeted claim matching.
  - Commit-pinned verification check caching (failures are never cached) and fail-closed `ci_green`.
  - Up-front write lock in `fire()`, finite/non-negative telemetry validation in `dais_run_end`, and safe CLI argv handling with task ID validation.
- **Test Isolation & HUD Polish:**
  - Isolated `DISPATCH_DIR`, `~/.dais/`, and `~/.t3/` state across the entire pytest suite via `harness/tests/conftest.py` (#10).
  - Inset select caret and truncated long dropdown labels cleanly in both Obsidian and Loft themes (#12).

## [2.1.0] - 2026-12-31

- **Native Goal Engine (#9):** company `goal.json` definitions, append-only `metric_samples` time series (`0018_metric_samples.sql`), structured task `meta` (`0019_task_meta.sql`), `gm` bet-scoring state machine (`gm.machine.json`), and live goal diagnosis in `/api/snapshot`, `/api/goals`, and `/api/goal/<slug>`.
- **3D Dais HQ Roadmap (Phases 1–6):** idle agent office life, verb-specific founder gestures, run-end reactions, espresso bean quota jars, honest ops walls, Campus That Grows (`/api/shipped`), Company Prosperity Tiers, 3D Metric Milestone Gong (`0020_milestones.sql`, `/api/milestones`), keyboard triage (`J`/`K`/`Enter`), hold-to-stamp gates, optional spatial Web Audio (`M`), QA bounce walk-backs, overflow seats, blocked-task threads, local-clock daylight & quiet-hours desk lamps, Launch Day vessels, Director Mode (`C`), and privacy-safe Postcards (`P`).

## [2.0.0] - 2026-12-30

- T3-native autonomous company operating layer: SQLite task DAG, authored per-department state machines, founder guards, zero-dependency MCP server (`dais mcp`), signed zero-token T3 webhook dispatcher (`dais t3 connect`, `dais web --dispatch`), dual-theme Three.js 3D HQ (`Obsidian` and `Loft`), and six starter templates (`coding`, `lean`, `marketing`, `support`, `ops`, `advisory`).
- Legacy pre-T3 CLI preserved at tag `v1-cli`.
