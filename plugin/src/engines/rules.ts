// Rules engine: no LLM. Advice from the task text and from signals in the run.

import type { DecisionEngine, EngineAdvice, EngineInput, Tier } from "../types.ts";
import { TIER_ORDER } from "../types.ts";

const HARD = /\b(race|concurren|deadlock|thread|async|refactor|architect|migration|performance|memory leak|flaky|security|regression|parser|recursion)/i;
const EASY = /\b(typo|readme|docs?|documentation|rename|comment|spelling|bump version)\b/i;

const up = (t: Tier): Tier => TIER_ORDER[Math.min(TIER_ORDER.indexOf(t) + 1, 2)];
const down = (t: Tier): Tier => TIER_ORDER[Math.max(TIER_ORDER.indexOf(t) - 1, 0)];

export function startTier(text: string): { tier: Tier; why: string } {
	let score = 0;
	const why: string[] = [];
	if (text.length > 1500) {
		score++;
		why.push("long task");
	}
	if (HARD.test(text)) {
		score++;
		why.push(`hard keyword "${text.match(HARD)![0]}"`);
	}
	const files = new Set(text.match(/[\w./-]+\.(py|ts|js|go|rs|java|rb|c|cpp|h)\b/g) ?? []);
	if (files.size > 3) {
		score++;
		why.push(`${files.size} files named`);
	}
	if (score >= 2) return { tier: "frontier", why: why.join(", ") };
	if (score === 0 && text.length < 400 && EASY.test(text)) return { tier: "cheap", why: "short task about docs or naming" };
	return { tier: "mid", why: why.length ? why.join(", ") : "ordinary task" };
}

export const rulesEngine: DecisionEngine = {
	name: "rules",
	usesLLM: false,
	async suggest({ features: f, currentTier, level }: EngineInput): Promise<EngineAdvice> {
		if (currentTier == null || level === "subtask") {
			const s = startTier(f.taskText);
			return { tier: s.tier, effort: "medium", confidence: 0.6, reason: s.why };
		}
		const failing = f.failedCommandsLast3Turns > 0 || (f.failingTests ?? 0) > 0 || f.sameFileEdits >= 3;
		if (failing && f.turnsSinceLastFailure === 0) {
			return {
				tier: up(currentTier),
				effort: currentTier === "frontier" ? "high" : "medium",
				confidence: 0.75,
				reason: "the run is failing",
			};
		}
		if (f.testsPassing && f.turnsSinceLastFailure >= 3) {
			return { tier: down(currentTier), effort: "medium", confidence: 0.7, reason: "tests pass and nothing failed for 3 turns" };
		}
		return { tier: currentTier, effort: "medium", confidence: 0.5, reason: "no new signal" };
	},
};
