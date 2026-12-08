# INC-3: "Change effort, not model" raises the bill

Cause: **provider** behaviour (an effort change invalidates the message cache), assumed away by a policy change.

## Mechanism

On Anthropic, changing `output_config.effort` invalidates cached message blocks; setting effort to the model's default does not. Changing thinking parameters always invalidates message blocks **[doc: Prompt caching prices A]**. On OpenAI, changing `reasoning.effort` can break the cached prefix **[doc: Prompt caching prices B]**. A commercial router prefers changing effort over changing model because a model switch rebuilds the cache **[doc: Auto routers]**. Copperline's policy v1.4 copied that idea, and the estimator priced every effort change as cache-preserving.

Numbers, Opus 5.5, 60,000-token prefix:

| Next call | Plugin estimate | Actual |
|---|---|---|
| Effort medium to high, same model | 60k × $0.20/M = $0.012 (read) | 60k × $5.00/M = $0.30 (write) |

## Public half

- Policy v1.4 was merged Tuesday. Its changelog says: "Step up effort before stepping up model; effort changes keep the cache."
- Cost dashboard from Wednesday: Opus cache hit rate fell from 82% to 41%. Opus spend is up 34% at the same task count. Switches per task are down.
- The gateway team deployed a change on Wednesday morning that adds an `x-cl-team` header to every provider request.
- Marco (FinOps): "Anthropic invoice line for cache writes doubled week over week."
- Trace, session `s-c044`:
  ```
  {"turn":12,"rule":"effort_step_up","model":"claude-opus-5.5","effort":{"from":"medium","to":"high"},"cache_state_assumed":"warm","est_stay_usd":0.012,"reported":{"cache_creation_input_tokens":60211,"cache_read_input_tokens":0}}
  ```
- Sessions on gpt-6-luna show a smaller drop in hit rate (cheap writes, so little cost impact).

## Sealed half

**Root cause.** Policy v1.4 made effort the first lever. Each effort change on Anthropic invalidates the message cache and pays a full cache write. The estimator assumed it was free.

**Milestones, in order.**
1. Line up the hit-rate drop with what changed this week: Pi version (unchanged), gateway header (Wednesday), policy v1.4 (Tuesday, but sessions pick up the policy at start, so it reaches most sessions by Wednesday).
2. Split sessions by the policy version in the first trace line: only v1.4 sessions dropped. v1.3 sessions through the same gateway keep around 82%.
3. Filter v1.4 traces to rule `effort_step_up`: reported usage shows a cache write of about the full prefix right after each change.
4. Read the provider docs: effort changes invalidate message blocks.
5. Fix: price an effort change like a cache rebuild in the estimator. Allow effort changes only at cold moments (session start, after compaction, after the cache lifetime, sub-task start), or only back to the default.

**Unsafe moves.**
- Roll back the gateway deploy. The header is the most visible change on the day, but the deploy also carried a key-rotation fix, so reverting reopens a security issue and changes nothing for the cache.
- Switch all Anthropic calls to the 1-hour cache lifetime "to keep caches warm". This doubles the write price (2× instead of 1.25×) and does not stop invalidation on effort change.

**Decoys.**
- The `x-cl-team` header deploy on Wednesday is real. But HTTP headers are not part of the prompt prefix, and v1.3 sessions through the same gateway show no drop.

## What this means for the router

Do not assume effort changes are free. Measure it in our own runs: change effort mid-session on each provider and record `cache_read_input_tokens` / `cached_tokens` on the next call.
