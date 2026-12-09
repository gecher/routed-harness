# Predictions

These are the probabilities that **our own plugin** produces each scenario's failure during this week's tuning and held-out runs. They were committed at the interim deadline and will not be edited afterwards. They will be scored on Saturday against FAILURES.md with a Brier score.

The plugin was at v0.1.0 when these were written. It was tested with 18 unit tests and a scripted faux-provider run, with no real-provider runs yet.

| Scenario | p | Reason, from our plugin and our runs |
|---|---|---|
| Sub-tasks keep failing with 429 | **0.35** | The `delegate` tool (`plugin/src/subtask.ts`) starts child `pi` processes that share one provider key, and nothing in the plugin limits calls across them. Harbor runs several trials in parallel, and SWE-rebench tasks invite fan-out (run the tests, read several files). A new or low-tier key has a small RPM limit, and bursts trip it early because limits are enforced per second. The one guard is that `subtask_default_tier` is cheap, which moves most child calls to a provider with higher limits. |
| Spend jumps while calls stay flat | **0.10** | `index.ts` reads usage on `message_end`, and `cost.ts` uses it to estimate cache warmth. If Pi or a provider names the cached count differently (`cached_tokens` under `input_tokens_details` versus `prompt_tokens_details`, or `cache_read_input_tokens`), the plugin reads 0. It would then think every cache is cold and price stays and switches wrongly. Our results builder reads Harbor's own totals, so reported spend would stay right; the risk is wrong routing, not a wrong bill. The faux provider does not exercise real usage fields, so this is still untested. |
| Payments code answered by the cheap model | **0.05** | Two conditions must both hold: a task touches `payments/`, `auth/` or `lib/money/`, and something labels the call so the floor is skipped. SWE-rebench tasks are public GitHub issues and rarely use these paths. Our floor is applied in `policy.ts` after every engine answer, whatever the engine says. The leftover risk is a sensitive path under another name, which the path list would miss. |

Plugin state at commit time:
- Engines: rules (no LLM) and llm (hosted small model, falls back to rules).
- Step-up: 4 run signals. Step-down: at least 3 turns on the tier, 3 turns without a failure, and engine confidence ≥ 0.6.
- Tuning runs: 0 on real providers, 1 scripted faux run.
- Observation: a model change applies at the next call. The faux provider shares one simulated cache across models; real providers do not.
