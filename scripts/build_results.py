#!/usr/bin/env python3
"""Build RESULTS.md and traces/ from committed Harbor runs. Every number comes from files.

    python3 scripts/build_results.py                 # reads HELDOUT.md, runs/, policy.yaml
    python3 scripts/build_results.py --check         # also exit 1 if an id or config is missing

Inputs, per configuration C in A, B, Best:
    runs/C/<job>/<trial>/results.json                 Harbor TrialResult (test reward, timings)
    runs/C/<job>/<trial>/agent/pi/sessions/*.jsonl    Pi session: every model call with reported usage
    runs/C/<job>/<trial>/agent/router-traces/*.jsonl  Best only: decision records and receipt
Outputs:
    RESULTS.md, results.json, traces/<task>.jsonl (decision records with the task outcome attached)

Definitions (also printed in RESULTS.md):
    passed          verifier reward >= 1
    cost            each call's reported tokens x policy.yaml prices of the model that answered:
                    cached input = cacheRead x cache_read; uncached input = input x input + cacheWrite x cache_write;
                    output = output x output. (Pi's own cost figure is reported alongside.)
    cost/passed     total cost of the configuration over all held-out tasks / tasks passed
    cache hit rate  sum cacheRead / sum (input + cacheRead + cacheWrite)
    call latency    session entry time of an assistant message minus the entry time of the message before it
    wall clock      agent_execution.finished_at - started_at in results.json
    switches        consecutive model calls in a task answered by different models
    reruns          if a task id has more than one trial in a configuration, the latest finished
                    trial is used and the others are listed under "Problems"
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import statistics
import sys
import textwrap
from datetime import datetime
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parent.parent
CONFIGS = ["A", "B", "Best"]


def read_ids(path: Path) -> list[str]:
    ids = []
    for line in path.read_text().splitlines():
        line = re.sub(r"#.*", "", line)
        line = re.sub(r"^\s*[-*]\s*", "", line).replace("`", "").strip()
        if line and not line.lower().startswith(("task", "id")) and re.match(r"^[\w.\-/:@]+$", line):
            ids.append(line)
    return ids


def ts(s: str | None) -> datetime | None:
    if not s:
        return None
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def price_table(policy: dict) -> dict[str, dict]:
    return {t["model"]: t["price"] for t in policy["tiers"].values()}


def load_trials(runs_root: Path, config: str) -> dict[str, list[Path]]:
    out: dict[str, list[Path]] = {}
    for res in glob.glob(str(runs_root / config / "*" / "*" / "results.json")):
        d = json.load(open(res))
        out.setdefault(d["task_name"], []).append(Path(res).parent)
    return out


def session_calls(trial: Path) -> list[dict]:
    calls = []
    for f in sorted(glob.glob(str(trial / "agent" / "pi" / "sessions" / "*.jsonl"))):
        prev_ts = None
        for line in open(f):
            e = json.loads(line)
            if e.get("type") != "message":
                if e.get("timestamp"):
                    prev_ts = ts(e["timestamp"])
                continue
            m = e["message"]
            cur = ts(e.get("timestamp"))
            if m.get("role") == "assistant" and m.get("usage"):
                u = m["usage"]
                calls.append(
                    {
                        "model": f'{m.get("provider")}/{m.get("model")}',
                        "input": u.get("input", 0),
                        "cacheRead": u.get("cacheRead", 0),
                        "cacheWrite": u.get("cacheWrite", 0),
                        "output": u.get("output", 0),
                        "cost_pi": (u.get("cost") or {}).get("total", 0.0),
                        "latency_s": (cur - prev_ts).total_seconds() if cur and prev_ts else None,
                        "error": m.get("stopReason") == "error",
                    }
                )
            prev_ts = cur or prev_ts
    return calls


def price_call(c: dict, prices: dict[str, dict]) -> tuple[float, float, float, bool]:
    p = prices.get(c["model"])
    if p is None:
        return 0.0, 0.0, 0.0, False
    cached = c["cacheRead"] * p["cache_read"] / 1e6
    uncached = (c["input"] * p["input"] + c["cacheWrite"] * p["cache_write"]) / 1e6
    out = c["output"] * p["output"] / 1e6
    return cached, uncached, out, True


def task_row(trial: Path, prices: dict) -> dict:
    r = json.load(open(trial / "results.json"))
    rewards = (r.get("verifier_result") or {}).get("rewards") or {}
    reward = rewards.get("reward", next(iter(rewards.values()), 0)) if rewards else 0
    calls = session_calls(trial)
    cached = uncached = out = 0.0
    unpriced = []
    for c in calls:
        a, b, o, ok = price_call(c, prices)
        cached, uncached, out = cached + a, uncached + b, out + o
        if not ok:
            unpriced.append(c["model"])
    tin = sum(c["input"] + c["cacheRead"] + c["cacheWrite"] for c in calls)
    switches = sum(1 for x, y in zip(calls, calls[1:]) if x["model"] != y["model"])
    ae = r.get("agent_execution") or {}
    wall = (ts(ae.get("finished_at")) - ts(ae.get("started_at"))).total_seconds() if ae.get("finished_at") else None
    receipt = None
    for f in glob.glob(str(trial / "agent" / "router-traces" / "*.jsonl")):
        for line in open(f):
            rec = json.loads(line)
            if rec.get("type") == "receipt":
                receipt = rec
    return {
        "task": r["task_name"],
        "trial": str(trial.relative_to(REPO)) if trial.is_relative_to(REPO) else str(trial),
        "passed": bool(reward and float(reward) >= 1),
        "reward": reward,
        "exception": (r.get("exception_info") or {}).get("exception_type"),
        "calls": len(calls),
        "errors": sum(c["error"] for c in calls),
        "cost_cached": cached,
        "cost_uncached": uncached,
        "cost_output": out,
        "cost": cached + uncached + out,
        "cost_pi": sum(c["cost_pi"] for c in calls),
        "cache_read": sum(c["cacheRead"] for c in calls),
        "input_total": tin,
        "latencies": [c["latency_s"] for c in calls if c["latency_s"] is not None],
        "wall_s": wall,
        "switches": switches,
        "models": sorted({c["model"] for c in calls}),
        "unpriced_models": sorted(set(unpriced)),
        "receipt": receipt,
    }


def summarize(rows: list[dict], n_ids: int) -> dict:
    passed = sum(r["passed"] for r in rows)
    cost = sum(r["cost"] for r in rows)
    lat = [x for r in rows for x in r["latencies"]]
    walls = [r["wall_s"] for r in rows if r["wall_s"] is not None]
    tin = sum(r["input_total"] for r in rows)
    return {
        "tasks_run": len(rows),
        "heldout_total": n_ids,
        "passed": passed,
        "cost_total": cost,
        "cost_cached": sum(r["cost_cached"] for r in rows),
        "cost_uncached": sum(r["cost_uncached"] for r in rows),
        "cost_output": sum(r["cost_output"] for r in rows),
        "cost_pi_total": sum(r["cost_pi"] for r in rows),
        "cost_per_passed": cost / passed if passed else None,
        "cache_hit_rate": sum(r["cache_read"] for r in rows) / tin if tin else None,
        "median_call_latency_s": statistics.median(lat) if lat else None,
        "median_wall_s": statistics.median(walls) if walls else None,
        "mean_wall_s": statistics.mean(walls) if walls else None,
        "switches": sum(r["switches"] for r in rows),
        "calls": sum(r["calls"] for r in rows),
    }


def write_traces(rows: list[dict], out_dir: Path) -> int:
    out_dir.mkdir(exist_ok=True)
    n = 0
    for r in rows:
        trial = REPO / r["trial"] if not os.path.isabs(r["trial"]) else Path(r["trial"])
        files = glob.glob(str(trial / "agent" / "router-traces" / "*.jsonl"))
        if not files:
            continue
        with open(out_dir / f'{r["task"].replace("/", "__")}.jsonl', "w") as w:
            for f in files:
                for line in open(f):
                    rec = json.loads(line)
                    if rec.get("type") == "decision":
                        rec["outcome"] = "passed" if r["passed"] else "failed"
                        rec["task"] = r["task"]
                        n += 1
                    w.write(json.dumps(rec) + "\n")
    return n


def money(x):
    return "—" if x is None else f"${x:.4f}"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--heldout", default="HELDOUT.md")
    ap.add_argument("--runs", default="runs")
    ap.add_argument("--out", default="RESULTS.md")
    ap.add_argument("--traces", default="traces")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()

    policy = yaml.safe_load(open(REPO / "policy.yaml"))
    prices = price_table(policy)
    ids = read_ids(REPO / a.heldout)
    runs_root = REPO / a.runs
    problems: list[str] = []
    per: dict[str, list[dict]] = {}
    extra_trials: list[str] = []
    for c in CONFIGS:
        trials = load_trials(runs_root, c)
        rows = []
        for tid in ids:
            ts_ = trials.get(tid, [])
            if not ts_:
                problems.append(f"{c}: no run for held-out id {tid}")
                continue
            ts_.sort(key=lambda p: json.load(open(p / "results.json")).get("finished_at") or "")
            if len(ts_) > 1:
                extra_trials.append(f"{c} {tid}: used {ts_[-1].name}, ignored {[p.name for p in ts_[:-1]]}")
            rows.append(task_row(ts_[-1], prices))
        stray = sorted(set(trials) - set(ids))
        if stray:
            problems.append(f"{c}: runs/ also holds non-held-out tasks {stray} (not reported)")
        per[c] = rows

    summ = {c: summarize(per[c], len(ids)) for c in CONFIGS}
    n_dec = write_traces(per["Best"], REPO / a.traces)

    L = ["# Results", "", f"Held-out tasks: {len(ids)} (from `{a.heldout}`). Policy {policy['version']}. Generated by `scripts/build_results.py` from `{a.runs}/`; do not edit by hand.", ""]
    L += ["| | A (pinned " + policy["pinned_model"] + ") | B (pinned " + policy["tiers"]["cheap"]["model"] + ") | Best (copperline/auto) |", "|---|---|---|---|"]

    def row(name, f):
        L.append(f"| {name} | " + " | ".join(f(summ[c]) for c in CONFIGS) + " |")

    row("Tasks passed", lambda s: f'{s["passed"]} / {s["heldout_total"]}' + ("" if s["tasks_run"] == s["heldout_total"] else f' ({s["tasks_run"]} run)'))
    row("Cost per passed task", lambda s: money(s["cost_per_passed"]))
    row("…of which cached input", lambda s: money(s["cost_cached"] / s["passed"]) if s["passed"] else "—")
    row("…of which uncached input", lambda s: money(s["cost_uncached"] / s["passed"]) if s["passed"] else "—")
    row("…of which output", lambda s: money(s["cost_output"] / s["passed"]) if s["passed"] else "—")
    row("Total cost (all held-out tasks)", lambda s: money(s["cost_total"]))
    row("Total cost, Pi's own figure", lambda s: money(s["cost_pi_total"]))
    row("Cache hit rate", lambda s: "—" if s["cache_hit_rate"] is None else f'{s["cache_hit_rate"]*100:.1f}%')
    row("Median latency per LLM call", lambda s: "—" if s["median_call_latency_s"] is None else f'{s["median_call_latency_s"]:.1f} s')
    row("Wall-clock per task (median / mean)", lambda s: "—" if s["median_wall_s"] is None else f'{s["median_wall_s"]/60:.1f} / {s["mean_wall_s"]/60:.1f} min')
    row("Model switches (total)", lambda s: str(s["switches"]))
    row("LLM calls (total)", lambda s: str(s["calls"]))

    L += ["", "## Where Best did worse than A", ""]
    worse = []
    a_by = {r["task"]: r for r in per["A"]}
    for r in per["Best"]:
        ar = a_by.get(r["task"])
        if ar and ar["passed"] and not r["passed"]:
            worse.append(f'- `{r["task"]}`: A passed, Best failed.')
        if ar and r["cost"] > ar["cost"]:
            worse.append(f'- `{r["task"]}`: Best cost {money(r["cost"])}, A cost {money(ar["cost"])}.')
    L += worse or ["- None on these tasks."]

    L += ["", "## Per task", "", "| Task | A | B | Best | Best switches | Best receipt: pinned estimate |", "|---|---|---|---|---|---|"]
    by = {c: {r["task"]: r for r in per[c]} for c in CONFIGS}
    for tid in ids:
        cells = []
        for c in CONFIGS:
            r = by[c].get(tid)
            cells.append("missing" if not r else f'{"pass" if r["passed"] else "fail"}, {money(r["cost"])}')
        b = by["Best"].get(tid)
        rc = (b or {}).get("receipt") or {}
        pe = rc.get("pinned_estimate", {}).get("cost_usd")
        L.append(f"| `{tid}` | " + " | ".join(cells) + f' | {b["switches"] if b else "—"} | {money(pe) + " (estimate)" if pe is not None else "—"} |')

    L += ["", "## How each figure is computed", "", "```", textwrap.dedent(__doc__.split("Definitions (also printed in RESULTS.md):")[1]).strip(), "```"]
    L += ["", f"Decision records written to `{a.traces}/`: {n_dec}."]
    if problems or extra_trials:
        L += ["", "## Problems found while building this file", ""] + [f"- {p}" for p in problems + extra_trials]
    unpriced = sorted({m for c in CONFIGS for r in per[c] for m in r["unpriced_models"]})
    if unpriced:
        L += ["", f"Models not in policy.yaml (cost counted as $0, see Pi's figure instead): {unpriced}"]
    (REPO / a.out).write_text("\n".join(L) + "\n")
    json.dump({"summary": summ, "per_task": per, "problems": problems}, open(REPO / "results.json", "w"), indent=1, default=str)
    print("\n".join(L[:20]))
    if problems:
        print("\nPROBLEMS:\n" + "\n".join(problems), file=sys.stderr)
    return 1 if (a.check and problems) else 0


if __name__ == "__main__":
    sys.exit(main())
