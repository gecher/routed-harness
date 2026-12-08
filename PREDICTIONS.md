# Predictions

Probability that **our own plugin** causes each incident during this week's tuning and held-out runs. Committed at the interim deadline and not edited afterwards. Scored on Saturday against FAILURES.md with a Brier score.

State of the plugin when these were written: v0.1.0 (commit b452609), tested with unit tests and a scripted faux-provider run; no real-provider tuning runs yet. Update before Wednesday 20:00 UTC if tuning runs show otherwise.

| Incident | p | Reason, from our plugin and runs |
|---|---|---|
| INC-1 Task costs far more than pinned, from switches | **0.35** | The plugin tracks cache warmth per model and waits 3 turns before any step down, so the exact INC-1 bug is tested against (`router.test.ts`, INC-1 regression). But `step_up.ignore_switch_cost: true` lets a failure step-up pay a full cache write on a warm session, and SWE-rebench tasks are test-fixing loops where commands fail often. In the faux run one step-up already happened on call 3 of 4. A task where step-ups plus writes exceed config A's cost is likely on some held-out id. |
| INC-2 Compaction not treated as a cache reset | **0.10** | The plugin handles `session_compact` and marks every model's cache cold (`index.ts`, `cost.ts`; INC-2 regression test). Compaction itself is rare in our runs: SWE-rebench tasks take 10–30 min, and with Opus 5.5 / Sonnet 5.5 context windows few sessions reach the threshold. Most of the probability is the chance that our handler misses an `overflow`-triggered compaction. |
| INC-3 Effort change breaks the cache | **0.20** | Policy `effort_change_only_when_cold: true` holds effort while the cache is warm (seen in the faux run: decision 4, `effort_held_cache_warm`). The remaining risk: Pi's own cache warming keeps a cache alive past our assumed lifetime, so the plugin thinks it is cold and changes effort while the provider still had it warm; and a step-up to a new model applies the engine's effort, which is fine because that cache is cold anyway. |
| INC-4 Floor bypassed by task text | **0.05** | SWE-rebench tasks are public GitHub issues without `payments/` or `auth/` paths and without injected routing instructions. Our floor is applied after every engine answer. The incident needs both conditions, which our held-out runs do not contain. |

Plugin state: engines built = rules (no LLM) and llm (hosted small model, falls back to rules); step-up = 4 run signals, step-down = min 3 turns + 3 turns without failure + engine confidence ≥ 0.6; tuning runs so far = 0 on real providers, 1 scripted faux run; observations = a model change applies at the next call; the faux provider shares its simulated cache across models, which real providers do not.
