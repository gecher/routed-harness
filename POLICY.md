# Routing policy (version 0.1.0)

This page explains `policy.yaml` in plain words. The file is the only place the rules live; the router's code reads it and applies each rule below. Change the file through a reviewed pull request, bump `version`, and keep a change only if tuning runs show the new version does better.

## Models the router may use

| Tier | Model | Price per million tokens (input / cache write / cache read / output) | Cache lasts |
|---|---|---|---|
| cheap | openai/gpt-6-luna | $0.05 / $0.0625 / $0.005 / $0.25 | 30 min |
| mid | anthropic/claude-sonnet-5.5 | $2.00 / $2.50 / $0.10 / $10.00 | 5 min |
| frontier | anthropic/claude-opus-5.5 | $4.00 / $5.00 / $0.20 / $20.00 | 5 min |

When routing is switched off, every call goes to **anthropic/claude-opus-5.5** (the "pinned" model, configuration A).

## The rules, in the order they are applied

1. **Start.** At the start of a task the engine suggests a tier from the task text. If it is less than 60% sure, the task starts at **mid**.
2. **Step up** one tier when any of these happen:
   - 2 failed shell commands within the last 3 turns;
   - tests still failing and not improving for 3 turns;
   - the same file edited 4 times in a row;
   - 6 turns without a successful edit or any test improvement.
   A step up for these reasons happens even if it makes the next call more expensive.
3. **Step down** one tier only when all of these hold:
   - at least 3 turns on the current tier;
   - no failed command or failing test in the last 3 turns;
   - the decision engine is at least 60% sure (or calls are slower than the latency goal and nothing is failing).
4. **One tier at a time.** The router never jumps from cheap to frontier or back in one decision.
5. **Cost ceiling.** A task should cost at most **$1.50**. Once it has spent 80% of that, the router stops stepping up (except for rule 6).
6. **Sensitive code.** If the task names, or the agent edits, a file under `payments/`, `auth/` or `lib/money/`, the router uses **frontier** for the rest of the task. No other rule and nothing in the task text can lower this.
7. **Do not switch while the cache is warm** unless the switch pays for itself within **5 calls**, counting the cost of writing a new cache. (Rule 2 and rule 6 are exempt.)
8. **Reasoning effort changes only when the cache is already cold**: at the start of a task, after Pi compacts the conversation, after the cache has expired, or at a sub-task start. Providers rebuild the cache when effort changes.
9. **Latency goal:** a model call should take at most **20 seconds** (median of the last 5). Being slower than this counts as a reason to step down when nothing is failing (rule 3).
10. **Sub-tasks** start in a fresh context, so their cache is cold anyway. The engine picks their tier; if it is less than 60% sure, they use **cheap**. Rule 6 still applies.

## What the decision engine can and cannot do

The engine only **suggests** a tier, an effort and how sure it is. The rules above decide. An engine's suggestion can raise the tier, but it can never take a task below the sensitive-code minimum (rule 6), and rules 3, 5 and 7 can refuse its suggestion.

## How to see and stop the router

- `/route` lists the last five decisions in plain words: what ran, why, and what the switch was estimated to cost.
- At the end of each task Pi shows a receipt: model mix, cost, cache hit rate, and an **estimate** of what the task would have cost on the pinned model.
- `/route off` switches routing off and pins the session to anthropic/claude-opus-5.5. `/route on` turns it back on.

## Where each rule is in the code

| Rule | Code |
|---|---|
| 1 | `plugin/src/engines/rules.ts` `startTier`, `plugin/src/policy.ts` (`task_start`, `task_start_default_tier`) |
| 2 | `policy.ts` `stepUpSignal`, rule names `step_up_*` |
| 3, 9 | `policy.ts` step-down guard: `hold_min_turns`, `hold_recent_failure`, `hold_low_confidence`, `step_down`, `step_down_latency` |
| 4 | `policy.ts` "Move at most one tier per decision" |
| 5 | `policy.ts` `cost_ceiling_hold` |
| 6 | `policy.ts` `isSensitive`, `applyFloor`, `floor_sensitive_path` |
| 7 | `policy.ts` `no_switch_cache_warm`, using `plugin/src/cost.ts` `estimate` |
| 8 | `policy.ts` note `effort_held_cache_warm` |
| 10 | `policy.ts` `subtask_start`, `subtask_default_tier`; `plugin/src/subtask.ts` |
