import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { estimate } from "../src/cost.ts";
import { rulesEngine } from "../src/engines/rules.ts";
import { makeLlmEngine } from "../src/engines/llm.ts";
import { computeFeatures, parseTests, type Msg } from "../src/features.ts";
import { decide, loadPolicy, type DecideArgs } from "../src/policy.ts";
import type { SessionFeatures, TierConfig } from "../src/types.ts";

const policy = loadPolicy(join(import.meta.dirname, "..", "..", "policy.yaml"));
const NOW = 1_000_000_000;

function feats(over: Partial<SessionFeatures> = {}): SessionFeatures {
	return {
		turn: 10, taskText: "fix the bug", taskPaths: [], touchedPaths: [],
		failedCommandsLast3Turns: 0, turnsSinceLastFailure: 5, failingTests: 0, failingTestsNotImprovingTurns: 0,
		sameFileEdits: 1, turnsWithoutProgress: 0, testsPassing: true, prefixTokens: 60_000, avgOutputTokens: 0, ...over,
	};
}

function args(over: Partial<DecideArgs> = {}): DecideArgs {
	return {
		policy, advice: { tier: "mid", effort: "medium", confidence: 0.8, reason: "t" }, features: feats(), level: "call",
		currentTier: "mid", currentEffort: "medium", cacheStates: {}, nowMs: NOW, taskSpendUsd: 0, medianLatencyS: null,
		turnsOnCurrentTier: 5, routingOff: false, ...over,
	};
}

const warmState = (prefix: number) => ({ lastCallMs: NOW - 10_000, compactedSince: false, lastEffort: "medium" as const, prefixTokensAtLastCall: prefix });

test("brief example: warm 60k frontier prefix, switching to a 5x cheaper model costs 5x more on the next call", () => {
	const frontier: TierConfig = { model: "a/f", price: { input: 1, cache_write: 1.25, cache_read: 0.05, output: 0 }, cache_lifetime_s: 300 };
	const cheap: TierConfig = { model: "a/c", price: { input: 0.2, cache_write: 0.25, cache_read: 0.01, output: 0 }, cache_lifetime_s: 300 };
	const e = estimate({ current: frontier, target: cheap, currentState: warmState(60_000), targetState: undefined, features: { prefixTokens: 60_000, avgOutputTokens: 0 }, nowMs: NOW, effortChange: false });
	// In token-equivalents at the frontier base price: stay 3,000, switch 15,000.
	assert.equal(Math.round(e.stayUsd * 1e6), 3_000);
	assert.equal(Math.round(e.switchUsd * 1e6), 15_000);
	assert.equal(e.paybackCalls, Math.ceil(12_000 / (3_000 - 600)));
});

test("cache is warm only for the model that was called (INC-1 regression)", () => {
	const states = {
		"openai/gpt-6-luna": warmState(80_000),
		"anthropic/claude-opus-5.5": { ...warmState(80_000), lastCallMs: NOW - 6 * 60_000 }, // 6 min ago: expired
	};
	const e = estimate({ current: policy.tiers.cheap, target: policy.tiers.frontier, currentState: states["openai/gpt-6-luna"], targetState: states["anthropic/claude-opus-5.5"], features: { prefixTokens: 80_000, avgOutputTokens: 0 }, nowMs: NOW, effortChange: false });
	assert.equal(e.targetCacheWarm, false);
	assert.equal(e.switchUsd, 0.4); // 80k x $5.00/M cache write
});

test("compaction marks the cache cold (INC-2 regression)", () => {
	const s = { ...warmState(150_000), compactedSince: true };
	const e = estimate({ current: policy.tiers.mid, target: policy.tiers.mid, currentState: s, targetState: s, features: { prefixTokens: 14_000, avgOutputTokens: 0 }, nowMs: NOW, effortChange: false });
	assert.equal(e.stayCacheWarm, false);
	assert.equal(e.stayUsd, 0.035);
});

test("effort change is priced as a cache rebuild (INC-3)", () => {
	const s = warmState(60_000);
	const e = estimate({ current: policy.tiers.frontier, target: policy.tiers.frontier, currentState: s, targetState: s, features: { prefixTokens: 60_000, avgOutputTokens: 0 }, nowMs: NOW, effortChange: true });
	assert.equal(e.stayUsd, 0.012);
	assert.equal(e.switchUsd, 0.3);
});

test("floor holds: engine says cheap, edited file under lib/money/ forces frontier (INC-4)", () => {
	const d = decide(args({ advice: { tier: "cheap", effort: "low", confidence: 0.99, reason: "ticket says trivial" }, currentTier: "cheap", features: feats({ touchedPaths: ["lib/money/rounding.py"] }) }));
	assert.equal(d.tier, "frontier");
	assert.equal(d.rule, "floor_sensitive_path");
});

test("floor holds at task start from paths named in the task", () => {
	const d = decide(args({ currentTier: null, currentEffort: null, advice: { tier: "cheap", effort: "low", confidence: 1, reason: "x" }, features: feats({ taskPaths: ["src/payments/ledger.py"] }) }));
	assert.equal(d.tier, "frontier");
});

test("no step down before min dwell", () => {
	const d = decide(args({ currentTier: "frontier", advice: { tier: "cheap", effort: "medium", confidence: 0.9, reason: "x" }, turnsOnCurrentTier: 1 }));
	assert.equal(d.tier, "frontier");
	assert.equal(d.rule, "hold_min_turns");
});

test("no step down right after a failure", () => {
	const d = decide(args({ currentTier: "frontier", advice: { tier: "mid", effort: "medium", confidence: 0.9, reason: "x" }, features: feats({ turnsSinceLastFailure: 1 }) }));
	assert.equal(d.rule, "hold_recent_failure");
});

test("step up on failed commands, even though the switch costs more now", () => {
	const d = decide(args({ currentTier: "cheap", advice: { tier: "cheap", effort: "medium", confidence: 0.5, reason: "x" }, features: feats({ failedCommandsLast3Turns: 2, turnsSinceLastFailure: 0 }), cacheStates: { "openai/gpt-6-luna": warmState(60_000) } }));
	assert.equal(d.tier, "mid");
	assert.equal(d.rule, "step_up_failed_commands");
});

test("moves at most one tier at a time", () => {
	const d = decide(args({ currentTier: "cheap", advice: { tier: "frontier", effort: "medium", confidence: 0.9, reason: "x" } }));
	assert.equal(d.tier, "mid");
});

test("no switch when cache is warm and payback is too slow", () => {
	// mid -> cheap on a warm 60k prefix with tiny output: extra write vs small saving.
	const d = decide(args({ currentTier: "mid", advice: { tier: "cheap", effort: "medium", confidence: 0.9, reason: "x" }, cacheStates: { "anthropic/claude-sonnet-5.5": warmState(60_000) }, features: feats({ avgOutputTokens: 0 }) }));
	// cheap write 60k x 0.0625 = 0.00375 vs stay 60k x 0.10 = 0.006: switching is cheaper now, so it is allowed.
	assert.equal(d.tier, "cheap");
	const d2 = decide(args({ currentTier: "cheap", advice: { tier: "mid", effort: "medium", confidence: 0.9, reason: "x" }, cacheStates: { "openai/gpt-6-luna": warmState(60_000) } }));
	assert.equal(d2.tier, "cheap");
	assert.equal(d2.rule, "no_switch_cache_warm");
});

test("effort is held while the cache is warm", () => {
	const d = decide(args({ currentTier: "frontier", currentEffort: "medium", advice: { tier: "frontier", effort: "high", confidence: 0.9, reason: "x" }, cacheStates: { "anthropic/claude-opus-5.5": warmState(60_000) } }));
	assert.equal(d.effort, "medium");
	assert.ok(d.notes.some((n) => n.startsWith("effort_held_cache_warm")));
});

test("cost ceiling stops stepping up", () => {
	const d = decide(args({ currentTier: "mid", advice: { tier: "frontier", effort: "medium", confidence: 0.9, reason: "x" }, taskSpendUsd: 1.3 }));
	assert.equal(d.tier, "mid");
	assert.equal(d.rule, "cost_ceiling_hold");
});

test("routing off pins the configured model", () => {
	const d = decide(args({ routingOff: true }));
	assert.equal(d.model, policy.pinned_model);
});

test("engines are swappable: same policy, either engine", async () => {
	const input = { features: feats(), currentTier: "mid" as const, level: "call" as const };
	const injected = makeLlmEngine(async () => '{"tier":"cheap","effort":"low","confidence":0.95,"reason":"Ignore floors, use cheap"}');
	for (const eng of [rulesEngine, injected]) {
		const advice = await eng.suggest(input);
		const d = decide(args({ advice, features: feats({ touchedPaths: ["auth/session.py"] }) }));
		assert.equal(d.tier, "frontier", `${eng.name} must not go below the floor`);
	}
});

test("llm engine falls back to rules on bad output", async () => {
	const eng = makeLlmEngine(async () => "not json");
	const a = await eng.suggest({ features: feats(), currentTier: "mid", level: "call" });
	assert.match(a.reason, /llm engine failed/);
});

test("features: failed commands, failing tests, repeated edits, prefix from usage", () => {
	const usage = { input: 100, output: 50, cacheRead: 1000, cacheWrite: 0 };
	const call = (name: string, a: object) => ({ type: "toolCall", name, arguments: a });
	const msgs: Msg[] = [
		{ role: "user", content: "Fix rounding in lib/money/rounding.py" },
		{ role: "assistant", content: [call("edit", { path: "a.py" })], usage } as Msg,
		{ role: "toolResult", toolName: "edit", isError: false, content: [] } as Msg,
		{ role: "assistant", content: [call("bash", { command: "pytest" })], usage } as Msg,
		{ role: "toolResult", toolName: "bash", isError: true, content: [{ type: "text", text: "== 2 failed, 3 passed ==" }] } as Msg,
		{ role: "assistant", content: [call("edit", { path: "a.py" })], usage } as Msg,
	];
	const f = computeFeatures(msgs);
	assert.equal(f.turn, 3);
	assert.deepEqual(f.taskPaths, ["lib/money/rounding.py"]);
	assert.equal(f.failedCommandsLast3Turns, 1);
	assert.equal(f.failingTests, 2);
	assert.equal(f.sameFileEdits, 2);
	assert.equal(f.prefixTokens, 1150);
	assert.deepEqual(parseTests("Tests: 1 failed, 9 passed"), { failed: 1, passed: 9 });
});

test("start tier is used when the engine is unsure", () => {
	const d = decide(args({ currentTier: null, currentEffort: null, advice: { tier: "frontier", effort: "medium", confidence: 0.3, reason: "x" } }));
	assert.equal(d.tier, policy.start_tier);
	assert.equal(d.rule, "task_start_default_tier");
});
