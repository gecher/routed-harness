// Second routing level: a sub-task runs in a fresh Pi process with a written spec
// instead of the parent's history. This is the one place the plugin assembles context.
// The child starts with a cold cache whichever model it uses, so any switch here is
// priced as a cache write of the spec only.

import { spawn } from "node:child_process";

export interface SubtaskSpec {
	goal: string;
	known: string; // what the parent already found: files, causes ruled out, commands that work
	constraints?: string; // what must not change
	done_when: string; // how the child knows it is finished
	files?: string[];
}

export function specText(s: SubtaskSpec): string {
	return [
		"You are doing one sub-task for a parent agent. You do not see its conversation; everything you need is here.",
		`## Goal\n${s.goal}`,
		`## What is already known\n${s.known}`,
		s.files?.length ? `## Files involved\n${s.files.map((f) => `- ${f}`).join("\n")}` : "",
		s.constraints ? `## Constraints\n${s.constraints}` : "",
		`## Done when\n${s.done_when}`,
		"## Report back\nEnd with a short summary: what you changed (files), what you verified (commands and results), and anything left open.",
	]
		.filter(Boolean)
		.join("\n\n");
}

export interface ChildUsage {
	model: string;
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	costPi: number;
	calls: number;
	ms: number;
}

export interface ChildResult {
	text: string;
	exitCode: number | null;
	usage: ChildUsage;
	error?: string;
}

/** Run `pi --mode json -p --no-session --model <m> --thinking <e> <spec>` in cwd. */
export function runChild(
	piCommand: { command: string; args: string[] },
	model: string,
	effort: string,
	spec: string,
	cwd: string,
	signal?: AbortSignal,
): Promise<ChildResult> {
	const args = [...piCommand.args, "--mode", "json", "-p", "--no-session", "--model", model, "--thinking", effort, spec];
	const started = Date.now();
	return new Promise((resolve) => {
		const usage: ChildUsage = { model, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costPi: 0, calls: 0, ms: 0 };
		let lastText = "";
		let buf = "";
		let stderr = "";
		const proc = spawn(piCommand.command, args, {
			cwd,
			env: { ...process.env, ROUTER_CHILD: "1" },
			stdio: ["ignore", "pipe", "pipe"],
			signal,
		});
		proc.stdout.on("data", (d: Buffer) => {
			buf += d.toString();
			let nl: number;
			while ((nl = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				try {
					const ev = JSON.parse(line);
					if (ev.type === "message_end" && ev.message?.role === "assistant") {
						const u = ev.message.usage ?? {};
						usage.input += u.input ?? 0;
						usage.cacheRead += u.cacheRead ?? 0;
						usage.cacheWrite += u.cacheWrite ?? 0;
						usage.output += u.output ?? 0;
						usage.costPi += u.cost?.total ?? 0;
						usage.calls++;
						const t = (ev.message.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("\n");
						if (t) lastText = t;
					}
				} catch {
					// not a JSON line; ignore
				}
			}
		});
		proc.stderr.on("data", (d: Buffer) => {
			stderr += d.toString();
		});
		const done = (code: number | null, error?: string) => {
			usage.ms = Date.now() - started;
			resolve({ text: lastText || "(sub-task produced no text)", exitCode: code, usage, error });
		};
		proc.on("error", (e) => done(null, e.message));
		proc.on("close", (code) => done(code, code ? stderr.slice(-500) : undefined));
	});
}
