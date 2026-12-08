# World: Copperline agent platform

Status: draft for Sim Hours authoring. Every behaviour is tagged **[doc: alias]** (from documentation, see `interim/SOURCES.md`) or **[obs: run id]** (seen in our own runs). Lines tagged **[obs: TODO]** must be confirmed in a tuning run before Wednesday 20:00 UTC or downgraded to [doc].

## Company and people

Copperline is a payments company in Toronto with 220 engineers in 14 product teams. Most coding work is done through the Pi coding agent.

| Role | Person | Owns | Paged for |
|---|---|---|---|
| VP Engineering | Dana Okafor | Agent budget; the decision to keep or drop routing | Not paged; gets the weekly cost report |
| Tooling team lead | Samir Haddad | Pi fleet version, the routing plugin, its policy file | Plugin errors; policy changes |
| Tooling engineer, on-call this week | Lena Brandt | Plugin code, decision engines, traces pipeline | Cost-anomaly alert; trace-pipeline alert |
| FinOps analyst | Marco Ruiz | Cost dashboard, provider invoices | Invoice mismatch over 5% |
| Payments team engineer | Priya Nair | Code under `payments/` and `lib/money/` | CI failures on the payments repo |
| Platform/security | Tomás Silva | Gateway keys, provider accounts, Pi container image | Gateway errors; key misuse |

## Work engineers do with Pi

- Bug fixes and small features in Python and TypeScript services. A typical session is 20–60 LLM calls and 15–40 minutes.
- Test fixing after dependency upgrades: long loops of edit, run tests, read failure.
- Sensitive work under `payments/`, `auth/` and `lib/money/`. Reviewed by two humans before merge.
- Sessions often pause 5–20 minutes while the engineer is in a meeting or reviewing a diff.

## Pi

- Version pinned fleet-wide in the container image: `@earendil-works/pi-coding-agent` 1.8.0 **[doc: Pi changelog]**. Pi runs inside a container per engineer; no provider keys on laptops.
- Pi builds the system prompt, tool list and history. Extensions can hook `before_provider_request` (replace the payload), `model_select`, `thinking_level_select`, `session_before_compact`, `session_compact`, `message_end` **[doc: Pi extensions]**.
- `pi.setModel(model)` changes the session model and returns `false` if the provider has no auth configured **[doc: Pi extensions]**. A `pi.setModel()` made during a running agent loop applies at the very next LLM call: in our test the call after a tool result went to the new model (Pi 1.8.0, faux provider, `plugin/test/e2e/faux-run.ts`) **[obs: e2e faux-run, 2026-12-08]**. Pi 1.8.0 also offers virtual models whose `route()` runs before every request **[doc: Pi virtual models]**; the plugin uses that.
- `pi.setThinkingLevel(level)`: off, minimal, low, medium, high, xhigh, max; clamped to what the model supports **[doc: Pi extensions]**.
- After a model switch, Pi drops thinking blocks from earlier assistant messages made by a different model (since 1.3.0) **[doc: Pi changelog]**.
- Compaction triggers on `threshold`, `overflow` or `manual`. It replaces early history with a summary, so the next request no longer matches the cached prefix. Compaction requests themselves use a fresh routing session and do not write cache **[doc: Pi compaction; Pi changelog]**.
- Idle prompt cache warming (since 1.5.1, default `cacheWarming: "idle"`): Pi keeps eligible caches warm for up to 30 minutes between runs when it expects a refresh to pay for itself **[doc: Pi changelog]**.

## The routing plugin ("copperline-router")

- **Policy file** `policy.yaml`, version-numbered, owned by Samir. Readable by non-engineers. Holds: allowed models, cost ceiling per task (USD 1.50), latency target (p50 under 20 s per call), minimum tier for sensitive paths (policy v1.2 lists `payments/` and `auth/`; tier "frontier"), step-up rules, step-down rules, no-switch rules.
- **Decision engines** behind one interface `suggest(session_features) -> {model, effort, confidence}`:
  - `rules` engine: no LLM. Uses session features: failed commands in last 3 turns, failing test count, same file region edited 3+ times, turns without a passing test.
  - `jev` engine: hosted decision model; reads the task text and recent turns.
- **Policy step** applied *after* the engine: floors, ceiling, no-switch rules, and the switch-cost check.
- **Switch-cost estimator**: before any model change, estimates next-call cost if staying vs switching from prefix tokens, cache warm/cold (seconds since last call vs assumed lifetime), and prices including cache-write premium.
- **Two routing levels**: (1) between LLM calls in a session, (2) sub-tasks handed to a fresh Pi context with a written spec.
- **Decision records**: one JSONL line per decision in `traces/<session>.jsonl`: engine inputs and output, rule fired, stay/switch estimates, reported usage after the call, task outcome.
- **/route** command: explains the last 5 decisions in plain words. **/route off** pins the session to one model and stops routing.
- **Receipt** at task end: model mix, cost, cache hit rate, estimated cost had the task stayed on configuration A's model (labelled "estimate").

## Model providers (planned pool)

Prices per 1M tokens, as published **[doc: Anthropic pricing; OpenAI pricing]**.

| Tier | Model | Input | Cache write | Cache read | Output | Cache lifetime |
|---|---|---|---|---|---|---|
| frontier (config A) | Claude Opus 5.5 | $4.00 | $5.00 (5 min) / $8.00 (1 h) | $0.20 | $20.00 | 5 min default, 1 h option; each hit refreshes it **[doc: Prompt caching prices A]** |
| mid | Claude Sonnet 5.5 | $2.00 | $2.50 / $4.00 | $0.10 | $10.00 | same |
| cheap (config B) | gpt-6-luna | $0.05 | $0.0625 (30 min) / $0.125 (12 h) | $0.005 | $0.25 | 30 min minimum on GPT-5.6+ generation **[doc: Prompt caching prices B]** |

Cache behaviour that matters here:
- Anthropic usage fields: `cache_creation_input_tokens`, `cache_read_input_tokens`, `input_tokens` **[doc: Prompt caching prices A]**.
- Anthropic: changing effort or thinking parameters invalidates cached message blocks (setting effort to the model default does not) **[doc: Prompt caching prices A]**.
- OpenAI: changing `reasoning.effort` can break the cached prefix; usage field `usage.input_tokens_details.cached_tokens` **[doc: Prompt caching prices B]**.
- A new model cannot read another model's cache; OpenAI notes that changing models affects reuse **[doc: Prompt caching prices B]**.

## Gateway

All Pi containers call providers through Copperline's internal gateway (owned by Tomás). It holds the provider keys, adds a `x-cl-team` header, and forwards usage numbers unchanged to the cost pipeline. It does not route or cache.

## Observability

| Signal | Where | Read by |
|---|---|---|
| Cost dashboard: spend per team per day, per task, cache hit rate, switches per task | Grafana board "Agent spend" | Marco daily, Lena on alert |
| Cost-anomaly alert: a team's hourly spend above 3× its 7-day median | Pages tooling on-call | Lena |
| Estimate-drift report: nightly, compares each decision's estimated next-call cost with the provider-reported cost; flags ratio > 2 | Slack #agent-router | Lena, Samir |
| Decision traces `traces/*.jsonl` | Object storage, 30 days | Tooling team |
| CI on each repo | GitHub Actions | Owning team |
| Provider status pages | Anthropic, OpenAI | Anyone |
| Pi fleet version and policy version per session | First line of each trace | Tooling team |

## Where this world simplifies

- **Prices and lifetimes are fixed.** Real providers change prices and may evict caches early under load; the world uses the published figures from 7–8 December 2026.
- **One gateway that passes usage through unchanged.** Real gateways can add their own caching or retries, which would change reported tokens.
- **Cache warmth is a clean on/off.** Anthropic refreshes the 5-minute lifetime on each hit and OpenAI's 30 minutes is a minimum, so in reality "warm" near the edge is uncertain. Pi's idle cache warming blurs it further.
- **Effort changes rebuild the whole prefix.** On some Anthropic models the tool and system blocks survive an effort change; the world assumes the worst case.
- **Copperline's people, teams and dashboards are invented.** The Pi behaviour, provider cache rules and prices are real and cited in `interim/SOURCES.md`.

## What the incidents mean for the router built this week

| Incident | Change made in plugin 0.1.0 | Where |
|---|---|---|
| INC-1 | Cache warmth tracked per model; 3-turn minimum before a step down; estimate and reported usage logged on every decision | `plugin/src/cost.ts`, `policy.ts`, `trace.ts` |
| INC-2 | `session_compact` marks every cache cold and writes a compaction record | `plugin/src/index.ts` |
| INC-3 | Effort change priced as a cache rebuild; effort held while the cache is warm | `cost.ts`, `policy.ts` (`effort_held_cache_warm`) |
| INC-4 | Floor re-checked on every decision against paths named *and* edited; `lib/money/` on the list; engine output treated as advice only | `policy.ts` `isSensitive`, `policy.yaml` |
