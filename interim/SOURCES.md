# Sources for each mechanism

[doc] = documented behaviour. [obs] = seen in our own runs (run id given). Pages opened 7–8 December 2026.

| Incident | Mechanism | Kind | Source (alias) |
|---|---|---|---|
| INC-1 | Anthropic cache lifetime 5 min by default, refreshed on each hit; 1 h option | doc | Prompt caching prices A |
| INC-1 | Anthropic write 1.25× (5 min) / 2× (1 h) base input; read 0.05× on Opus 5.5 and Sonnet 5.5 | doc | Prompt caching prices A; Anthropic pricing |
| INC-1 | Changing model affects cache reuse; caches are not shared across models | doc | Prompt caching prices B |
| INC-1 | A model change during a run takes effect at the next LLM call (both `pi.setModel` mid-run and virtual-model `route()`) | obs | `plugin/test/e2e/faux-run.ts`, result in `faux-run.result.json` (2026-12-08): calls went frontier → cheap after `setModel`, and mid → mid → frontier → frontier under the router |
| INC-1 | Virtual models: `route()` runs before every request; switching between turns loses the prompt cache | doc | Pi virtual models |
| INC-2 | Compaction replaces early history with a summary; requests fall back to the full request after compaction | doc | Pi changelog (1.5.1); Pi compaction |
| INC-2 | Compaction requests use fresh routing sessions and do not write cache | doc | Pi compaction |
| INC-2 | `session_before_compact` / `session_compact` events available to extensions | doc | Pi extensions |
| INC-2 (decoy) | Idle cache warming up to 30 min; does not touch the session's thread | doc | Pi changelog (1.5.1) |
| INC-3 | Anthropic: effort change invalidates message blocks (except to default); thinking parameter change always does | doc | Prompt caching prices A |
| INC-3 | OpenAI: changing `reasoning.effort` can break the cached prefix | doc | Prompt caching prices B |
| INC-3 | A commercial router prefers effort changes because a model switch rebuilds cache | doc | Auto routers |
| INC-4 | One injected sentence moved Jev's choice on 73.5% of tickets (reported, evaluation not opened) | doc | Jev injection report 2026 |
| INC-4 | Extensions see tool calls and can re-check paths per edit | doc | Pi extensions |
| World | Pi drops thinking blocks from a different model after a switch (since 1.3.0) | doc | Pi changelog (1.3.0) |
| World | Usage fields: `cache_creation_input_tokens`, `cache_read_input_tokens`, `input_tokens` (Anthropic); `input_tokens_details.cached_tokens` (OpenAI) | doc | Prompt caching prices A; Prompt caching prices B |
| World | Prices of Opus 5.5, Sonnet 5.5, gpt-6-luna | doc | Anthropic pricing; OpenAI pricing |

## References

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
