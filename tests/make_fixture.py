"""Writes a tiny fake Harbor run tree (2 tasks x A/B/Best) to test build_results.py."""
import json, os, sys
from pathlib import Path
root = Path(sys.argv[1])
def session(path, calls):
    path.parent.mkdir(parents=True, exist_ok=True)
    t = 0
    lines = [{"type": "session", "version": 3, "id": "s", "timestamp": "2026-12-08T10:00:00Z"}]
    lines.append({"type": "message", "timestamp": f"2026-12-08T10:00:{t:02d}Z", "message": {"role": "user", "content": "x"}})
    for model, u in calls:
        t += 5
        prov, mid = model.split("/", 1)
        lines.append({"type": "message", "timestamp": f"2026-12-08T10:00:{t:02d}Z", "message": {"role": "assistant", "provider": prov, "model": mid, "usage": {**u, "cost": {"total": 0.01}}, "stopReason": "toolUse"}})
        t += 1
        lines.append({"type": "message", "timestamp": f"2026-12-08T10:00:{t:02d}Z", "message": {"role": "toolResult", "toolName": "bash", "isError": False, "content": []}})
    path.write_text("\n".join(json.dumps(l) for l in lines) + "\n")
def trial(cfg, task, reward, calls, decisions=None):
    d = root / "runs" / cfg / f"{cfg}-job" / f"{task}__abc"
    d.mkdir(parents=True, exist_ok=True)
    json.dump({"task_name": task, "verifier_result": {"rewards": {"reward": reward}}, "finished_at": "2026-12-08T10:10:00Z",
               "agent_execution": {"started_at": "2026-12-08T10:00:00Z", "finished_at": "2026-12-08T10:09:00Z"}}, open(d / "results.json", "w"))
    session(d / "agent/pi/sessions/s.jsonl", calls)
    if decisions:
        p = d / "agent/router-traces/s.jsonl"; p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("\n".join(json.dumps(x) for x in decisions) + "\n")
O, S, L = "anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.5", "openai/gpt-6-luna"
u = lambda i, r, w, o: {"input": i, "cacheRead": r, "cacheWrite": w, "output": o}
for task, ok in [("repo__a-1", 1), ("repo__b-2", 0)]:
    trial("A", task, ok, [(O, u(10, 0, 10000, 500)), (O, u(10, 10000, 600, 500))])
    trial("B", task, 0, [(L, u(10, 0, 10000, 500)), (L, u(10, 10000, 600, 500))])
    trial("Best", task, ok, [(S, u(10, 0, 10000, 500)), (O, u(10, 0, 10600, 500))],
          [{"type": "decision", "seq": 1, "rule": "task_start"}, {"type": "decision", "seq": 2, "rule": "step_up_failed_commands"},
           {"type": "receipt", "pinned_estimate": {"cost_usd": 0.07, "label": "estimate"}}])
(root / "HELDOUT.md").write_text("# Held-out\n- `repo__a-1`\n- `repo__b-2`\n")
