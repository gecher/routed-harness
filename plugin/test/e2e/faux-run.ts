// End-to-end check inside real Pi (SDK), with Pi's scripted "faux" provider instead of
// real model APIs. Answers two questions with evidence:
//   1. Does the router's choice reach the very next LLM call? (route() runs per request)
//   2. Does pi.setModel() called during a running agent loop take effect at the next call?
// Run: npx tsx test/e2e/faux-run.ts
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionAPI,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import router from "../../src/index.ts";

const work = mkdtempSync(join(tmpdir(), "router-e2e-"));
const traceDir = join(work, "traces");
const policySrc = readFileSync(join(import.meta.dirname, "..", "..", "..", "policy.yaml"), "utf8")
	.replace("openai/gpt-6-luna", "faux/cheap")
	.replace("anthropic/claude-sonnet-5.5", "faux/mid")
	.replace(/anthropic\/claude-opus-5\.5/g, "faux/frontier");
writeFileSync(join(work, "policy.yaml"), policySrc);
process.env.ROUTER_POLICY = join(work, "policy.yaml");
process.env.ROUTER_TRACE_DIR = traceDir;

const cost = (i: number) => ({ input: i, output: i * 5, cacheRead: i / 20, cacheWrite: i * 1.25 });
const faux = fauxProvider({
	provider: "faux",
	models: [
		{ id: "cheap", reasoning: true, cost: cost(0.05), contextWindow: 200_000 },
		{ id: "mid", reasoning: true, cost: cost(2), contextWindow: 200_000 },
		{ id: "frontier", reasoning: true, cost: cost(4), contextWindow: 200_000 },
	],
});

const seen: string[] = [];
const step = (content: Parameters<typeof fauxAssistantMessage>[0], stop: "toolUse" | "stop") =>
	((_ctx: unknown, _opts: unknown, _st: unknown, model: { id: string }) => {
		seen.push(model.id);
		return fauxAssistantMessage(content, { stopReason: stop });
	}) as never;

async function run(name: string, extra: (pi: ExtensionAPI) => void, model: [string, string], script: unknown[]) {
	seen.length = 0;
	faux.setResponses(script as never);
	const loader = new DefaultResourceLoader({
		cwd: work,
		agentDir: join(work, "agent"),
		noExtensions: true,
		extensionFactories: [(pi: ExtensionAPI) => pi.registerProvider(faux.provider as never), router, extra],
	} as never);
	await loader.reload();
	const { session } = await createAgentSession({
		cwd: work,
		agentDir: join(work, "agent"),
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(work),
		settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } } as never),
		tools: ["bash"],
	} as never);
	await session.bindExtensions?.({} as never);
	await session.modelRuntime.setRuntimeApiKey("faux", "test-key-not-secret");
	const m = session.modelRuntime.getModel(model[0], model[1]);
	if (!m) throw new Error(`model ${model.join("/")} not found`);
	await session.setModel(m);
	await session.prompt("Fix the failing test in src/calc.py");
	for (const msg of session.messages as never as { role: string; errorMessage?: string; model?: string }[]) if (msg.role === "assistant" && msg.errorMessage) console.log("  error:", msg.model, msg.errorMessage);
	session.dispose();
	console.log(`\n[${name}] models per call: ${seen.join(" -> ")}`);
	return [...seen];
}

const fail = (cmd: string) => step(fauxToolCall("bash", { command: cmd }), "toolUse");

// 1. Router: two failed commands should step up from mid to frontier at the next call.
const routed = await run("router", () => {}, ["copperline", "auto"], [
	fail("echo 'Error: boom'; exit 1"),
	fail("echo 'Error: boom'; exit 1"),
	fail("echo '== 1 failed, 2 passed =='; exit 1"),
	step(fauxText("done"), "stop"),
]);

// 2. pi.setModel during a run: switch after the first tool result, check the next call.
let switched = false;
const pinned = await run(
	"setModel mid-run",
	(pi) => {
		pi.on("tool_result", async (_e, ctx) => {
			if (switched) return;
			switched = true;
			const target = ctx.modelRegistry.find("faux", "cheap");
			const ok = await pi.setModel(target!);
			console.log(`  setModel(faux/cheap) during run returned ${ok}`);
		});
	},
	["faux", "frontier"],
	[fail("echo hi"), step(fauxText("second call"), "stop")],
);

const out = { routed, setModelMidRun: pinned, traceDir };
writeFileSync(join(import.meta.dirname, "faux-run.result.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log("\ntrace files in", traceDir);
