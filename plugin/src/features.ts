// Session features, computed from the transcript Pi passes to route().
// Only reads messages; never changes them.

import type { SessionFeatures } from "./types.ts";

// Minimal shapes of pi-ai messages, so this file needs no Pi import.
type Block = { type: string; text?: string; name?: string; arguments?: Record<string, unknown> };
export type Msg =
	| { role: "system"; content: string | Block[] }
	| { role: "user"; content: string | Block[] }
	| {
			role: "assistant";
			content: Block[];
			provider?: string;
			model?: string;
			timestamp?: number;
			usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: { total: number } };
	  }
	| { role: "toolResult"; toolName: string; isError: boolean; content: Block[] }
	| { role: string; content?: unknown };

const EDIT_TOOLS = new Set(["edit", "write"]);
const PATH_RE = /(?:^|[\s`'"(])((?:[\w.-]+\/)+[\w.-]+\.\w{1,5}|[\w-]+\.(?:py|ts|js|go|rs|java|rb|toml|cfg|yaml|yml|json))\b/g;

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((b: Block) => (b.type === "text" ? (b.text ?? "") : "")).join("\n");
}

function approxTokens(m: Msg): number {
	let chars = 0;
	const c = (m as { content?: unknown }).content;
	if (typeof c === "string") chars = c.length;
	else if (Array.isArray(c)) for (const b of c as Block[]) chars += (b.text?.length ?? 0) + (b.arguments ? JSON.stringify(b.arguments).length : 0);
	return Math.ceil(chars / 4);
}

export function pathsIn(text: string): string[] {
	return [...new Set([...text.matchAll(PATH_RE)].map((m) => m[1]))];
}

interface TestCount {
	failed: number;
	passed: number;
}

export function parseTests(out: string): TestCount | null {
	// pytest: "== 3 failed, 10 passed in 1.2s ==" ; jest: "Tests: 2 failed, 5 passed"
	const failed = out.match(/(\d+) (?:failed|failing)/);
	const passed = out.match(/(\d+) passed/);
	const errors = out.match(/(\d+) errors?\b/);
	if (!failed && !passed) return null;
	return {
		failed: (failed ? Number(failed[1]) : 0) + (errors ? Number(errors[1]) : 0),
		passed: passed ? Number(passed[1]) : 0,
	};
}

function commandFailed(r: { isError: boolean; content: Block[] }): boolean {
	if (r.isError) return true;
	return /(exit(?:ed)? (?:with )?code|exit status) [1-9]/i.test(textOf(r.content));
}

interface Turn {
	failedCommands: number;
	tests: TestCount | null;
	editPaths: string[];
	editOk: boolean;
}

export function computeFeatures(messages: readonly Msg[]): SessionFeatures {
	const firstUser = messages.find((m) => m.role === "user");
	const taskText = firstUser ? textOf((firstUser as { content: unknown }).content) : "";

	const turns: Turn[] = [];
	const editSeq: string[] = [];
	let lastAssistantIdx = -1;
	const outputs: number[] = [];
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i];
		if (m.role === "assistant") {
			lastAssistantIdx = i;
			const a = m as Extract<Msg, { role: "assistant" }>;
			if (a.usage) outputs.push(a.usage.output);
			const editPaths: string[] = [];
			for (const b of a.content ?? []) {
				if (b.type === "toolCall" && EDIT_TOOLS.has(b.name ?? "")) {
					const p = String(b.arguments?.path ?? b.arguments?.file_path ?? "");
					if (p) {
						editPaths.push(p);
						editSeq.push(p);
					}
				}
			}
			turns.push({ failedCommands: 0, tests: null, editPaths, editOk: false });
		} else if (m.role === "toolResult" && turns.length) {
			const r = m as Extract<Msg, { role: "toolResult" }>;
			const t = turns[turns.length - 1];
			if (r.toolName === "bash") {
				if (commandFailed(r)) t.failedCommands++;
				const tc = parseTests(textOf(r.content));
				if (tc) t.tests = tc;
			}
			if (EDIT_TOOLS.has(r.toolName) && !r.isError) t.editOk = true;
		}
	}

	const n = turns.length;
	const last3 = turns.slice(-3);
	let latestTests: TestCount | null = null;
	let lastFailureTurn = -1;
	let lastProgressTurn = -1;
	let lastImproveTurn = -1;
	let prevFailed: number | null = null;
	turns.forEach((t, i) => {
		if (t.failedCommands > 0 || (t.tests && t.tests.failed > 0)) lastFailureTurn = i;
		if (t.editOk) lastProgressTurn = i;
		if (t.tests) {
			if (prevFailed == null || t.tests.failed < prevFailed) lastImproveTurn = i;
			if (t.tests.failed === 0 && t.tests.passed > 0) lastProgressTurn = i;
			if (prevFailed != null && t.tests.failed < prevFailed) lastProgressTurn = i;
			prevFailed = t.tests.failed;
			latestTests = t.tests;
		}
	});

	let same = 0;
	for (let i = editSeq.length - 1; i >= 0 && editSeq[i] === editSeq[editSeq.length - 1]; i--) same++;

	// Prompt size of the next call: last reported prompt + its output + whatever came after.
	let prefix = 0;
	if (lastAssistantIdx >= 0) {
		const a = messages[lastAssistantIdx] as Extract<Msg, { role: "assistant" }>;
		const u = a.usage;
		prefix = u ? u.input + u.cacheRead + u.cacheWrite + u.output : 0;
		for (let i = lastAssistantIdx + 1; i < messages.length; i++) prefix += approxTokens(messages[i]);
		if (!u) for (let i = 0; i <= lastAssistantIdx; i++) prefix += approxTokens(messages[i]);
	} else {
		for (const m of messages) prefix += approxTokens(m);
	}

	const lt = latestTests as TestCount | null;
	return {
		turn: n,
		taskText,
		taskPaths: pathsIn(taskText),
		touchedPaths: [...new Set(editSeq)],
		failedCommandsLast3Turns: last3.reduce((s, t) => s + t.failedCommands, 0),
		turnsSinceLastFailure: lastFailureTurn < 0 ? n : n - 1 - lastFailureTurn,
		failingTests: lt ? lt.failed : null,
		failingTestsNotImprovingTurns: lt && lt.failed > 0 ? n - 1 - lastImproveTurn : 0,
		sameFileEdits: same,
		turnsWithoutProgress: lastProgressTurn < 0 ? n : n - 1 - lastProgressTurn,
		testsPassing: !!lt && lt.failed === 0 && lt.passed > 0,
		prefixTokens: prefix,
		avgOutputTokens: outputs.length ? Math.round(outputs.reduce((s, x) => s + x, 0) / outputs.length) : 800,
	};
}
