# Known gaps

Updated as of plugin 0.1.0. Every gap found later is added here before submission.

1. **No real-provider runs yet.** All behaviour so far is shown by unit tests and a scripted faux-provider run. Estimates have not yet been checked against real reported usage.
2. **Prompt-size estimate is approximate.** New tokens since the last call are estimated at 4 characters per token; the system prompt and tool list on the very first call are not counted until the provider reports them.
3. **Cache lifetime is taken from the price page, not measured.** Anthropic refreshes the 5-minute lifetime on every hit; OpenAI's 30-minute figure is a minimum. Pi's idle cache warming can keep a cache alive longer; the plugin treats a "warm" decision from Pi as refreshing the most recent model only.
4. **Effort changes are priced as a full cache rebuild.** Anthropic keeps the tool and system blocks on some models when effort changes; the estimate is then too high.
5. **Latency per call** in RESULTS.md is measured from Pi session timestamps (end of previous message to end of the assistant message), so it includes streaming time.
6. **Sub-task usage** is logged as one record with the child's summed usage, not one record per child call; the child's cache behaviour is not routed further.
7. **Test parsing** recognises pytest and jest summaries only; other test runners count as "no test signal".
8. **The llm engine** uses the cheapest policy model; its own cost is added to the task's spend but not split out in RESULTS.md.
9. **Harbor "copperline" provider credentials.** Harbor may check credentials for the provider `copperline`; if it refuses, run Best with `--skip-credential-checks` (to be confirmed in the first smoke run).
