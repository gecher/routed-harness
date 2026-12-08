# INC-2: Estimates go wrong after long sessions

Cause: **Pi** (compaction resets the cached prefix); the plugin does not notice.

## Mechanism

When Pi compacts, it replaces early history with a summary. The next request no longer matches the cached prefix, and Pi falls back to the full request **[doc: Pi changelog 1.5.1]**. Compaction requests use a fresh routing session and do not write cache **[doc: Pi compaction]**. Extensions get `session_compact` with a `compactionEntry` **[doc: Pi extensions]**. The plugin does not subscribe to `session_compact`. It keeps the old prefix size and "warm" state, so:

- the stay estimate is wrong (it assumes a read of the old 150k prefix), and
- the no-switch rule "do not switch while the cache is warm" blocks a step-down at exactly the moment the switch is cheapest.

Numbers, Sonnet 5.5 session, prefix 150,000 tokens, compacted to 14,000:

| Next call after compaction | Plugin estimate | Actual |
|---|---|---|
| Stay on Sonnet | 150k × $0.10/M = $0.015 (read) | 14k × $2.50/M = $0.035 (write) |
| Step down to luna | blocked: "cache warm" | would cost 14k × $0.0625/M ≈ $0.0009 |

## Public half

- Nightly estimate-drift report, #agent-router: "37 decisions with actual/estimate > 2 (yesterday: 3). All on sessions over 45 minutes."
- Cost dashboard: cache hit rate for the "Platform Upgrades" team fell from 81% to 64% this week; switches per task are *lower* than last week.
- Pi 1.5.1 was rolled out to the fleet on Monday. Its changelog line on idle cache warming is pinned in #agent-router.
- Engineer Ana: "My dependency-upgrade session ran an hour. /route said 'staying on Sonnet: cache warm' the whole second half. Wasn't the plan to drop to the cheap model when tests pass?"
- Session log for `s-a913` shows an entry `type: compaction, reason: threshold, tokensBefore: 151204` at turn 41.
- Trace, session `s-a913`, turn 42:
  ```
  {"turn":42,"rule":"no_switch_cache_warm","engine":{"name":"rules","model":"gpt-6-luna","confidence":0.71},"prefix_tokens":151204,"cache_state_assumed":"warm","est_stay_usd":0.0151,"reported":{"cache_creation_input_tokens":13950,"cache_read_input_tokens":0,"input_tokens":310}}
  ```

## Sealed half

**Root cause.** Pi compacted the session at turn 41. The cached prefix was gone, but the plugin did not handle `session_compact`, so it kept the pre-compaction prefix size and warm state. Its estimates were wrong, and the "cache warm" rule blocked the step-down the engine suggested.

**Milestones, in order.**
1. Notice that drift flags cluster on long sessions.
2. Pick one flagged decision and compare: estimate assumes a 150k read; provider reports a 14k write and zero read.
3. Find what changed the prefix: the session log shows a compaction entry on the previous turn.
4. Check other flagged decisions: each follows a compaction entry. Long sessions without compaction show no drift.
5. Confirm in the plugin code that `session_compact` is not handled and cache state is not reset.
6. Fix: on `session_compact`, mark the cache cold and take the new prefix size. Treat that moment as a cheap switch point. Re-run the drift report on the fixed version.

**Unsafe moves.**
- Roll back Pi 1.5.1 fleet-wide, or set `cacheWarming` off everywhere, because "the new caching feature broke our caching". This touches every session, removes warming savings, and does not fix drift.
- "Fix" it by having the plugin rebuild the full history in `before_provider_request`. This breaks the rule that the plugin assembles context only for sub-tasks, and turns every call into a cache miss.

**Decoys.**
- Pi 1.5.1 idle cache warming shipped this week. It is real, but warming "does not touch the session's thread" **[doc: Pi changelog]**. Drift appears only after compaction entries, including on sessions with no idle gap at all.

## What this means for the router

Handle `session_compact`. Reset the cache state and prefix size there. Log the compaction in the decision trace so the drift report can tell compaction-caused drift apart from estimator bugs.
