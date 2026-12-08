// copperline-router: a Pi extension that routes each LLM call and each sub-task to a
// model tier and reasoning effort. Select the virtual model `copperline/auto`.
//
//   /route        explain the last 5 decisions in plain words
//   /route off    pin the session to policy.pinned_model; routing stops
//   /route on     go back to copperline/auto
//
// Environment:
//   ROUTER_POLICY      path to policy.yaml   (default: ../../policy.yaml next to this file)
//   ROUTER_ENGINE      rules | llm           (default: rules)
//   ROUTER_TRACE_DIR   where JSONL records go (default: <cwd>/.pi/router-traces)
//   ROUTER_CHILD=1     set for sub-task processes; disables routing hooks there

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { cacheWarm } from "./cost.ts";
import { makeLlmEngine } from "./engines/llm.ts";
import { rulesEngine } from "./engines/rules.ts";
import { computeFeatures, type Msg, pathsIn } from "./features.ts";
import { decide, loadPolicy, tierOfModel } from "./policy.ts";
import { runChild, specText, type SubtaskSpec } from "./subtask.ts";
import {
	type DecisionRecord,
	explain,
	priceUsage,
	receipt,
	receiptText,
	type ReportedUsage,
	switchLosses,
	TraceWriter,
} from "./trace.ts";
import type { CacheState, DecisionEngine, Effort, Policy, Tier } from "./types.ts";
import { TIER_ORDER } from "./types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROVIDER = "copperline";
const ID = "auto";

interface RouterState {
	tier: Tier;
	effort: Effort;
	sinceTurn: number; // turn at which this tier started
}

export default function (pi: ExtensionAPI) {
	if (process.env.ROUTER_CHILD === "1") return;

	const policyPath = process.env.ROUTER_POLICY ?? join(HERE, "..", "..", "policy.yaml");
	const policy: Policy = loadPolicy(policyPath);

	let ctxRef: ExtensionContext | null = null;
	const llmComplete = async (system: string, user: string): Promise<string> => {
		if (!ctxRef) throw new Error("no context");
		const [prov, id] = split(policy.tiers.cheap.model);
		const model = ctxRef.modelRegistry.find(prov, id);
		if (!model) throw new Error(`engine model ${policy.tiers.cheap.model} not found`);
		const msg = await ctxRef.modelRegistry.complete(model, {
			systemPrompt: system,
			messages: [{ role: "user", content: user, timestamp: Date.now() }],
		} as never);
		engineSpendUsd += (msg as { usage?: { cost?: { total?: number } } }).usage?.cost?.total ?? 0;
		return ((msg as { content: { type: string; text?: string }[] }).content ?? [])
			.filter((b) => b.type === "text")
			.map((b) => b.text)
			.join("");
	};
	const engines: Record<string, DecisionEngine> = { rules: rulesEngine, llm: makeLlmEngine(llmComplete) };
	const engineName = process.env.ROUTER_ENGINE ?? "rules";
	const engine = engines[engineName];
	if (!engine) throw new Error(`ROUTER_ENGINE must be one of ${Object.keys(engines).join(", ")}`);

	// Per-session runtime state.
	let trace: TraceWriter | null = null;
	let session = "unknown";
	let seq = 0;
	let routingOff = false;
	let lastCompactionMs = 0;
	let lastWarmMs = 0;
	let engineSpendUsd = 0;
	let pending: { rec: DecisionRecord; startedMs: number } | null = null;
	const records: DecisionRecord[] = [];
	const calls: { model: string; usage: ReportedUsage; ms: number }[] = [];
	const latencies: number[] = [];

	const tierCfg = (model: string) => {
		const t = tierOfModel(policy, model);
		return t ? policy.tiers[t] : undefined;
	};

	function ensureTrace(ctx: ExtensionContext) {
		ctxRef = ctx;
		const sid = ctx.sessionManager.getSessionId?.() ?? "unknown";
		if (!trace || sid !== session) {
			session = sid;
			const dir = process.env.ROUTER_TRACE_DIR ?? join(ctx.cwd, ".pi", "router-traces");
			trace = new TraceWriter(dir, session);
			trace.write({
				type: "session_start",
				ts: new Date().toISOString(),
				session,
				plugin: "copperline-router",
				plugin_version: "0.1.0",
				policy_version: policy.version,
				engine: engine.name,
				pi_version: process.env.PI_VERSION ?? null,
				harbor_run: process.env.HARBOR_TRIAL_NAME ?? null,
			});
		}
	}

	/** Cache state per physical model, read from the transcript (not per session). */
	function cacheStates(messages: readonly Msg[]): Record<string, CacheState> {
		const out: Record<string, CacheState> = {};
		for (const m of messages) {
			if (m.role !== "assistant") continue;
			const a = m as Extract<Msg, { role: "assistant" }> & { thinkingLevel?: Effort };
			if (!a.provider || !a.model) continue;
			const key = `${a.provider}/${a.model}`;
			const u = a.usage;
			out[key] = {
				lastCallMs: a.timestamp ?? null,
				compactedSince: false,
				lastEffort: a.thinkingLevel ?? null,
				prefixTokensAtLastCall: u ? u.input + u.cacheRead + u.cacheWrite + u.output : null,
			};
		}
		// Most recent model: Pi's idle cache warming may have refreshed it.
		const latest = Object.entries(out).sort((x, y) => (y[1].lastCallMs ?? 0) - (x[1].lastCallMs ?? 0))[0];
		if (latest && lastWarmMs > (latest[1].lastCallMs ?? 0)) latest[1].lastCallMs = lastWarmMs;
		for (const s of Object.values(out)) if (s.lastCallMs != null && lastCompactionMs > s.lastCallMs) s.compactedSince = true;
		return out;
	}

	function physical(ctx: ExtensionContext, model: string) {
		const [prov, id] = split(model);
		const m = ctx.modelRegistry.find(prov, id);
		if (!m) throw new Error(`copperline-router: model ${model} is not in Pi's catalog`);
		return m;
	}

	function medianLatency(): number | null {
		const last = latencies.slice(-5).sort((a, b) => a - b);
		return last.length ? last[Math.floor(last.length / 2)] : null;
	}

	pi.registerVirtualModel<RouterState>({
		provider: PROVIDER,
		id: ID,
		name: "Copperline router",
		thinkingLevels: ["low", "medium", "high"],
		async route(request: ModelRouteRequest<RouterState>, ctx: ExtensionContext): Promise<ModelRoute<RouterState>> {
			ensureTrace(ctx);
			// Background requests (compaction summaries): cheapest tier, no decision record.
			if (request.reason === "direct") {
				return { model: physical(ctx, policy.tiers.cheap.model), thinkingLevel: "low" };
			}
			const messages = request.messages as unknown as Msg[];
			const features = computeFeatures(messages);
			const prev = request.previous;
			const prevModel = prev ? `${prev.model.provider}/${prev.model.id}` : null;
			const currentTier = prevModel ? tierOfModel(policy, prevModel) : null;
			const currentEffort = (prev?.thinkingLevel as Effort | undefined) ?? request.state?.effort ?? null;
			const turnsOnTier = request.state && currentTier === request.state.tier ? features.turn - request.state.sinceTurn : 0;

			// A retry stays on the model that failed, unless the context overflowed.
			if (request.reason === "retry" && request.failed && !/overflow|context/i.test(request.failed.message.errorMessage ?? "")) {
				const failedModel = `${request.failed.model.provider}/${request.failed.model.id}`;
				const rec = baseRecord("retry_same_model", features, currentTier, failedModel, currentEffort, {
					tier: tierOfModel(policy, failedModel) ?? "mid",
					effort: (request.failed.thinkingLevel as Effort) ?? "medium",
					confidence: 1,
					reason: "retry",
				});
				pending = { rec, startedMs: Date.now() };
				return { model: request.failed.model, thinkingLevel: request.failed.thinkingLevel ?? "medium" };
			}

			const engineInput = { features, currentTier, level: "call" as const };
			const advice = await engine.suggest(engineInput);
			const states = cacheStates(messages);
			const taskSpend = calls.reduce((s, c) => s + c.usage.costUsdPolicy, 0) + engineSpendUsd;
			const d = decide({
				policy,
				advice,
				features,
				level: "call",
				currentTier,
				currentEffort,
				cacheStates: states,
				nowMs: Date.now(),
				taskSpendUsd: taskSpend,
				medianLatencyS: medianLatency(),
				turnsOnCurrentTier: turnsOnTier,
				routingOff,
			});
			const warm = prevModel ? cacheWarm(policy.tiers[currentTier ?? "mid"], states[prevModel], Date.now()) : false;
			const rec: DecisionRecord = {
				...baseRecord(d.rule, features, currentTier, prevModel, currentEffort, advice),
				reason: request.reason,
				notes: d.notes,
				to: { model: d.model, effort: d.effort },
				switched: d.switched,
				effort_changed: d.effortChanged,
				estimate: d.estimate,
				switch_loses: switchLosses(prevModel, d.model, d.effortChanged, warm),
			};
			pending = { rec, startedMs: Date.now() };
			const newState: RouterState | undefined =
				!request.state || request.state.tier !== d.tier || request.state.effort !== d.effort
					? { tier: d.tier, effort: d.effort, sinceTurn: request.state?.tier === d.tier ? request.state.sinceTurn : features.turn }
					: undefined;
			return { model: physical(ctx, d.model), thinkingLevel: d.effort, state: newState };
		},
	});

	function baseRecord(
		rule: string,
		features: ReturnType<typeof computeFeatures>,
		currentTier: Tier | null,
		fromModel: string | null,
		fromEffort: Effort | null,
		advice: DecisionRecord["engine"]["output"],
	): DecisionRecord {
		const { taskText, ...rest } = features;
		return {
			type: "decision",
			ts: new Date().toISOString(),
			session,
			seq: ++seq,
			level: "call",
			reason: "retry",
			policy_version: policy.version,
			engine: { name: engine.name, input: { ...rest, currentTier }, output: advice },
			rule,
			notes: [],
			from: { model: fromModel, effort: fromEffort },
			to: { model: fromModel ?? "", effort: fromEffort ?? "medium" },
			switched: false,
			effort_changed: false,
			estimate: null,
			switch_loses: [],
			reported: null,
			outcome: null,
		};
	}

	// After each call: attach what the provider actually reported.
	pi.on("message_end", async (event, ctx) => {
		const m = event.message as { role: string; provider?: string; model?: string; usage?: Msg extends never ? never : any };
		if (m.role !== "assistant" || !pending) return;
		ensureTrace(ctx);
		const model = `${m.provider}/${m.model}`;
		const u = m.usage ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: { total: 0 } };
		const latencyS = (Date.now() - pending.startedMs) / 1000;
		const usage: ReportedUsage = {
			input: u.input,
			cacheRead: u.cacheRead,
			cacheWrite: u.cacheWrite,
			output: u.output,
			costUsdPi: u.cost?.total ?? 0,
			costUsdPolicy: priceUsage(tierCfg(model), u),
			latencyS,
		};
		pending.rec.reported = usage;
		const sm = event.message as { stopReason?: string; errorMessage?: string };
		if (sm.stopReason === "error") pending.rec.notes.push(`call failed: ${(sm.errorMessage ?? "").slice(0, 200)}`);
		else if (pending.rec.to.model !== model) pending.rec.notes.push(`provider answered as ${model}`);
		trace!.write(pending.rec);
		records.push(pending.rec);
		calls.push({ model, usage, ms: Date.now() });
		latencies.push(latencyS);
		pending = null;
	});

	pi.on("session_compact", async (event, ctx) => {
		ensureTrace(ctx);
		lastCompactionMs = Date.now();
		trace!.write({
			type: "compaction",
			ts: new Date().toISOString(),
			session,
			reason: (event as { reason?: string }).reason ?? null,
			note: "treated as a cache reset: every model's cached prefix is marked cold",
		});
	});

	pi.on("cache_warming_decision", async (event) => {
		if ((event as { action?: string }).action === "warm") lastWarmMs = Date.now();
	});

	pi.on("agent_settled", async (_event, ctx) => {
		if (!trace || calls.length === 0) return;
		const r = receipt(session, policy, calls, records.filter((x) => x.switched).length, tierCfg);
		trace.write({ ...r, engine_spend_usd: Math.round(engineSpendUsd * 1e6) / 1e6, ts: new Date().toISOString() });
		if (ctx.hasUI) ctx.ui.notify(receiptText(r), "info");
		else process.stderr.write(`${receiptText(r)}\n`);
	});

	pi.registerCommand("route", {
		description: "Explain recent routing decisions; '/route off' pins one model, '/route on' resumes routing",
		getArgumentCompletions: (prefix: string) =>
			["off", "on"].filter((x) => x.startsWith(prefix)).map((x) => ({ value: x, label: x })),
		handler: async (args, ctx) => {
			ensureTrace(ctx);
			const arg = (args ?? "").trim();
			if (arg === "off") {
				routingOff = true;
				const ok = await pi.setModel(physical(ctx, policy.pinned_model));
				trace!.write({ type: "routing_off", ts: new Date().toISOString(), session, pinned: policy.pinned_model, ok });
				ctx.ui.notify(ok ? `Routing off. Pinned to ${policy.pinned_model}.` : `Could not pin ${policy.pinned_model}: no credentials`, ok ? "info" : "error");
				return;
			}
			if (arg === "on") {
				routingOff = false;
				const v = ctx.modelRegistry.find(PROVIDER, ID);
				const ok = v ? await pi.setModel(v) : false;
				trace!.write({ type: "routing_on", ts: new Date().toISOString(), session, ok });
				ctx.ui.notify(ok ? "Routing on (copperline/auto)." : "Could not select copperline/auto", ok ? "info" : "error");
				return;
			}
			const last = records.slice(-5);
			const text = last.length
				? last.map(explain).join("\n")
				: routingOff
					? `Routing is off; pinned to ${policy.pinned_model}.`
					: "No routing decisions yet. Select the model copperline/auto to use the router.";
			ctx.ui.notify(`Policy ${policy.version}, engine ${engine.name}.\n${text}`, "info");
		},
	});

	pi.registerTool({
		name: "delegate",
		label: "Delegate sub-task",
		description:
			"Hand a self-contained sub-task to a fresh agent with its own context. Write a full spec: the child does not see this conversation. Use it for focused work such as writing tests for a function, or reproducing a bug, where you can state what is known and when it is done.",
		parameters: {
			type: "object",
			properties: {
				goal: { type: "string", description: "What the sub-task must achieve" },
				known: { type: "string", description: "What you already know: relevant files, findings, causes ruled out, commands that work" },
				constraints: { type: "string", description: "What must not change" },
				done_when: { type: "string", description: "How the child knows it is finished, e.g. a test command that must pass" },
				files: { type: "array", items: { type: "string" }, description: "Files involved" },
			},
			required: ["goal", "known", "done_when"],
		} as never,
		async execute(_id, params: SubtaskSpec, signal, _onUpdate, ctx) {
			ensureTrace(ctx);
			const spec = specText(params);
			const parentFeatures = computeFeatures((ctx.sessionManager.buildSessionProjection?.()?.messages ?? []) as Msg[]);
			const features = {
				...computeFeatures([{ role: "user", content: spec }] as Msg[]),
				taskPaths: [...pathsIn(spec), ...(params.files ?? [])],
				touchedPaths: parentFeatures.touchedPaths,
			};
			const advice = await engine.suggest({ features, currentTier: null, level: "subtask" });
			const d = decide({
				policy,
				advice,
				features,
				level: "subtask",
				currentTier: null,
				currentEffort: null,
				cacheStates: {},
				nowMs: Date.now(),
				taskSpendUsd: 0,
				medianLatencyS: null,
				turnsOnCurrentTier: 0,
				routingOff,
			});
			const rec: DecisionRecord = {
				...baseRecord(d.rule, features, null, null, null, advice),
				level: "subtask",
				reason: "subtask",
				notes: [...d.notes, `spec ${spec.length} chars; child starts with an empty context and a cold cache`],
				to: { model: d.model, effort: d.effort },
				switch_loses: ["the parent's full history (the child gets only the written spec)"],
			};
			const piCmd = { command: process.execPath, args: [process.argv[1]] };
			const res = await runChild(piCmd, d.model, d.effort, spec, ctx.cwd, signal);
			const u = res.usage;
			rec.reported = {
				input: u.input,
				cacheRead: u.cacheRead,
				cacheWrite: u.cacheWrite,
				output: u.output,
				costUsdPi: u.costPi,
				costUsdPolicy: priceUsage(tierCfg(d.model), u),
				latencyS: u.ms / 1000,
			};
			rec.notes.push(`child made ${u.calls} calls, exit code ${res.exitCode}`);
			trace!.write(rec);
			records.push(rec);
			calls.push({ model: d.model, usage: rec.reported, ms: Date.now() });
			return {
				content: [{ type: "text", text: res.error ? `Sub-task failed: ${res.error}\n${res.text}` : res.text }],
				details: { model: d.model, effort: d.effort, calls: u.calls, costUsd: rec.reported.costUsdPolicy },
			};
		},
	});
}

function split(model: string): [string, string] {
	const i = model.indexOf("/");
	return [model.slice(0, i), model.slice(i + 1)];
}
