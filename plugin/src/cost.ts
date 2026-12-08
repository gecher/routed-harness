// Switch-cost model. Prices are USD per million tokens.
//
// Next-call input cost = cached tokens x cache_read + uncached tokens x cache_write.
// A model can only read its own cache, and only while the cache is alive: the last
// call to *that model* was less than cache_lifetime_s ago, and no compaction has
// changed the prefix since. A reasoning-effort change also rebuilds the cache
// (Anthropic and OpenAI prompt-caching docs), so it is priced like a cold cache.
// Uncached tokens are priced at the cache-write rate because Pi asks providers to
// cache the prefix on every call.

import type { CacheState, CostEstimate, SessionFeatures, TierConfig } from "./types.ts";

const M = 1_000_000;

export function cacheWarm(cfg: TierConfig, state: CacheState | undefined, nowMs: number): boolean {
	if (!state || state.lastCallMs == null || state.compactedSince) return false;
	return nowMs - state.lastCallMs < cfg.cache_lifetime_s * 1000;
}

/** Tokens of the current prefix that this model still has cached. */
function cachedTokens(cfg: TierConfig, state: CacheState | undefined, prefix: number, nowMs: number): number {
	if (!cacheWarm(cfg, state, nowMs)) return 0;
	return Math.min(state!.prefixTokensAtLastCall ?? 0, prefix);
}

export function nextCallUsd(cfg: TierConfig, prefix: number, cached: number, outputTokens: number): number {
	const uncached = Math.max(0, prefix - cached);
	return (cached * cfg.price.cache_read + uncached * cfg.price.cache_write + outputTokens * cfg.price.output) / M;
}

/** Cost of a later call once the cache is warm (whole prefix read from cache). */
export function warmCallUsd(cfg: TierConfig, prefix: number, outputTokens: number): number {
	return nextCallUsd(cfg, prefix, prefix, outputTokens);
}

export interface EstimateArgs {
	current: TierConfig;
	target: TierConfig;
	currentState: CacheState | undefined;
	targetState: CacheState | undefined;
	features: Pick<SessionFeatures, "prefixTokens" | "avgOutputTokens">;
	nowMs: number;
	/** The decision also changes reasoning effort on the model that will run. */
	effortChange: boolean;
}

export function estimate(a: EstimateArgs): CostEstimate {
	const prefix = a.features.prefixTokens;
	const out = a.features.avgOutputTokens;
	const sameModel = a.current.model === a.target.model;

	const stayWarm = cacheWarm(a.current, a.currentState, a.nowMs);
	const stayCached = cachedTokens(a.current, a.currentState, prefix, a.nowMs);
	// Staying with the same effort keeps the cache; staying with a new effort is a separate
	// decision and is priced through the "switch" side below.
	const stayUsd = nextCallUsd(a.current, prefix, stayCached, out);

	let targetWarm = cacheWarm(a.target, a.targetState, a.nowMs);
	let targetCached = cachedTokens(a.target, a.targetState, prefix, a.nowMs);
	if (a.effortChange) {
		targetWarm = false;
		targetCached = 0;
	}
	const switchUsd = sameModel && !a.effortChange ? stayUsd : nextCallUsd(a.target, prefix, targetCached, out);

	const extra = switchUsd - stayUsd;
	const saving = warmCallUsd(a.current, prefix, out) - warmCallUsd(a.target, prefix, out);
	let payback: number;
	if (extra <= 0) payback = 0;
	else if (saving <= 0) payback = Number.POSITIVE_INFINITY;
	else payback = Math.ceil(extra / saving);

	return {
		stayUsd: round(stayUsd),
		switchUsd: round(switchUsd),
		stayCacheWarm: stayWarm,
		targetCacheWarm: targetWarm,
		extraSwitchUsd: round(extra),
		savingPerLaterCallUsd: round(saving),
		paybackCalls: payback,
	};
}

function round(x: number): number {
	return Math.round(x * 1e6) / 1e6;
}
