// Decision records (JSONL), plain-words explanations for /route, and the end-of-task receipt.

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Decision, EngineAdvice, Policy, SessionFeatures, TierConfig } from "./types.ts";

export interface ReportedUsage {
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	costUsdPi: number; // Pi's own cost figure for the call
	costUsdPolicy: number; // the same tokens priced with policy.yaml prices
	latencyS: number;
}

export interface DecisionRecord {
	type: "decision";
	ts: string;
	session: string;
	seq: number;
	level: "call" | "subtask";
	reason: string; // Pi's request reason: user | continuation | retry | direct
	policy_version: string;
	engine: { name: string; input: Partial<SessionFeatures> & { currentTier: string | null }; output: EngineAdvice };
	rule: string;
	notes: string[];
	from: { model: string | null; effort: string | null };
	to: { model: string; effort: string };
	switched: boolean;
	effort_changed: boolean;
	estimate: Decision["estimate"];
	switch_loses: string[];
	reported: ReportedUsage | null;
	outcome: string | null; // filled in after the Harbor run by scripts/attach_outcomes.py
}

/** JSON has no Infinity: write "never" for a switch that never pays back. */
function jsonSafe(_k: string, v: unknown) {
	return typeof v === "number" && !Number.isFinite(v) ? "never" : v;
}

export class TraceWriter {
	readonly file: string;
	constructor(dir: string, session: string) {
		mkdirSync(dir, { recursive: true });
		this.file = join(dir, `${session}.jsonl`);
	}
	write(rec: object): void {
		appendFileSync(this.file, `${JSON.stringify(rec, jsonSafe)}\n`);
	}
}

export function priceUsage(cfg: TierConfig | undefined, u: { input: number; cacheRead: number; cacheWrite: number; output: number }): number {
	if (!cfg) return 0;
	const p = cfg.price;
	return (u.input * p.input + u.cacheRead * p.cache_read + u.cacheWrite * p.cache_write + u.output * p.output) / 1e6;
}

/** What a switch to another model loses, in words, for the decision record. */
export function switchLosses(fromModel: string | null, toModel: string, effortChanged: boolean, cacheWarm: boolean): string[] {
	const out: string[] = [];
	if (fromModel && fromModel !== toModel) {
		if (cacheWarm) out.push(`prompt cache of ${fromModel} (next call writes a new cache on ${toModel})`);
		out.push(`thinking blocks written by ${fromModel} (Pi drops another model's thinking blocks)`);
		if (fromModel.split("/")[0] !== toModel.split("/")[0]) out.push("provider-specific tool-call and reasoning formatting is re-serialized by Pi");
	} else if (effortChanged && cacheWarm) {
		out.push("cached message blocks (provider rebuilds the cache when reasoning effort changes)");
	}
	return out;
}

export function explain(r: DecisionRecord): string {
	const est = r.estimate;
	const cost = est
		? ` Next call estimated $${est.stayUsd.toFixed(4)} if staying, $${est.switchUsd.toFixed(4)} on the chosen model${
				Number.isFinite(est.paybackCalls) && est.paybackCalls > 0 ? `; pays back after ${est.paybackCalls} calls` : ""
			}.`
		: "";
	const what = r.switched
		? `switched ${r.from.model} → ${r.to.model}`
		: r.from.model
			? `stayed on ${r.to.model}`
			: `started on ${r.to.model}`;
	const actual = r.reported
		? ` Provider reported ${r.reported.cacheRead} cached + ${r.reported.input + r.reported.cacheWrite} uncached input tokens, $${r.reported.costUsdPolicy.toFixed(4)}.`
		: "";
	const why = RULE_WORDS[r.rule.replace(/^step_up_.*/, "step_up")] ?? r.rule;
	return `#${r.seq} ${what} (${r.to.effort} effort). Why: ${why}${r.notes.length ? ` (${r.notes.join("; ")})` : ""}. Engine "${r.engine.name}" said ${r.engine.output.tier} at ${r.engine.output.confidence.toFixed(2)}: ${r.engine.output.reason}.${cost}${actual}`;
}

const RULE_WORDS: Record<string, string> = {
	task_start: "start of task, picked from the task text",
	task_start_default_tier: "start of task; the engine was unsure, so the policy start tier",
	subtask_start: "new sub-task with a fresh context",
	subtask_default_tier: "new sub-task; the engine was unsure, so the policy sub-task tier",
	engine_advice: "followed the engine's advice",
	stay: "nothing calls for a change",
	step_up: "the run is struggling (policy step-up rule)",
	hold_min_turns: "too soon after the last switch to step down",
	hold_recent_failure: "something failed recently, so no step down",
	hold_low_confidence: "the engine was not sure enough to step down",
	step_down: "tests pass and nothing failed recently",
	step_down_latency: "calls are slower than the latency target and nothing is failing",
	cost_ceiling_hold: "the task is near its cost ceiling",
	floor_sensitive_path: "sensitive code, minimum tier applies",
	no_switch_cache_warm: "the cache is warm and the switch would not pay back soon enough",
	routing_off: "routing is switched off",
	retry_same_model: "retrying the failed call on the same model",
	direct: "background request (for example a compaction summary)",
};

export interface Receipt {
	type: "receipt";
	session: string;
	calls: number;
	switches: number;
	model_mix: Record<string, { calls: number; cost_usd: number }>;
	cost_usd: number;
	cost_usd_pi: number;
	cache_hit_rate: number;
	pinned_estimate: { model: string; cost_usd: number; label: string };
}

/** Receipt from the reported usage of every call in the task. */
export function receipt(
	session: string,
	policy: Policy,
	calls: { model: string; usage: ReportedUsage; ms: number }[],
	switches: number,
	tierCfg: (model: string) => TierConfig | undefined,
): Receipt {
	const mix: Receipt["model_mix"] = {};
	let cost = 0;
	let costPi = 0;
	let read = 0;
	let allIn = 0;
	for (const c of calls) {
		mix[c.model] ??= { calls: 0, cost_usd: 0 };
		mix[c.model].calls++;
		mix[c.model].cost_usd += c.usage.costUsdPolicy;
		cost += c.usage.costUsdPolicy;
		costPi += c.usage.costUsdPi;
		read += c.usage.cacheRead;
		allIn += c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
	}
	// Pinned estimate: same prompts and outputs, all on the pinned model, cache warm
	// whenever the gap since the previous call is under its cache lifetime.
	const a = tierCfg(policy.pinned_model)!;
	let pinned = 0;
	let prevPrompt = 0;
	let prevMs: number | null = null;
	for (const c of calls) {
		const prompt = c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
		const warm = prevMs != null && c.ms - prevMs < a.cache_lifetime_s * 1000;
		const cached = warm ? Math.min(prevPrompt, prompt) : 0;
		pinned += (cached * a.price.cache_read + (prompt - cached) * a.price.cache_write + c.usage.output * a.price.output) / 1e6;
		prevPrompt = prompt + c.usage.output;
		prevMs = c.ms;
	}
	for (const k of Object.keys(mix)) mix[k].cost_usd = r6(mix[k].cost_usd);
	return {
		type: "receipt",
		session,
		calls: calls.length,
		switches,
		model_mix: mix,
		cost_usd: r6(cost),
		cost_usd_pi: r6(costPi),
		cache_hit_rate: allIn ? Math.round((read / allIn) * 1000) / 1000 : 0,
		pinned_estimate: { model: policy.pinned_model, cost_usd: r6(pinned), label: "estimate" },
	};
}

export function receiptText(r: Receipt): string {
	const mix = Object.entries(r.model_mix)
		.map(([m, v]) => `${m}: ${v.calls} calls, $${v.cost_usd.toFixed(4)}`)
		.join("; ");
	return `Routing receipt — ${r.calls} calls, ${r.switches} switches. Cost $${r.cost_usd.toFixed(4)}. Cache hit rate ${(r.cache_hit_rate * 100).toFixed(1)}%. Mix: ${mix}. If pinned to ${r.pinned_estimate.model}: $${r.pinned_estimate.cost_usd.toFixed(4)} (estimate).`;
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
