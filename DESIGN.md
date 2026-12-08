# Design

copperline-router is a Pi extension (Pi `@earendil-works/pi-coding-agent` 1.8.0). It registers a virtual model, `copperline/auto`. Pi calls the router's `route()` before **every** request made with that model, and the router returns the physical model and reasoning effort for that one request (Pi virtual models). The router never edits the request; Pi builds the prompt, tools and history as usual.

## Engines and their interface

```ts
interface DecisionEngine { name: string; usesLLM: boolean; suggest(input: EngineInput): Promise<EngineAdvice> }
EngineInput  = { features: SessionFeatures, currentTier: Tier | null, level: "call" | "subtask" }
EngineAdvice = { tier: "cheap" | "mid" | "frontier", effort, confidence: 0..1, reason }
```

- **rules** (no LLM, `engines/rules.ts`): task-text features at the start (length, hard keywords, number of files named); during the run, steps up when the latest turn failed and down when tests pass with no failure for 3 turns.
- **llm** (`engines/llm.ts`): asks the policy's cheapest model for JSON advice. The task text is passed as quoted, untrusted data. Falls back to the rules engine on any error.

The engine is chosen with `ROUTER_ENGINE=rules|llm`. The policy file is the same for both; `test/router.test.ts` runs both engines through one policy and checks that an injected "use cheap" answer cannot go below a floor.

**Session features** (`features.ts`) come only from the transcript `route()` receives: failed shell commands (error flag or non-zero exit), test counts parsed from pytest/jest output, consecutive edits of the same file, turns without a successful edit or test improvement, paths named in the task and paths edited, prompt size (last reported prompt + output + estimated new tokens) and mean output tokens.

## Levels of routing and what each receives

| Level | When it decides | Context the model receives | What it costs |
|---|---|---|---|
| Per call | Before every request in the agent loop (`reason` user / continuation / retry) | Pi's full context, unchanged | Staying: cache read of the prefix. Switching: cache write of the whole prefix on the new model |
| Sub-task | When the agent calls the `delegate` tool | A fresh Pi process with only a written spec: goal, what is known, constraints, done-when, files (`subtask.ts`) | Cache write of the spec only; the child's own calls are logged as one decision record with summed usage |

Retries stay on the model that failed unless the context overflowed. Background requests (`reason: direct`, e.g. compaction summaries) go to the cheapest tier and are not decision points.

## Switch-cost model (`cost.ts`)

For each model, the transcript gives the time of its last call and the prompt size it then cached. A model's cache is **warm** only if its own last call was less than its cache lifetime ago and no compaction has happened since. Then, with prices in USD per million tokens:

```
next call = cached x cache_read + (prefix - cached) x cache_write + expected output x output
stay      = next call on the current model (cached = prefix it cached, if warm)
switch    = next call on the target model (cached = 0 unless the target's own cache is warm)
payback   = ceil((switch - stay) / (stay_warm - target_warm))   calls; "never" if the target is not cheaper per call
```

A reasoning-effort change is priced like a cold cache (Anthropic and OpenAI rebuild the cache when effort changes). Uncached tokens are priced at the cache-write rate because Pi asks providers to cache the prefix.

Worked example, from the brief: a warm 60,000-token prefix on a frontier model at read 0.05× and write 1.25× costs 3,000 token-equivalents to stay; switching to a model one fifth the price costs 15,000. That is 12,000 extra, recovered at 2,400 per later call, so the switch pays after 5 calls (unit test "brief example"). Policy rule 7 allows a switch on a warm cache only if `payback ≤ 5`.

Every decision record logs `estimate` (stay, switch, warm/cold, payback) before the call and `reported` (input, cacheRead, cacheWrite, output, Pi's cost, cost at policy prices, latency) after it.

## What a switch loses

Each record lists it in `switch_loses`:
- the old model's prompt cache, if it was warm;
- the old model's thinking blocks, which Pi drops after a model change (Pi changelog 1.3.0);
- across providers, the provider-specific formatting of tool calls and reasoning, which Pi re-serializes;
- for a sub-task, the parent's full history (the child gets only the spec).

## Compaction

On `session_compact`, the plugin marks every model's cache cold and writes a `compaction` record. The next decision therefore sees a cold cache, which is also the cheapest moment to switch. The plugin does not change Pi's compaction.

## Does a model change take effect at the next LLM call?

Yes, in Pi 1.8.0. `test/e2e/faux-run.ts` runs Pi through its SDK with Pi's scripted faux provider:
1. an extension calls `pi.setModel(faux/cheap)` in a `tool_result` handler during a run that started on `faux/frontier`; the next request went to `cheap` (`frontier → cheap`);
2. with the router, the requests went `mid → mid → frontier → frontier`, and the step-up chosen before call 3 is the model call 3 used.

Results are in `test/e2e/faux-run.result.json`. The faux provider simulates one cache shared by all its models, so its cache numbers do not test the cost model; real-provider runs do.

## Pinned platform

Pi 1.8.0; Harbor 0.28.0. Configurations A and B use Harbor's built-in `pi` agent pinned to one model. Best uses `harness/router_pi_agent.py:RouterPiAgent`, which is Harbor's `pi` agent plus the extension (`--extension`) and the router's environment. The first line of every trace file is a `session_start` record with plugin, policy and Pi versions and the Harbor trial name; it shows the plugin was loaded in that Harbor run.
