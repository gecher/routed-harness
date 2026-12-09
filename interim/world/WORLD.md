# World: Copperline agent platform

Sim Hours id: `software/getacherashebir-copperline-agent-platform` 1.0.0 (20 components). Source: [`world.yaml`](world.yaml).

Copperline is a payments company in Toronto with 220 engineers. Engineers run the Pi coding agent (1.8.0) on most of their work. A routing plugin, `copperline-router` (this repository's plugin), picks a model tier for each call and each sub-task: a cheap tier (OpenAI gpt-6-luna) or a frontier tier (Anthropic Claude Opus 5.5). Its rules live in one policy file, which the tooling team owns. The policy sets the allowed models, a cost ceiling per task, minimum tiers for sensitive paths (`payments/`, `auth/`, `lib/money/`), and when to step up, step down or not switch.

## How work flows

| Path | Components |
|---|---|
| Cheap calls | `pi-fleet` / `router-engine` → `cheap-calls` queue → `floor-gate` → `cheap-sender` → `luna-api` |
| Sub-tasks | `subtask-calls` queue → `subtask-workers` (several processes) → `opus-api` |
| Spend | `usage-relay` → `usage-events` → `usage-ingest` → `spend-rows` → `spend-board` |
| Composed (registry) | `router` (software/model-router), `runners` (software/task-runner), `meter` (software/usage-meter) |
| People and records | `runbooks` (KB), `team-chat`, `audit` |

The floor gate holds calls the router chose by itself (`source: automated`) during a payments freeze. Calls an engineer pinned on purpose (`source: manual`) still go through.

## Owners

- Tooling: Samir (lead) and Lena (router on-call). They own Pi, the router, the policy and the workers.
- FinOps: Marco. He owns the spend board and the provider invoices.
- Platform: Tomas. He owns the provider accounts, the keys and the usage relay.
- Payments: Priya. She owns `payments/` and `lib/money/`.

## Scenarios

| Scenario | Cause | Mechanism | Plugin part it tests |
|---|---|---|---|
| [Spend jumps while calls stay flat](scenarios/cached-tokens-zero/scenario.yaml) | Provider | The provider renames the cached-token usage field. The ingest worker still decodes schema v1, so the field reads as 0 and every row is priced at full input. | `message_end` usage reading in `index.ts`; cache-warmth estimate in `cost.ts` |
| [Payments code answered by the cheap model](scenarios/freeze-bypassed/scenario.yaml) | Plugin | A new decision-engine release labels payments calls as `manual`. The freeze gate only holds `automated` calls, so they reach the cheap tier. | Sensitive-path floor in `policy.ts`; engine output treated as untrusted |
| [Sub-tasks keep failing with 429](scenarios/subtasks-429/scenario.yaml) | Plugin | Since worker release 3.1, each sub-task process applies the key's rate limit on its own. Four processes send up to four times the limit. | `delegate` tool and `subtask.ts` (child `pi` processes) |

## Where the world simplifies

- One cheap and one frontier provider. The mid tier (Sonnet 5.5) in `policy.yaml` is not modelled.
- Prompt caching appears only through usage numbers and spend rows. Cache lifetimes and write costs are not simulated per call.
- A single `source` label stands in for the plugin's decision record (`trace.ts`).
- Rate limits are per minute only, with no token-per-minute limit.
