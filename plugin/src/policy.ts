// The policy decides. The engine only advises. Every rule here is written in
// policy.yaml in plain words; the rule names below are what decision records show.
//
// Order of rules (later rules win):
//   1. engine advice           -> "engine_advice"
//   2. step up on run signals  -> "step_up_<signal>"
//   3. step-down guard         -> "hold_<reason>" / "step_down" / "step_down_latency"
//   4. one tier per decision
//   5. cost ceiling            -> "cost_ceiling_hold"
//   6. sensitive-path floor    -> "floor_sensitive_path"   (nothing below can undo it)
//   7. switch-cost check       -> "no_switch_cache_warm"
//   8. effort only when cold   -> note "effort_held_cache_warm"

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { estimate } from "./cost.ts";
import type { CacheState, Decision, Effort, EngineAdvice, Policy, SessionFeatures, Tier } from "./types.ts";
import { TIER_ORDER } from "./types.ts";

export function loadPolicy(path: string): Policy {
	const p = parse(readFileSync(path, "utf8")) as Policy;
	for (const t of TIER_ORDER) if (!p.tiers?.[t]) throw new Error(`policy: tier "${t}" missing`);
	if (!TIER_ORDER.includes(p.sensitive_min_tier)) throw new Error("policy: bad sensitive_min_tier");
	return p;
}

const rank = (t: Tier) => TIER_ORDER.indexOf(t);
const up = (t: Tier): Tier => TIER_ORDER[Math.min(rank(t) + 1, TIER_ORDER.length - 1)];
const down = (t: Tier): Tier => TIER_ORDER[Math.max(rank(t) - 1, 0)];
const maxTier = (a: Tier, b: Tier): Tier => (rank(a) >= rank(b) ? a : b);

export function tierOfModel(policy: Policy, model: string): Tier | null {
	return TIER_ORDER.find((t) => policy.tiers[t].model === model) ?? null;
}

export function isSensitive(policy: Policy, paths: string[]): string | null {
	for (const p of paths) {
		const norm = p.replace(/^\.?\//, "");
		const hit = policy.sensitive_paths.find((s) => norm.startsWith(s) || norm.includes(`/${s}`));
		if (hit) return p;
	}
	return null;
}

/** Which step-up signal fired, if any. */
export function stepUpSignal(policy: Policy, f: SessionFeatures): string | null {
	const s = policy.step_up;
	if (f.failedCommandsLast3Turns >= s.failed_commands_in_last_3_turns) return "failed_commands";
	if (f.failingTests != null && f.failingTests > 0 && f.failingTestsNotImprovingTurns >= s.failing_tests_not_improving_turns)
		return "failing_tests";
	if (f.sameFileEdits >= s.same_file_edits) return "same_file_edits";
	if (f.turnsWithoutProgress >= s.turns_without_progress) return "no_progress";
	return null;
}

export interface DecideArgs {
	policy: Policy;
	advice: EngineAdvice;
	features: SessionFeatures;
	level: "call" | "subtask";
	currentTier: Tier | null;
	currentEffort: Effort | null;
	cacheStates: Record<string, CacheState>;
	nowMs: number;
	taskSpendUsd: number;
	medianLatencyS: number | null;
	turnsOnCurrentTier: number;
	routingOff: boolean;
}

export function decide(a: DecideArgs): Decision {
	const { policy, advice, features: f } = a;
	const notes: string[] = [];
	const model = (t: Tier) => policy.tiers[t].model;

	if (a.routingOff) {
		const t = tierOfModel(policy, policy.pinned_model) ?? "frontier";
		return mk(t, policy.pinned_model, a.currentEffort ?? advice.effort, "routing_off", notes, null, a);
	}

	const sensitiveHit = isSensitive(policy, [...f.taskPaths, ...f.touchedPaths]);
	const applyFloor = (t: Tier): [Tier, boolean] => {
		if (!sensitiveHit) return [t, false];
		const floored = maxTier(t, policy.sensitive_min_tier);
		if (floored !== t) notes.push(`floor: ${sensitiveHit} is sensitive, minimum ${policy.sensitive_min_tier}`);
		return [floored, floored !== t];
	};

	// First call of a task, or a sub-task with a fresh context: the cache is cold anyway.
	if (a.currentTier == null || a.level === "subtask") {
		let t = advice.tier;
		let rule = a.level === "subtask" ? "subtask_start" : "task_start";
		if (a.level === "call" && advice.confidence < policy.step_down.min_engine_confidence) {
			t = policy.start_tier;
			rule = "task_start_default_tier";
			notes.push(`engine confidence ${advice.confidence} below ${policy.step_down.min_engine_confidence}; using start tier`);
		}
		if (a.level === "subtask" && advice.confidence < policy.step_down.min_engine_confidence) {
			t = policy.subtask.default_tier;
			rule = "subtask_default_tier";
			notes.push(`engine confidence ${advice.confidence} below ${policy.step_down.min_engine_confidence}; using sub-task default`);
		}
		const [ft, raised] = applyFloor(t);
		if (raised) rule = "floor_sensitive_path";
		t = ft;
		return mk(t, model(t), advice.effort, rule, notes, null, a);
	}

	const cur = a.currentTier;
	let target: Tier = advice.tier;
	let rule = "engine_advice";

	// 2. Step up on signals from the run.
	const signal = stepUpSignal(policy, f);
	let steppedUpForFailure = false;
	if (signal && rank(target) <= rank(cur) && cur !== "frontier") {
		target = up(cur);
		rule = `step_up_${signal}`;
		steppedUpForFailure = true;
	} else if (signal && rank(target) > rank(cur)) {
		rule = `step_up_${signal}`;
		steppedUpForFailure = true;
	}

	// 3. Step-down guard.
	if (rank(target) < rank(cur)) {
		const sd = policy.step_down;
		const slow = a.medianLatencyS != null && a.medianLatencyS > policy.latency_target_s;
		if (a.turnsOnCurrentTier < sd.min_turns_on_current_tier) {
			target = cur;
			rule = "hold_min_turns";
		} else if (f.turnsSinceLastFailure < sd.no_failures_in_last_turns) {
			target = cur;
			rule = "hold_recent_failure";
		} else if (advice.confidence < sd.min_engine_confidence && !slow) {
			target = cur;
			rule = "hold_low_confidence";
		} else {
			rule = advice.confidence < sd.min_engine_confidence && slow ? "step_down_latency" : "step_down";
		}
	}

	// 4. Move at most one tier per decision.
	if (rank(target) > rank(cur) + 1) target = up(cur);
	if (rank(target) < rank(cur) - 1) target = down(cur);

	// 5. Cost ceiling: no more stepping up once the task has spent most of its budget.
	if (rank(target) > rank(cur) && a.taskSpendUsd >= policy.cost_ceiling_usd_per_task * policy.ceiling_warning_fraction) {
		notes.push(`task spend $${a.taskSpendUsd.toFixed(3)} is near the $${policy.cost_ceiling_usd_per_task} ceiling`);
		target = cur;
		rule = "cost_ceiling_hold";
		steppedUpForFailure = false;
	}

	// 6. Sensitive-path floor. Nothing after this may lower the tier.
	const [ft, floorRaised] = applyFloor(target);
	if (floorRaised) rule = "floor_sensitive_path";
	target = ft;

	// 8 (decided before 7, because effort changes are priced in 7).
	let effort: Effort = advice.effort;
	const sameModel = target === cur;
	const curState = a.cacheStates[model(cur)];
	if (
		policy.no_switch.effort_change_only_when_cold &&
		sameModel &&
		a.currentEffort != null &&
		effort !== a.currentEffort
	) {
		const est0 = estimate({
			current: policy.tiers[cur],
			target: policy.tiers[cur],
			currentState: curState,
			targetState: curState,
			features: f,
			nowMs: a.nowMs,
			effortChange: false,
		});
		if (est0.stayCacheWarm) {
			notes.push(`effort_held_cache_warm: kept ${a.currentEffort}, engine wanted ${effort}`);
			effort = a.currentEffort;
		}
	}
	const effortChange = a.currentEffort != null && effort !== a.currentEffort;

	// 7. Switch-cost check.
	let est = estimate({
		current: policy.tiers[cur],
		target: policy.tiers[target],
		currentState: curState,
		targetState: a.cacheStates[model(target)],
		features: f,
		nowMs: a.nowMs,
		effortChange,
	});
	const exempt = floorRaised || (steppedUpForFailure && policy.step_up.ignore_switch_cost);
	if (target !== cur && !exempt && est.stayCacheWarm && est.paybackCalls > policy.no_switch.payback_horizon_calls) {
		notes.push(
			`switch to ${target} would cost $${est.extraSwitchUsd} more now and pay back after ${est.paybackCalls} calls (limit ${policy.no_switch.payback_horizon_calls})`,
		);
		target = cur;
		rule = "no_switch_cache_warm";
		if (a.currentEffort) effort = a.currentEffort;
		est = estimate({
			current: policy.tiers[cur],
			target: policy.tiers[cur],
			currentState: curState,
			targetState: curState,
			features: f,
			nowMs: a.nowMs,
			effortChange: false,
		});
	}
	if (target === cur && rule === "engine_advice") rule = "stay";

	return mk(target, model(target), effort, rule, notes, est, a);
}

function mk(
	tier: Tier,
	model: string,
	effort: Effort,
	rule: string,
	notes: string[],
	est: Decision["estimate"],
	a: DecideArgs,
): Decision {
	const curModel = a.currentTier ? a.policy.tiers[a.currentTier].model : null;
	return {
		tier,
		model,
		effort,
		switched: curModel != null && curModel !== model,
		effortChanged: a.currentEffort != null && a.currentEffort !== effort,
		rule,
		notes,
		estimate: est,
	};
}
