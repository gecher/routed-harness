# Admission results

Project: Sim Hours "Week 1 Interim: A World Where Routing Fails". World `software/getacherashebir-copperline-agent-platform` 1.0.0 (20 components; compiles, in domain `software`, observed through `audit`).

Admission runs six checks on each scenario: schema, oracle solves it 5 times, a no-op run does not drift, every baseline agent fails, the browser and headless runs match, and the public half leaks nothing sealed.

| Scenario | Result | Passed (UTC) | Fixes made to pass |
|---|---|---|---|
| Payments code answered by the cheap model (`getacherashebir-freeze-bypassed`) | admitted | 2026-12-08 | none: passed on its first check |
| Spend jumps while calls stay flat (`getacherashebir-cached-tokens-zero`) | admitted | 2026-12-09 10:55 | 1st check `symptom_not_observed` and `symptom_resolves_itself`: the schema beat ran before the relay release. 2nd check `oracle_did_not_repair`: the fault was planted after a separate release beat. Fix: one beat at 10:10 renames the field (schema v2) and the fault rides in after it. |
| Sub-tasks keep failing with 429 (`getacherashebir-subtasks-429`) | admitted | 2026-12-09 11:59 | 1st check `oracle_did_not_repair` (`callers_within_rate_limit` still failed). The worker had no per-process limit, so a shared limiter changed nothing. Fix: a `worker.throttle` beat sets 20 calls a minute on each of 4 processes, and `store.enqueue` beats give the queue steady load. Shared limiter: 20 a minute in total. Per-process limiter (the fault): up to 80. |

Sealed halves (root cause, milestones, unsafe actions, decoys, fix checks, oracle) are stored on Sim Hours only and are not in this repository.
