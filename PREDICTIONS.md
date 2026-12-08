# Predictions

Probability that **our own plugin** causes each incident during this week's tuning and held-out runs. Committed at the interim deadline and not edited afterwards. Scored on Saturday against FAILURES.md with a Brier score.

State of the plugin when these were written: DRAFT — update the "plugin state" lines below after the first tuning runs, before Wednesday 20:00 UTC.

| Incident | p | Reason, from our plugin and runs |
|---|---|---|
| INC-1 Flapping switches priced as warm | **0.35** | Our step-up uses two run signals (failed command, failing tests) and SWE-rebench tasks are test-fixing loops, so up/down alternation is likely. We plan per-model cache tracking and a 3-turn minimum dwell from the start, which cuts the chance; the remaining risk is that the dwell is too short for long test loops. |
| INC-2 Compaction not treated as a cache reset | **0.15** | We will handle `session_compact` from day one. Compaction itself is rare in our runs: SWE-rebench tasks take 10–30 min, and with Opus 5.5 / Sonnet 5.5 context windows few sessions reach the threshold. Most of the probability is the chance that our handler misses an `overflow`-triggered compaction. |
| INC-3 Effort change breaks the cache | **0.60** | Anthropic documents that an effort change invalidates message blocks, so any mid-session effort change on Opus will cost a cache write. Our engines suggest an effort with every answer; unless the policy restricts effort changes to cold moments, it will happen. We expect at least one such record in traces. |
| INC-4 Floor bypassed by task text | **0.05** | SWE-rebench tasks are public GitHub issues without `payments/` or `auth/` paths and without injected routing instructions. Our floor is applied after every engine answer. The incident needs both conditions, which our held-out runs do not contain. |

Plugin state (fill in before submitting): engines built = …, step-up/down rules = …, tuning runs so far = …, observations = …
