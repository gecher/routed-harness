# copperline-router

A Pi coding-agent extension that chooses the model and reasoning effort for every LLM call and every sub-task, prices each switch against the warm prompt cache before making it, explains itself, and can be switched off with one command. Built for TRP2 Week 1, "The Routed Harness", for the fictional client Copperline.

| | |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.8.0** |
| Harbor | **0.28.0** |
| Agent adapter | A, B: Harbor built-in `pi`. Best: `harness.router_pi_agent:RouterPiAgent` (built-in `pi` + this extension) |
| Policy | [`policy.yaml`](policy.yaml), explained in [POLICY.md](POLICY.md) |
| Design | [DESIGN.md](DESIGN.md) |
| Results | [RESULTS.md](RESULTS.md) (generated from `runs/`), [MEMO.md](MEMO.md) |
| Interim | [`interim/`](interim/), [PREDICTIONS.md](PREDICTIONS.md) |

> Run Pi only inside a container. Pi has no permission prompts and extensions run with full access to the machine. Keep provider keys in `.env` (git-ignored), never on a command line.

## Install the plugin into the pinned Pi (one command)

```bash
scripts/install_plugin.sh
```

Then in Pi: `/model copperline/auto`. Use `/route` to see recent decisions, `/route off` to pin one model, `/route on` to resume.

## Run a configuration through Harbor on a list of task ids (one command)

```bash
DATASET=<swe-rebench dataset@version> scripts/run_config.sh Best HELDOUT.md   # or A, B
```

`DATASET` is the SWE-rebench dataset name in `harbor datasets list`. Output goes to `runs/<config>/<job>/`. Then build the results:

```bash
python3 scripts/build_results.py --check     # writes RESULTS.md, results.json, traces/
```

## Tests

```bash
cd plugin && npm install && npm test          # 18 unit tests: cost model, policy rules, floors, engines, features
npx tsx test/e2e/faux-run.ts                  # Pi SDK + faux provider: model change applies at the next call
python3 tests/make_fixture.py tests/fixtures && python3 scripts/build_results.py --heldout tests/fixtures/HELDOUT.md --runs tests/fixtures/runs --out tests/fixtures/RESULTS.md --traces tests/fixtures/traces
```

## Repository layout

```
policy.yaml              the rules (one file, readable by non-engineers)
plugin/src/index.ts      Pi extension: virtual model copperline/auto, /route, receipt, delegate tool, traces
plugin/src/policy.ts     applies the rules after the engine's advice
plugin/src/cost.ts       switch-cost estimate
plugin/src/features.ts   session signals from the transcript
plugin/src/engines/      rules (no LLM) and llm engines behind one interface
plugin/src/subtask.ts    sub-task spec and child Pi process
plugin/src/trace.ts      decision records, /route text, receipt
harness/                 Harbor agent for configuration Best
scripts/                 install, run, build results
interim/                 Sim Hours world (world.yaml, 3 scenario public halves), sources, admission, plays
runs/ traces/            Harbor output and decision records (committed)
```

## Credits and what is ours

- Pi and its example extensions (`jev-router.ts`, `subagent/`) were read for the virtual-model and sub-process patterns; no code was copied. `pi-jev-router` was not forked.
- Harbor's built-in `pi` agent is used as is for A and B and subclassed for Best (`harness/router_pi_agent.py`, ours).
- Everything in `plugin/`, `harness/`, `scripts/`, `tests/`, `policy.yaml` and the docs is ours. The code was written with Claude (an AI assistant) under my direction; I set the requirements and the policy, checked the design against Pi's and the providers' documentation, and checked every claim in CLAIMS.md against the traces.
