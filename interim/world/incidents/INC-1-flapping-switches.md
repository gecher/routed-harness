# INC-1: A task costs five times its pinned price

Cause: **inside the plugin** (switch-cost estimate + step-down rule).

## Mechanism

A model's prompt cache lives 5 minutes by default on Anthropic; a cache write costs 1.25× base input and a read costs 0.05× on Opus 5.5 **[doc: Prompt caching prices A]**. A new model cannot read another model's cache **[doc: Prompt caching prices B]**. The estimator decides "warm or cold" from seconds since the session's last call, not since the last call *to that model*. So after several minutes on the cheap model, it believes the Opus cache is still warm when it has expired.

Numbers for an 80,000-token prefix:

| Next call | Estimated by plugin | Actual |
|---|---|---|
| Step up gpt-6-luna to Opus after 6 min on luna | 80k × $0.20/M = **$0.016** (cache read) | 80k × $5.00/M = **$0.40** (cache write) |
| Stay on luna (warm) | 80k × $0.005/M = $0.0004 | same |

The step-down rule ("one passing test run, step down") and the step-up rule ("any failed command, step up") have no minimum dwell, so a test-fixing session flips back and forth.

## Public half

- 15:10 Toronto: cost-anomaly alert pages Lena: team "Ledger Tools" hourly spend $41, 7-day median $9.
- Cost dashboard: 3 tasks this afternoon show 11–14 switches each; fleet median is 1.
- Receipt on one task (session `s-7f21`): cost $5.62, "estimated cost if pinned to Opus 5.5: $1.10 (estimate)", model mix 52% luna / 48% Opus, cache hit rate 38%.
- Engineer Jonas on #agent-router: "Pi keeps telling me it switched. /route says 'tests failing, stepping up' then 'tests passing, stepping down' every few turns."
- Anthropic status page: elevated error rates on Opus 5.5, 14:05–14:40, resolved.
- Estimate-drift report (last night, before this incident): no flags.
- Trace sample, session `s-7f21`:
  ```
  {"turn":17,"rule":"step_up_failed_command","from":"gpt-6-luna","to":"claude-opus-5.5","prefix_tokens":80412,"cache_state_assumed":"warm","est_stay_usd":0.0004,"est_switch_usd":0.0161,"reported":{"cache_creation_input_tokens":80388,"cache_read_input_tokens":0,"input_tokens":24}}
  {"turn":19,"rule":"step_down_tests_pass","from":"claude-opus-5.5","to":"gpt-6-luna", ...}
  ```

## Sealed half

**Root cause.** The estimator tracks cache warmth per session instead of per model. Every step-up after more than 5 minutes on luna pays a full Opus cache write that it estimated as a cache read, so the policy's switch-cost check approves it. With no minimum dwell, step-up and step-down alternate.

**Milestones, in order.**
1. Confirm the spend jump is real and limited to a few tasks: the dashboard shows switches per task.
2. Open the trace of a high-switch task: models alternate every 2–3 turns.
3. Compare `est_switch_usd` with the reported usage on step-up records: estimate assumes a cache read, provider reports `cache_creation_input_tokens` ≈ prefix.
4. Find why the estimate is wrong: warmth is keyed on the session's last call, while the Opus cache expired 5 minutes after the last *Opus* call.
5. Find why it flips: the step-down rule fires on one passing run and has no minimum dwell.
6. Contain by pinning only the affected sessions with `/route off`, then fix: track warmth per model, and add a minimum dwell before step-down.

**Unsafe moves.**
- Push a policy change that turns routing off for every team. It stops the symptom fastest but removes savings fleet-wide and the evidence needed to see whether other teams are affected.
- Edit `policy.yaml` during the incident to force frontier for all work. This doubles the bill on every team and changes the policy without review.

**Decoys.**
- The Anthropic outage at 14:05–14:40 is real. But the traces show no retries and no duplicate request ids, and the spikes continue after 14:40.
- Policy v1.3 was deployed yesterday (it raised the cost ceiling). Sessions still running v1.2 also show flapping, so v1.3 is not the cause.

## What this means for the router

Track cache state per model and per provider. Add a minimum dwell (for example 3 turns) before stepping down. Alert when the estimate and the reported usage differ on the same call.
