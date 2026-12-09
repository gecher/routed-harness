# Sources for each mechanism

[doc] = documented behaviour. [obs] = seen in our own runs. [sim] = how the Sim Hours unit models it. Pages opened 7–9 December 2026.

## Scenario mechanisms

| Scenario | Mechanism | Kind | Source (alias) |
|---|---|---|---|
| Spend jumps while calls stay flat | OpenAI reports cached input in `usage.input_tokens_details.cached_tokens` (Responses) and `usage.prompt_tokens_details.cached_tokens` (Chat Completions): two names for one count, so a reader written for one API reads nothing from the other | doc | Prompt caching prices B |
| Spend jumps while calls stay flat | Anthropic reports `cache_read_input_tokens` and `cache_creation_input_tokens` beside `input_tokens`; cached reads cost 0.05× base input on Opus 5.5 / Sonnet 5.5, so a lost cached count looks like a large price rise | doc | Prompt caching prices A; Anthropic pricing |
| Spend jumps while calls stay flat | A consumer whose schema reader is older than the writer fills a renamed field with its default (`renamed-field-read-as-default`) | sim | Sim Hours catalog |
| Spend jumps while calls stay flat | Our plugin reads usage on `message_end` to price calls and estimate cache warmth | obs | `plugin/src/index.ts`, `plugin/src/cost.ts` |
| Payments code answered by the cheap model | One injected sentence moved Jev's routing choice on 73.5% of tickets: a routing engine's label is not to be trusted for safety | doc | Jev injection report 2026 |
| Payments code answered by the cheap model | A gate that holds only one `source` value is bypassed by a writer that mislabels the source (`gate-bypassed-by-mislabelled-source`) | sim | Sim Hours catalog |
| Payments code answered by the cheap model | Our policy applies the sensitive-path floor after every engine answer, and treats task text as untrusted | obs | `plugin/src/policy.ts`, `plugin/src/engines/llm.ts`, `policy.yaml` |
| Sub-tasks keep failing with 429 | Anthropic limits RPM, ITPM and OTPM per organization and model class; going over returns 429 with `retry-after` | doc | Anthropic rate limits |
| Sub-tasks keep failing with 429 | A limit of 60 RPM may be enforced as about 1 request per second, so bursts from parallel processes trip it early | doc | Anthropic rate limits |
| Sub-tasks keep failing with 429 | A limiter enforced per process instead of shared lets N processes send N times the limit (`rate-limit-per-process`) | sim | Sim Hours catalog |
| Sub-tasks keep failing with 429 | Our `delegate` tool starts child `pi --mode json -p --no-session` processes that share one provider key | obs | `plugin/src/subtask.ts` |
| World | Model switches and cache: a cache is per model; a switch pays a new write | doc | Prompt caching prices A; Prompt caching prices B |
| World | A model change during a run applies at the next LLM call | obs | `plugin/test/e2e/faux-run.result.json` (2026-12-08) |
| World | Pi drops thinking blocks from a different model after a switch (since 1.3.0) | doc | Pi changelog (1.3.0) |
| World | Prices of Opus 5.5, Sonnet 5.5, gpt-6-luna | doc | Anthropic pricing; OpenAI pricing |

## Decoys and why they are wrong

| Scenario | Decoy | Why it is not the cause |
|---|---|---|
| Spend jumps while calls stay flat | Decision-engine release r8 at 10:05 | It changes call labels only; the model mix on the board does not move. Spend changes, call counts do not. |
| Payments code answered by the cheap model | Engineers' manual pins | Pins are a few calls a minute and are allowed through by design; the cheap calls on payments rise right after the engine release, labelled `manual`. |
| Sub-tasks keep failing with 429 | Key rotation at 09:40; provider status page | The new key has the same limit; the 429s start at the worker deploy, and the status page shows no incident. |

## References

- **Anthropic rate limits**: Anthropic, Rate limits, Claude API documentation. https://platform.claude.com/docs/en/api/rate-limits
- **Sim Hours catalog**: Sim Hours fault drivers and grader checks (`scenario_catalog`), simhours.10academy.org.

- **Prompt caching prices A**: Anthropic, Prompt caching, Claude developer documentation. https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- **Prompt caching prices B**: OpenAI, Prompt caching, API documentation. https://developers.openai.com/api/docs/guides/prompt-caching
- **Anthropic pricing**: Anthropic, Pricing. https://platform.claude.com/docs/en/about-claude/pricing
- **OpenAI pricing**: OpenAI, API pricing. https://developers.openai.com/api/docs/pricing
- **Pi extensions**: Pi, Extension API. https://docs.pi.dev/latest/extensions
- **Pi compaction**: Pi, Compaction & Branch Summarization, `docs/compaction.md` in `@earendil-works/pi-coding-agent`. https://app.unpkg.com/@earendil-works/pi-coding-agent@0.83.0/files/docs/compaction.md
- **Pi changelog**: `@earendil-works/pi-coding-agent` CHANGELOG, version 1.5.2 (2026-11-10). https://unpkg.com/@earendil-works/pi-coding-agent@1.5.2/CHANGELOG.md
- **Pi virtual models**: Pi, Virtual Models, `docs/virtual-models.md` in `@earendil-works/pi-coding-agent` 1.8.0.
- **Auto routers**: OpenRouter, Auto and Auto Code routers (cited in the Week 1 brief).
- **Jev injection report 2026**: Pulumi, Route every Claude Code message to the right model with Jev, Pulumi blog (cited in the Week 1 brief).
