// Shared types. Nothing here depends on Pi, so policy, engines and the cost model
// can be unit-tested without a running agent.

export type Tier = "cheap" | "mid" | "frontier";
export const TIER_ORDER: Tier[] = ["cheap", "mid", "frontier"];
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Price {
	input: number;
	cache_write: number;
	cache_read: number;
	output: number;
}

export interface TierConfig {
	model: string; // "provider/id"
	price: Price;
	cache_lifetime_s: number;
}

export interface Policy {
	version: string;
	tiers: Record<Tier, TierConfig>;
	pinned_model: string;
	start_tier: Tier;
	cost_ceiling_usd_per_task: number;
	ceiling_warning_fraction: number;
	latency_target_s: number;
	sensitive_paths: string[];
	sensitive_min_tier: Tier;
	step_up: {
		failed_commands_in_last_3_turns: number;
		failing_tests_not_improving_turns: number;
		same_file_edits: number;
		turns_without_progress: number;
		ignore_switch_cost: boolean;
	};
	step_down: {
		min_turns_on_current_tier: number;
		no_failures_in_last_turns: number;
		min_engine_confidence: number;
	};
	no_switch: {
		payback_horizon_calls: number;
		effort_change_only_when_cold: boolean;
	};
	subtask: { default_tier: Tier };
}

/** Facts about the session, computed from the transcript. Input to engines and policy. */
export interface SessionFeatures {
	turn: number;
	taskText: string;
	taskPaths: string[];
	touchedPaths: string[];
	failedCommandsLast3Turns: number;
	turnsSinceLastFailure: number;
	failingTests: number | null;
	failingTestsNotImprovingTurns: number;
	sameFileEdits: number;
	turnsWithoutProgress: number;
	testsPassing: boolean;
	/** Prompt tokens the next call will send (estimate). */
	prefixTokens: number;
	/** Average output tokens per call so far. */
	avgOutputTokens: number;
}

export interface EngineAdvice {
	tier: Tier;
	effort: Effort;
	confidence: number;
	reason: string;
}

/** Everything the decision engine is allowed to see. */
export interface EngineInput {
	features: SessionFeatures;
	currentTier: Tier | null;
	level: "call" | "subtask";
}

export interface DecisionEngine {
	name: string;
	usesLLM: boolean;
	suggest(input: EngineInput): Promise<EngineAdvice>;
}

export interface CacheState {
	/** ms timestamp of the last call to this model, or null. */
	lastCallMs: number | null;
	/** A compaction happened after that call. */
	compactedSince: boolean;
	/** Effort used on that call. */
	lastEffort: Effort | null;
	/** Prompt tokens sent on that call (the prefix this model has cached). */
	prefixTokensAtLastCall: number | null;
}

export interface CostEstimate {
	stayUsd: number;
	switchUsd: number;
	stayCacheWarm: boolean;
	targetCacheWarm: boolean;
	/** Extra cost of switching now, vs staying, on the next call. Negative = switch is cheaper. */
	extraSwitchUsd: number;
	/** Saving per later call once the switch is done (warm on both sides). */
	savingPerLaterCallUsd: number;
	/** Calls needed to pay the switch back; Infinity if never. 0 if it pays immediately. */
	paybackCalls: number;
}

export interface Decision {
	tier: Tier;
	model: string;
	effort: Effort;
	switched: boolean;
	effortChanged: boolean;
	rule: string;
	notes: string[];
	estimate: CostEstimate | null;
}
