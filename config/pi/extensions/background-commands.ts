import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const statusKey = "background-commands";

const rpc = "subagents:rpc:v1";
const refreshEvents = [
	`${rpc}:ready`,
	"subagent:jobs-changed",
	"subagent:async-started",
	"subagent:child-status",
	"subagent:async-complete",
	"subagent:process-terminal",
];

type FleetReply = {
	success?: boolean;
	data?: { fleet?: { totalActive?: number } };
};

function trackSubagents(pi: ExtensionAPI, onCount: (count: number) => void) {
	let refresh: (() => void) | undefined;
	let dispose: (() => void) | undefined;

	pi.on("session_start", (_event, ctx) => {
		dispose?.();
		if (!ctx.hasUI) return;

		let scheduled: ReturnType<typeof setTimeout> | undefined;
		let cancelRequest: (() => void) | undefined;
		let dirty = false;

		function scheduleRefresh() {
			dirty = true;
			if (scheduled !== undefined || cancelRequest) return;
			scheduled = setTimeout(readStatus, 250);
		}

		function readStatus() {
			scheduled = undefined;
			dirty = false;
			const requestId = randomUUID();
			const timeout = setTimeout(finish, 5000);
			const unsubscribe = pi.events.on(`${rpc}:reply:${requestId}`, (raw) => {
				const reply = raw as FleetReply | undefined;
				const count = reply?.success ? reply.data?.fleet?.totalActive : undefined;
				if (typeof count === "number") {
					onCount(count);
				}
				finish();
			});
			cancelRequest = () => {
				clearTimeout(timeout);
				unsubscribe();
				cancelRequest = undefined;
			};
			pi.events.emit(`${rpc}:request`, { version: 1, requestId, method: "status" });

			function finish() {
				cancelRequest?.();
				if (dirty) scheduleRefresh();
			}
		}

		const unsubscribe = refreshEvents.map((event) => pi.events.on(event, scheduleRefresh));
		refresh = scheduleRefresh;
		dispose = () => {
			refresh = undefined;
			clearTimeout(scheduled);
			cancelRequest?.();
			for (const off of unsubscribe) off();
				dispose = undefined;
		};
		scheduleRefresh();
	});

	pi.on("tool_execution_update", (event) => {
		if (event.toolName === "subagent") refresh?.();
	});
	pi.on("tool_execution_end", (event) => {
		if (event.toolName === "subagent") refresh?.();
	});
	pi.on("session_shutdown", () => dispose?.());
}

interface Job {
	pid: number;
	command: string;
	log: string;
}

function clean(text: string) {
	return stripTerminalSequences(text).replace(/\p{Cc}/gu, char => char === "\n" ? char : " ");
}

async function readTail(path: string) {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		const buffer = Buffer.alloc(Math.min(size, 16384));
		const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
		return clean(buffer.toString("utf8", 0, bytesRead).replace(/\r\n?/g, "\n")).trimEnd();
	} finally {
		await file.close();
	}
}

export default function (pi: ExtensionAPI) {
	let session: ExtensionContext | undefined;
	const jobs: Job[] = [];
	const onRemoval = new Set<(index: number) => void>();
	let active = 0;
	let arrowNavigation = false;
	type Tab = "jobs" | "subagents";
	let selected: Tab | undefined;

	function firstTab(): Tab | undefined {
		return jobs.length ? "jobs" : active ? "subagents" : undefined;
	}

	function updateStatus() {
		if (!session) return;
		if ((selected === "jobs" && !jobs.length) || (selected === "subagents" && !active)) selected = undefined;
		const { ui } = session;
		const labels: string[] = [];
		function add(tab: Tab, label: string) {
			labels.push(selected === tab ? ui.theme.fg("accent", `▶ ${label}`) : label);
		}
		if (jobs.length) add("jobs", `Jobs: ${jobs.length} running`);
		if (active) add("subagents", `Subagents: ${active} active`);
		const prefix = arrowNavigation && !selected ? "↓ " : "";
		const hint = selected ? (labels.length > 1 ? " · ← → switch · Enter open" : " · Enter open") : "";
		session.ui.setStatus(statusKey, labels.length ? prefix + labels.join("    ") + hint : undefined);
	}

	trackSubagents(pi, count => {
		active = count;
		updateStatus();
	});

	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		session = ctx;
		arrowNavigation = ctx.mode === "tui" && !ctx.ui.getEditorComponent();
		if (!arrowNavigation) return;
		class FooterEditor extends CustomEditor {
			override handleInput(data: string) {
				if (selected && isKeyRelease(data)) return;
				const tab = firstTab();
				const available = tab && !this.getText() && !this.isShowingAutocomplete();
				if (available && matchesKey(data, "down")) {
					selected ??= tab;
					updateStatus();
					return;
				}
				if (selected) {
					if (available && (matchesKey(data, "left") || matchesKey(data, "right"))) {
						if (jobs.length && active) selected = selected === "jobs" ? "subagents" : "jobs";
						updateStatus();
						return;
					}
					const target = selected;
					selected = undefined;
					updateStatus();
					if (available && matchesKey(data, "enter")) {
						if (target === "jobs") {
							void showJobs(ctx).catch(error => ctx.ui.notify(String(error), "error"));
						} else if (pi.getCommands().some(command => command.name === "subagents-fleet" && command.source === "extension")) {
							this.onSubmit?.("/subagents-fleet");
						} else {
							ctx.ui.notify("/subagents-fleet is not registered.", "warning");
						}
						return;
					}
					if (available && (matchesKey(data, "up") || matchesKey(data, "escape"))) return;
				}
				super.handleInput(data);
			}
		}
		ctx.ui.setEditorComponent((tui, theme, keys) => new FooterEditor(tui, theme, keys));
	});
	pi.on("session_shutdown", () => {
		jobs.length = 0;
		active = 0;
		selected = undefined;
		updateStatus();
		session = undefined;
	});

	pi.registerCommand("jobs", {
		description: "View background commands, follow their output or stop a process group",
		handler: (_args, ctx) => showJobs(ctx),
	});

	async function showJobs(ctx: ExtensionContext) {
		if (ctx.mode !== "tui") return ctx.ui.notify("/jobs requires the terminal UI.", "warning");
		if (!jobs.length) return ctx.ui.notify("No background commands running.", "info");

		await ctx.ui.custom<void>((tui, theme, keys, done) => {
			let index = jobs.length - 1;
			let output = "";
			let confirming = false;
			let message = "";
			let disposed = false;
			let reading = false;

			async function refresh() {
				if (reading) return;
				const job = jobs[index];
				if (!job) return;
				reading = true;
				const text = await readTail(job.log).catch(error => `Cannot read log: ${error.message}`);
				reading = false;
				if (disposed || job !== jobs[index]) return;
				output = text;
				tui.requestRender();
			}

			function removed(position: number) {
				if (!jobs.length) return done();
				if (position < index) index--;
				else if (position === index) {
					index = Math.min(index, jobs.length - 1);
					confirming = false;
					message = "";
					output = "";
					void refresh();
				}
				tui.requestRender();
			}

			onRemoval.add(removed);
			void refresh();
			const timer = setInterval(refresh, 750);
			return {
				dispose() {
					disposed = true;
					onRemoval.delete(removed);
					clearInterval(timer);
				},
				invalidate() {},
				render(width) {
					const job = jobs[index];
					if (!job) return [];
					const start = Math.max(0, Math.min(index - 2, jobs.length - 5));
					const rows = jobs.slice(start, start + 5).map(item => {
						const label = `${item.pid}  running  ${item.command}`;
						return item === job ? theme.fg("accent", "> " + label) : "  " + label;
					});
					const hint = confirming
						? theme.fg("warning", `Stop process group ${job.pid}? Enter yes · Esc cancel`)
						: "↑↓ select · s stop · Esc close";
					const height = Math.max(1, Math.min(16, tui.terminal.rows - rows.length - 7));
					const rule = theme.fg("dim", "─".repeat(width));
					return [
						rule,
						theme.bold(`Background commands  ${index + 1}/${jobs.length}`),
						...rows,
						theme.fg("dim", job.log),
						...wrapTextWithAnsi(output || "(no output)", Math.max(1, width)).slice(-height),
						message || hint,
						rule,
					].map(line => truncateToWidth(line, width));
				},
				handleInput(data) {
					const job = jobs[index];
					if (!job) return done();
					message = "";
					if (keys.matches(data, "tui.select.cancel")) {
						if (!confirming) return done();
						confirming = false;
					} else if (confirming) {
						if (!keys.matches(data, "tui.select.confirm")) return;
						confirming = false;
						try {
							process.kill(-job.pid, "SIGTERM");
							message = "SIGTERM sent · Esc close";
						} catch (error) {
							message = theme.fg("error", String(error));
						}
					} else if (data === "s") {
						confirming = true;
					} else if (keys.matches(data, "tui.select.up") || keys.matches(data, "tui.select.down")) {
						const step = keys.matches(data, "tui.select.up") ? -1 : 1;
						index = (index + step + jobs.length) % jobs.length;
						output = "";
						void refresh();
					}
					tui.requestRender();
				},
			};
		}, { overlay: true, overlayOptions: { width: "90%", anchor: "center" } });
	}

	pi.registerTool({
		name: "background_command",
		label: "Background Command",
		description: "Start a detached bash command in the current directory and return its PID and log path. Pi tracks it in the current session's /jobs menu and footer. Pass the command without '&' or 'nohup' so its lifetime can be tracked.",
		promptSnippet: "Start a detached shell command with a log file and footer status.",
		promptGuidelines: ["Use background_command for demo servers and other commands that should keep running in the background so the user can manage them with /jobs. Do not append '&' or 'nohup'."],
		parameters: Type.Object({ command: Type.String({ minLength: 1 }) }),
		async execute(_id, { command }, signal, _onUpdate, ctx) {
			if (!session) throw new Error("Background command tracking requires an interactive Pi session.");
			if (!command.trim()) throw new Error("A command is required.");
			signal?.throwIfAborted();

			const owner = session;
			const log = join(await mkdtemp(join(tmpdir(), "pi-job-")), "output.log");
			const output = await open(log, "a", 0o600);
			try {
				signal?.throwIfAborted();
				if (session !== owner) throw new Error("The Pi session has ended.");
				const child = spawn("/bin/bash", ["-c", command], {
					cwd: ctx.cwd,
					detached: true,
					stdio: ["ignore", output.fd, output.fd],
				});
				await once(child, "spawn");
				const pid = child.pid!;
				const job: Job = { pid, command: clean(command).replaceAll("\n", " "), log };
				child.once("exit", () => {
					const index = jobs.indexOf(job);
					if (index < 0) return;
					jobs.splice(index, 1);
					updateStatus();
					for (const removed of onRemoval) removed(index);
				});
				child.unref();
				if (session === owner) {
					jobs.push(job);
					updateStatus();
				}
				return {
					content: [{ type: "text" as const, text: `Started PID ${pid}\nLog: ${log}\nStop: kill -TERM -- -${pid}` }],
					details: { pid, log },
				};
			} finally {
				await output.close();
			}
		},
	});
}
