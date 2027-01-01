# Dais

**T3-native governance layer for an agent-run company: authored state machines, explicit founder gates, a T3 Code MCP and webhook bridge, and a dual-theme 3D Headquarters.**

Dais separates durable company state and governance from agent execution:
- **T3 Code** runs the agents across whichever providers and models you have signed into (`claudeAgent`, `antigravity`, `codex`, `opencode`, `cursor`, `githubCopilot`, and others), handling worktrees, live steering, diffs, and previews.
- **Dais** holds the board underneath: a SQLite task DAG, authored per-department state machines, founder guards (`confirm`, `typed_confirm`, `attest:`, `verify:`, `note`), a zero-token Python scheduler, budgets, telemetry, and **Dais HQ** (a live 3D visual interface with switchable **Obsidian** and **Loft** themes).

---

## Architecture

```
  You (T3 Code chat or 3D Dais HQ)    /    External events (filed via CLI or MCP)
                                      │
                                      ▼
                    ┌───────────────────────────────────┐
                    │       DAIS CORE (Python/SQLite)    │
                    │  • Authored state machines         │
                    │  • Human guards & honest yolo      │
                    │  • 0-token Python scheduler        │
                    │  • MCP server (`dais mcp`, 18 tools)│
                    │  • 3D HQ server (`dais web`)       │
                    └──────────┬──────────────▲─────────┘
         Signed webhook push   │              │  MCP tools (dais_run_start,
         (only when work is    │              │  dais_activity, dais_fire,
          actually ready)      ▼              │  dais_run_end)
                    ┌───────────────────────────────────┐
                    │            T3 CODE                │
                    │  • Runs agents on ANY T3 provider │
                    │  • Manages auth, models, worktrees│
                    │  • Live steering & diffs          │
                    └───────────────────────────────────┘
```

---

## Quickstart

```sh
# 1. Install via Homebrew (or clone this repo and run ./dais directly)
brew install eigensoftware/dais/dais

# 2. Initialize a workspace
dais init ~/my-company
mkdir -p ~/.dais && echo "home=$HOME/my-company" > ~/.dais/config

# 3. Scaffold departments for your company
dais scaffold product --template coding
dais scaffold growth  --template marketing
dais scaffold desk    --template support
dais scaffold ops     --template ops
dais lint

# 4. Launch the 3D Dais HQ (with optional 0-token background dispatcher)
dais web --dispatch
```

### Connecting T3 Code

1. **MCP Bridge:** Dais is registered in T3 Code as an MCP server (`command: /path/to/dais`, `args: ["mcp"]`), giving every T3 thread live access to:
   - `dais_inbox` — everything in `NEEDS YOU`, escalations, over-budget holds, and running agents
   - `dais_brief` — full decision packet for any gate or release
   - `dais_fire` — guard-enforced state transitions
   - `dais_task_add` / `dais_task_set` / `dais_tasks` / `dais_task_show` / `dais_edges`
   - `dais_dispatch_plan` — ready work assignments with full T3 `modelSelection` + `workspaceStrategy` + prompt
   - `dais_run_start` / `dais_activity` / `dais_run_end` — live telemetry streamed to the 3D HQ
   - `dais_cost` / `dais_retro` / `dais_learn` / `dais_loop`
2. **Push Dispatch (0-token idle loop):** Create a webhook-triggered scheduled task in T3 Code and connect Dais to it:
   ```sh
   ./dais t3 connect "<t3-webhook-url>" --secret "<hmac-secret>"
   ./dais web --dispatch   # or: ./dais watch 30
   ```
   When idle, Dais spends zero LLM tokens. The instant a task becomes actionable (or you approve a gate in the 3D HQ or T3), Dais POSTs the signed dispatch payload to T3 to spawn the agent on its configured T3 provider & model.

---

## Configuring Roles Across T3 Providers

Every role lives in `projects/<name>/agents/<role>.md` with optional frontmatter targeting **any provider & model configured in T3**:

```markdown
---
provider: antigravity      # claudeAgent | antigravity | codex | opencode | ...
model: gemini-4-neon       # any model in that T3 provider's catalog
effort: high               # mapped to effort / thought_level in modelSelection.options
trigger: reactive          # reactive | every:24h | none
isolation: worktree        # worktree | root | scratch
---
# QA Engineer · product
...
```

### Provider failover

Give a role a fallback and it keeps working when its primary provider runs out of quota:

```markdown
---
provider: antigravity
model: gemini-4-neon
fallback_provider: claudeAgent
fallback_model: claude-opus-5-6
fallback_effort: high      # optional; defaults to the role's own effort
failover_at: near          # capped (default) | near
---
```

- The same four keys work in `project.yaml` and `dais.yaml` as defaults. The role's frontmatter wins, then the project, then the workspace. `fallback_provider: none` opts a role out.
- `capped` means the provider had a capped run in the last 90 minutes with no later success, is below `min_remaining_pct`, or is over a configured provider budget. `near` switches earlier, while a little quota remains.
- Dais checks this on every dispatch and never edits your config files. The role returns to its primary provider when that provider recovers. If both providers are capped, the role waits.
- An active failover shows in `dais plan`, `dais tick --dry-run`, the run log, the watch journal, and `/api/snapshot`.

Non-code departments (`marketing`, `support`, `ops`, `advisory`) require no `repo:` in `project.yaml` and run cleanly in T3 scratch workspaces.

---

## Department Templates

| Template | Cast | Lifecycle |
|---|---|---|
| **coding** | lead, engineer, designer, qa | propose → founder approve → build → CI-gated QA (with bounce limit) → batched founder-gated release |
| **lean** | engineer | lightweight build → PR → founder merge |
| **marketing** | strategist, writer, editor | brief → founder approve → draft → brand review → founder publish gate |
| **support** | support | incoming → triage → draft reply / escalate / waiting_fix → founder gate → send |
| **ops** | ops | alert → investigate → founder authorize (`typed_confirm`) → mitigate → postmortem |
| **advisory** | analyst | raised → analyze → recommend (zero outward edges) |

---

## 3D Dais HQ (`web/`)

Built with Three.js + TypeScript + Vite (`web/dist/` served directly by `dais web`):
- **Two live-switchable 3D themes:** **Obsidian** (dark architectural studio with bloom and glowing accents) and **Loft** (warm sunlit isometric studio).
- **Live character floor:** stylized 3D role characters at department workstations, live activity pills, animated task handoff packets, and glowing Founder's Dais gate beacons.
- **Glassmorphic HUD:** live stats & charts drawer, interactive state machine diagram, decision briefs, guarded gate approval modals, direct links to live T3 threads, and a built-in **Demo Mode** showcase.

```sh
cd web && npm install && npm run build
```

---

## Layout

```
dais                    CLI entrypoint
harness/
  machine.py            authored state machine engine (atomic fire, guards, effects, lint)
  board.py              read-only SQLite snapshot & config layer
  router.py             T3-native role resolution, scheduling decisions, budgets, linter
  scheduler.py          0-token Python scheduler + signed T3 webhook dispatcher
  mcp_server.py         pure-stdlib JSON-RPC 2.0 MCP server for T3 Code
  web.py                REST + SSE API + static server for the 3D Dais HQ
  dashboard.py          plain CLI renderers (`dais status`, `dais project`)
  brief.py cost.py retro.py notify.py doctor.py
  machines/             stock state machines (coding, lean, marketing, support, ops, advisory)
  templates/            scaffold templates
  playbooks/            craft conventions injected per role
  migrations/           ordered SQLite migrations (0001..0016)
  tests/                pytest suite (`python3 -m pytest harness/tests`)
web/                    Vite + TypeScript + Three.js dual-theme 3D Dais HQ
design/                 architecture docs (machine-model.md, yolo-mode.md)
```

## License

MIT © Eigen Software LLC
