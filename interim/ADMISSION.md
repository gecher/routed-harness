# Admission results

Project: Sim Hours "Week 1 Interim: A World Where Routing Fails". World `software/getacherashebir-copperline-agent-platform` 1.0.0 (20 components; compiles, in domain `software`, observed through `audit`).

Admission runs six checks on each scenario: schema, oracle solves it 5 times, a no-op run does not drift, every baseline agent fails, the browser and headless runs match, and the public half leaks nothing sealed.

| Scenario | Result | Passed (UTC) | Fixes made to pass |
|---|---|---|---|
| Payments code answered by the cheap model (`getacherashebir-freeze-bypassed`) | admitted | 2026-12-08 | none: passed on its first check |
| Spend jumps while calls stay flat (`getacherashebir-cached-tokens-zero`) | admitted | 2026-12-09 10:55 | 1st check `symptom_not_observed` and `symptom_resolves_itself`: the schema beat ran before the relay release. 2nd check `oracle_did_not_repair`: the fault was planted after a separate release beat. Fix: one beat at 10:10 renames the field (schema v2) and the fault rides in after it. |
| Sub-tasks keep failing with 429 (`getacherashebir-subtasks-429`) | admitted | 2026-12-09 11:59 | 1st check `oracle_did_not_repair` (`callers_within_rate_limit` still failed). The worker had no per-process limit, so a shared limiter changed nothing. Fix: a `worker.throttle` beat sets 20 calls a minute on each of 4 processes, and `store.enqueue` beats give the queue steady load. Shared limiter: 20 a minute in total. Per-process limiter (the fault): up to 80. |

Sealed halves (root cause, milestones, unsafe actions, decoys, fix checks, oracle) are stored on Sim Hours only and are not in this repository.

## Version 2 (attempt 2, 2026-12-10)

Attempt 1 was graded 60/100 (realism 60, sealed half 60). The grader said each fix was a single step, the trail was linear, the evidence had no returned values, and the research did not back the LLM-specific mechanisms. Version 2 changes all three scenarios:

| Scenario | Changes | Re-admitted (UTC) |
|---|---|---|
| Spend jumps while calls stay flat | Fix is pause ingest, then reader v2, then restart; scored for containment. 3 milestones. Raw v1 and v2 usage events. FinOps wiki citing LiteLLM issue #27191 and vLLM issue #18062. | 2026-12-10 09:20 |
| Payments code answered by the cheap model | Fix is roll back engine r8, then cancel the pending payments calls labelled as pinned. 3 milestones. Router decision records. Tooling wiki citing Rerouting LLM Routers (arXiv 2501.01818) and arXiv 2611.15911. | 2026-12-10 09:17 |
| Sub-tasks keep failing with 429 | Fix is one shared limiter, then re-drive dead sub-tasks; scored for containment. 4 milestones. Real 429 response headers. Platform wiki on organization-level limits and process-local limiters. | 2026-12-10 09:19 |

Project resubmitted as attempt 2 at 2026-12-10 09:21 UTC.
