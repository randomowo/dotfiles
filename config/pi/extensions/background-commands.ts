import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const statusKey = "background-commands";

interface Job {
	pid: number;
	command: string;
	log: string;
	exit?: string;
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

	let selected = false;
	let arrowNavigation = false;

	function updateStatus() {
		if (!session) return;
		const count = jobs.filter(job => !job.exit).length;
		const label = count ? `Jobs: ${count} running` : `Jobs: ${jobs.length} finished`;
		const text = selected ? session.ui.theme.fg("accent", `▶ ${label} · Enter open`) : `${arrowNavigation ? "↓" : "/jobs"} ${label}`;
		session.ui.setStatus(statusKey, jobs.length ? text : undefined);
	}

	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		session = ctx;
		arrowNavigation = ctx.mode === "tui" && !ctx.ui.getEditorComponent();
		if (!arrowNavigation) return;
		class JobsEditor extends CustomEditor {
			override handleInput(data: string) {
				if (jobs.length && !this.getText() && !this.isShowingAutocomplete() && matchesKey(data, "down")) {
					selected = true;
					updateStatus();
					return;
				}
				if (selected) {
					selected = false;
					updateStatus();
					if (matchesKey(data, "enter")) {
						void showJobs(ctx).catch(error => ctx.ui.notify(String(error), "error"));
						return;
					}
					if (matchesKey(data, "up") || matchesKey(data, "escape")) return;
				}
				super.handleInput(data);
			}
		}
		ctx.ui.setEditorComponent((tui, theme, keys) => new JobsEditor(tui, theme, keys));
	});
	pi.on("session_shutdown", () => {
		jobs.length = 0;
		selected = false;
		updateStatus();
		session = undefined;
	});

	pi.registerCommand("jobs", {
		description: "View background commands, follow their output or stop a process group",
		handler: (_args, ctx) => showJobs(ctx),
	});

	async function showJobs(ctx: ExtensionContext) {
		if (ctx.mode !== "tui") return ctx.ui.notify("/jobs requires the terminal UI.", "warning");
		if (!jobs.length) return ctx.ui.notify("No background commands in this session.", "info");

		await ctx.ui.custom<void>((tui, theme, keys, done) => {
			let index = jobs.findLastIndex(job => !job.exit);
			if (index < 0) index = jobs.length - 1;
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
				if (job.exit) {
					confirming = false;
					message = "";
				}
				tui.requestRender();
			}

			void refresh();
			const timer = setInterval(refresh, 750);
			return {
				dispose() {
					disposed = true;
					clearInterval(timer);
				},
				invalidate() {},
				render(width) {
					const job = jobs[index];
					if (!job) return [];
					const start = Math.max(0, Math.min(index - 2, jobs.length - 5));
					const rows = jobs.slice(start, start + 5).map(item => {
						const label = `${item.pid}  ${item.exit ?? "running"}  ${item.command}`;
						return item === job ? theme.fg("accent", "> " + label) : "  " + label;
					});
					const hint = confirming && !job.exit
						? theme.fg("warning", `Stop process group ${job.pid}? Enter yes · Esc cancel`)
						: "↑↓ select · " + (job.exit ? "" : "s stop · ") + "Esc close";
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
						if (!job.exit) {
							try {
								process.kill(-job.pid, "SIGTERM");
								message = "SIGTERM sent · Esc close";
							} catch (error) {
								message = theme.fg("error", String(error));
							}
						}
					} else if (data === "s" && !job.exit) {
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
				child.once("exit", (code, signal) => {
					job.exit = signal ?? `exit ${code}`;
					if (session === owner) updateStatus();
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
