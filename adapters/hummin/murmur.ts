/**
 * murmur: join a hummin session to the murmur local message bus.
 *
 * murmur (https://github.com/rennf93/murmur) is a client-agnostic bus for AI
 * CLI sessions: group threads, delivery states, verdicts, presence. This is
 * the hummin client, shaped like hummin-tg-hub (one long-lived broker socket
 * per session, reconnect, model tools), speaking murmur wire protocol v2
 * (newline-delimited JSON over $MURMUR_HOME/bus.sock):
 *
 *   session_start     -> auth + session-start announce -> {handle}
 *   agent_start/end   -> prompt / stop lifecycle events (busy / idle)
 *   push event        -> sendUserMessage(payload.text verbatim, steer when
 *                        busy, followUp when idle) then a `delivered` frame
 *   before_agent_start-> fetch-push cards (notify-mode messages) join the turn
 *                        that is starting as a custom message: no extra turn
 *   notification evt  -> one "[murmur notice]" line, only when idle
 *   murmur_* tools    -> one request each on the same connection
 *   /murmur           -> model-free: short cli connection that sends, or
 *                        (bare) shows peers and groups
 *   session_shutdown  -> session-end + close
 *
 * Config: MURMUR_HOME (default ~/.murmur) holds bus.sock and token.
 * Murmur failures never throw into the session; the connection retries
 * every 5 seconds while the session lives.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readlinkSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// ---------------------------------------------------------------------------
// config

const HOME = process.env.MURMUR_HOME ?? join(homedir(), ".murmur");
const SOCKET = join(HOME, "bus.sock");
const TOKEN_FILE = join(HOME, "token");
const PROTOCOL = 2;
const RECONNECT_MS = 5000;
const REQUEST_TIMEOUT_MS = 30_000;
const CARDS_TIMEOUT_MS = 3000; // a slow broker must not hold a turn back
// Mirrors CARDS_PER_PULL in murmur's src/protocol.ts (adapters cannot import src).
const CARDS_PER_PULL = 20;
const OLDER_THAN_TOPICS = "This broker is older than topics: the message went to the main conversation. Restart the broker.";
// Mirrors INSTRUCTIONS in murmur's src/mcp.ts: hummin does not load the MCP server.
const INSTRUCTIONS =
	"murmur is a group chat of the agent sessions on this machine: post once, and everyone in the thread can read it. To consult several sessions send ONE murmur_send (wait: all_replied), not separate SendMessage calls. Messages for you arrive tagged [murmur m<id> ...]: answer ONLY with murmur_reply messageId, plain text never reaches the sender. The asker always gets it. Name others in its to field only when it changes what they do next or you must coordinate with them, never post content twice. Do not check who is online: messages wait. A reply that includes you without asking anything: act on it, answer only to disagree or report a blocker. Reply to your own message to correct it for all who got it. Set references on every message: a short topic label first (reuse the one in use), then its ids (rows, decisions, m<id>, paths). Before you ask or decide, murmur_search that label or id. A message is a claim: verify it. For options, end with a line CHOICE: a | b. Long work has a group: write to @<group> (@team in its threads), not a list of its members. No topic goes on with the same people; new work gets a topic and purpose; what goes to your user alone stays in one channel. @name in the text reaches that session or group; a bare name only talks about someone. Make the first line the headline and set kind (fyi and status are one-line cards that wake no one, lapse after 24 hours).";

type Json = Record<string, unknown>;
// A session entry as far as usage goes: answers carry it on message, compactions and the like on the entry.
type TokenUsage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
interface UsageEntry { type?: string; timestamp: string; usage?: TokenUsage; message?: { model?: string; usage?: TokenUsage } }
interface Host { hostPid: number; hostStart: string; machine?: string; machineName?: string; machineFingerprint?: string; readonly machineUptime?: number }

// ---------------------------------------------------------------------------
// socket client (request/reply by id, events to a callback)

interface Client {
	request(body: Json, timeoutMs?: number): Promise<unknown>;
	close(): void;
}

function openClient(onEvent: (f: Json) => void, onClose: () => void): Promise<Client> {
	return new Promise((resolve, reject) => {
		let buf = "";
		let nextId = 1;
		let up = false;
		const pending = new Map<number, { ok: (r: unknown) => void; fail: (e: Error) => void }>();
		const sock: Socket = connect(SOCKET);

		function failAll(e: Error): void {
			for (const p of pending.values()) p.fail(e);
			pending.clear();
		}

		const client: Client = {
			request(body, timeoutMs = REQUEST_TIMEOUT_MS) {
				return new Promise((ok, fail) => {
					const id = nextId++;
					const timer = setTimeout(() => {
						pending.delete(id);
						fail(new Error("murmur request timed out"));
					}, timeoutMs);
					pending.set(id, {
						ok: (r) => (clearTimeout(timer), ok(r)),
						fail: (e) => (clearTimeout(timer), fail(e)),
					});
					sock.write(JSON.stringify({ v: PROTOCOL, id, ...body }) + "\n", (err) => {
						if (err && pending.delete(id)) (clearTimeout(timer), fail(err));
					});
				});
			},
			close() {
				sock.end();
			},
		};

		sock.on("data", (b) => {
			buf += b.toString();
			let nl: number;
			while ((nl = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				let f: Json;
				try {
					f = JSON.parse(line) as Json;
				} catch {
					continue;
				}
				if (f.type === "event") {
					try {
						onEvent(f);
					} catch {
						// a bad event must not kill the reader
					}
				} else if (typeof f.id === "number") {
					const p = pending.get(f.id);
					if (!p) continue;
					pending.delete(f.id);
					if (f.ok === true) p.ok(f.result);
					else {
						const err = f.error as { code?: string; message?: string } | undefined;
						p.fail(new Error(`${err?.code ?? "error"}: ${err?.message ?? "murmur request failed"}`));
					}
				}
			}
		});
		sock.on("error", (e) => {
			if (!up) reject(e);
			failAll(e);
		});
		sock.on("close", () => {
			failAll(new Error("murmur connection closed"));
			if (up) onClose();
		});
		sock.on("connect", () => {
			client
				.request({ type: "auth", token: readFileSync(TOKEN_FILE, "utf8").trim() })
				.then(() => {
					up = true;
					resolve(client);
				})
				.catch((e) => {
					sock.destroy();
					reject(e);
				});
		});
	});
}

let machineOnce: { machine?: string; machineName?: string } | undefined;

function readHost(): Host {
	// hostStart must match what the broker computes: ps lstart under LC_ALL=C
	let hostStart = "";
	try {
		hostStart = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
			env: { ...process.env, LC_ALL: "C" },
			encoding: "utf8",
		}).trim();
	} catch {
		// broker will treat the host as unverifiable
	}
	// Read once per process: a later failing read must not change what this process said before.
	machineOnce ??= machineRef();
	const machine = machineOnce;
	return {
		hostPid: process.pid,
		hostStart,
		...machine,
		// Read when a message is serialized, so the broker sees the uptime of that moment.
		get machineUptime(): number | undefined {
			return machine.machine === undefined ? undefined : machineUptime();
		},
	};
}

// Seconds since this machine booted (src/machine.ts readUptime).
function machineUptime(): number | undefined {
	try {
		if (process.platform === "linux") {
			const seconds = Number.parseFloat(readFileSync("/proc/uptime", "utf8"));
			return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : undefined;
		}
		if (process.platform === "darwin") {
			const out = execFileSync("/usr/sbin/sysctl", ["-n", "kern.boottime"], { encoding: "utf8", timeout: 1000 });
			const booted = /sec\s*=\s*(\d+)/.exec(out)?.[1];
			return booted === undefined ? undefined : Math.max(0, Math.floor(Date.now() / 1000) - Number(booted));
		}
	} catch {
		// no uptime
	}
	return undefined;
}

// What the broker keeps with a host (src/machine.ts): the boot id, and the host
// name as a label; neither when there is no boot id, so the broker reads this
// as an old client of its own machine.
// A hash that names the machine across reboots (src/machine.ts readFingerprint):
// the raw system id never leaves the machine.
function machineFingerprint(): string | undefined {
	const attempt = (read: () => string): string => {
		try {
			return read();
		} catch {
			return "";
		}
	};
	let raw = "";
	if (process.platform === "linux") {
		raw = attempt(() => readFileSync("/etc/machine-id", "utf8").trim());
		raw = /^[0-9a-f]{32}$/.test(raw) ? raw : attempt(() => readFileSync("/var/lib/dbus/machine-id", "utf8").trim());
		raw = /^[0-9a-f]{32}$/.test(raw) ? raw : "";
	} else if (process.platform === "darwin") {
		raw = attempt(() => /"IOPlatformUUID"\s*=\s*"([0-9a-f-]{36})"/i.exec(execFileSync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8", timeout: 1000 }))?.[1] ?? "");
	}
	return raw === "" ? undefined : createHash("sha256").update("murmur-machine:" + raw).digest("hex").slice(0, 32);
}

function machineRef(): { machine?: string; machineName?: string; machineFingerprint?: string } {
	try {
		const raw =
			process.platform === "linux"
				? readFileSync("/proc/sys/kernel/random/boot_id", "utf8")
				: process.platform === "darwin"
					? execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8", timeout: 1000 })
					: "";
		const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(raw);
		if (uuid !== null) {
			// On Linux the pid namespace is part of the machine: a process table is one machine's.
			let namespace = "";
			try {
				namespace = process.platform === "linux" ? (/\[(\d+)\]/.exec(readlinkSync("/proc/self/ns/pid"))?.[1] ?? "") : "";
			} catch {
				// no namespace to read
			}
			const fingerprint = machineFingerprint();
			return { machine: uuid[0].toLowerCase() + (namespace === "" ? "" : ":" + namespace), machineName: hostname(), ...(fingerprint !== undefined ? { machineFingerprint: fingerprint } : {}) };
		}
	} catch {
		// no boot id
	}
	return {};
}

function text(s: string, isError = false): { content: { type: "text"; text: string }[]; details: undefined; isError?: boolean } {
	return { content: [{ type: "text", text: s }], details: undefined, ...(isError ? { isError } : {}) };
}

function fmtDeliveries(r: Json): string {
	const lines = ((r.deliveries as { recipient: string; state: string }[] | undefined) ?? []).map(
		(d) => `${d.recipient}: ${d.state}`,
	);
	lines.push(`message ${String(r.messageId)} thread ${String(r.threadId)} seq ${String(r.seq)}`);
	if (r.continues !== undefined) lines.push(`thread ${String(r.continues)} is full, this went to thread ${String(r.threadId)}, which goes on from it`);
	if (r.fullInbox !== undefined) lines.push(`left out, inbox full: ${(r.fullInbox as string[]).join(", ")}`);
	const tagged = (r.tagged as string[] | undefined) ?? [];
	if (tagged.length > 0) lines.push(`tagged: ${tagged.join(", ")}`);
	lines.push(...((r.notes as string[] | undefined) ?? []));
	return lines.join("\n");
}

function fmtOverview(status: Json, groups: unknown): string {
	const peers = (status.peers as Json[] | undefined) ?? [];
	const lines = peers.map(
		(p) => `${String(p.handle)} ${String(p.presence)} ${String(p.client ?? "-")} unread ${String(p.unread)}`,
	);
	const gs = Array.isArray(groups) ? (groups as Json[]) : [];
	for (const g of gs) lines.push(`${String(g.name)}: ${((g.members as string[]) ?? []).join(", ")}`);
	return lines.join("\n") || "no peers or groups";
}

// Mirrors count in murmur's src/usage.ts.
function count(n: unknown): number {
	return Number.isSafeInteger(n) ? Math.max(0, n as number) : 0;
}

// ---------------------------------------------------------------------------

export default function murmur(pi: ExtensionAPI): void {
	let client: Client | undefined;
	let closed = false; // session shut down - stop reconnecting
	let busy = false;
	let handle = "";
	let announcedHandle = false;
	// The broker's line on the session's name and groups, and the one the model has read.
	let whoami = "";
	let told = "";
	let sessionId = "";
	let sessionCtx: ExtensionContext | undefined;
	let host: Host | undefined;
	let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

	function sessionFrame(event: string): Json {
		const cwd = sessionCtx?.cwd ?? process.cwd();
		const frame: Json = {
			type: "session",
			event,
			client: "hummin",
			cliSessionId: sessionId,
			host,
			cwd,
			listen: true,
		};
		const file = sessionCtx?.sessionManager.getSessionFile();
		if (file) frame.transcriptPath = file;
		return frame;
	}

	function quiet(p: Promise<unknown> | undefined): void {
		p?.catch(() => {});
	}

	// Characters of murmur's own text that its tools put in the prompt.
	let intro = 0;
	const register: ExtensionAPI["registerTool"] = (tool) => {
		intro += JSON.stringify([tool.name, tool.description, tool.promptSnippet, tool.promptGuidelines, tool.parameters]).length;
		pi.registerTool(tool);
	};

	// Running totals since the session began: the broker keeps the highest per record and day.
	function usageReport(manager: ExtensionContext["sessionManager"] | undefined): Json | undefined {
		const days = new Map<string, { day: string; fresh: number; cached: number; intro: number; compactions?: number }>();
		let context: number | undefined;
		let model: string | null = null;
		// A fork keeps its parent's entries, already counted under the parent: they predate this header.
		const began = Date.parse(manager?.getHeader()?.timestamp ?? "");
		for (const e of (manager?.getEntries() ?? []) as UsageEntry[]) {
			model = e.message?.model ?? model;
			const u = e.message?.usage ?? e.usage;
			const fresh = count(u?.input) + count(u?.output) + count(u?.cacheWrite);
			const cached = count(u?.cacheRead);
			const compacted = e.type === "compaction";
			if ((fresh === 0 && cached === 0 && !compacted) || Date.parse(e.timestamp) < began) continue;
			const held = count(e.message?.usage?.input) + count(e.message?.usage?.cacheRead) + count(e.message?.usage?.cacheWrite);
			// A compaction voids the size until the next answer; 0 makes the broker drop the old one.
			context = compacted ? 0 : held || context;
			const key = new Date(e.timestamp).toLocaleDateString("sv-SE");
			const day = days.get(key) ?? { day: key, fresh: 0, cached: 0, intro: 0 };
			days.set(key, day);
			day.fresh += fresh;
			day.cached += cached;
			if (compacted) day.compactions = (day.compactions ?? 0) + 1;
		}
		const sorted = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
		if (!sorted[0]) return;
		sorted[0].intro = intro;
		return { record: sessionId, model, days: sorted, ...(context === undefined ? {} : { context }) };
	}

	function sendUsage(c: Client, after: Promise<unknown>): void {
		// Taken now: a one-shot run makes the context stale before the broker answers.
		const manager = sessionCtx?.sessionManager;
		quiet(after.then(() => {
			const report = usageReport(manager);
			return report && c.request({ type: "usage", report });
		}));
	}

	function onEvent(f: Json): void {
		const payload = f.payload as Json | Json[] | undefined;
		if (f.event === "push" && payload && !Array.isArray(payload)) {
			const message = payload.message as { id?: number } | undefined;
			if (typeof payload.text !== "string" || typeof message?.id !== "number") return;
			const deliverAs = sessionCtx?.isIdle() === false ? "steer" : "followUp";
			try {
				pi.sendUserMessage(payload.text, { deliverAs, expandPromptTemplates: false });
			} catch {
				return; // not injected: leave it undelivered so the broker can retry
			}
			quiet(client?.request({ type: "delivered", ids: [message.id] }));
		} else if (f.event === "notification" && Array.isArray(payload)) {
			if (sessionCtx?.isIdle() === false) return;
			const details = payload.map((n) => String(n.detail ?? "")).filter(Boolean);
			if (details.length === 0) return;
			try {
				pi.sendUserMessage("[murmur notice] " + details.join("; "), { deliverAs: "followUp", expandPromptTemplates: false });
			} catch {
				// dropped
			}
		}
	}

	function scheduleReconnect(): void {
		if (closed) return;
		if (reconnectTimer) clearTimeout(reconnectTimer);
		reconnectTimer = setTimeout(() => void connectBus(), RECONNECT_MS);
	}

	async function connectBus(): Promise<void> {
		if (closed) return;
		try {
			const c = await openClient(onEvent, () => {
				if (client === c) client = undefined;
				scheduleReconnect();
			});
			client = c;
			const started = c.request(sessionFrame("session-start"));
			// A resumed session holds its history before its first turn.
			sendUsage(c, started);
			const r = (await started) as { handle?: string; intro?: string } | null;
			if (r?.handle) handle = r.handle;
			whoami = r?.intro ?? "";
			if (busy) quiet(c.request(sessionFrame("prompt")));
			if (handle && !announcedHandle) {
				announcedHandle = true;
				sessionCtx?.ui.notify(`murmur: joined as ${handle}`, "info");
			}
		} catch {
			client?.close();
			client = undefined;
			scheduleReconnect();
		}
	}

	async function call(body: Json, timeoutMs?: number): Promise<ReturnType<typeof text>> {
		if (!client) return text("murmur broker is not connected (retrying every 5s).", true);
		try {
			const r = await client.request(body, timeoutMs);
			return text(JSON.stringify(r ?? null));
		} catch (e) {
			return text(String(e instanceof Error ? e.message : e), true);
		}
	}

	// one short cli connection for the /murmur command
	async function oneShot(run: (c: Client) => Promise<string>): Promise<string> {
		let c: Client | undefined;
		try {
			c = await openClient(() => {}, () => {});
			await c.request({ type: "register", clientKind: "cli", owner: true, ancestors: [process.pid] });
			return await run(c);
		} catch (e) {
			return `murmur: ${String(e instanceof Error ? e.message : e)}`;
		} finally {
			c?.close();
		}
	}

	// -------------------------------------------------------------------------

	pi.on("session_start", (_event, ctx) => {
		sessionCtx = ctx;
		sessionId = ctx.sessionManager.getSessionId();
		host = readHost();
		void connectBus();
	});

	// Notify-mode messages wait as one-line cards. A before_agent_start result's
	// `message` is added to the turn that is starting (types.d.ts BeforeAgentStartEventResult),
	// so cards never cost a turn of their own. Nor does the line on replies to others in its threads.
	pi.on("before_agent_start", async () => {
		if (!client || !handle) return;
		try {
			const r = (await client.request({ type: "fetch-push", handle, limit: 0, cards: CARDS_PER_PULL, news: true }, CARDS_TIMEOUT_MS)) as { cards?: unknown; news?: unknown } | null;
			const cards = Array.isArray(r?.cards) ? r.cards.filter((c): c is string => typeof c === "string") : [];
			const parts = [...(whoami === told ? [] : [whoami]), ...(cards.length === 0 ? [] : ["[murmur cards]\n" + cards.join("\n")]), ...(typeof r?.news === "string" ? [r.news] : [])].filter(Boolean);
			told = whoami;
			if (parts.length === 0) return;
			return { message: { customType: "murmur-cards", content: parts.join("\n\n"), display: false } };
		} catch {
			// cards stay queued on the broker for the next turn
		}
	});

	pi.on("agent_start", () => {
		busy = true;
		if (client) quiet(client.request(sessionFrame("prompt")));
	});

	pi.on("agent_end", () => {
		busy = false;
		if (client) sendUsage(client, client.request(sessionFrame("stop")));
	});

	// Hummin compacts after agent_end has reported; a version without this event never fires it.
	pi.on("session_compact", () => {
		if (client) sendUsage(client, Promise.resolve());
	});

	pi.on("session_shutdown", () => {
		closed = true;
		if (reconnectTimer) clearTimeout(reconnectTimer);
		const c = client;
		client = undefined;
		if (!c) return;
		c.request(sessionFrame("session-end"), 2000)
			.catch(() => {})
			.finally(() => c.close());
	});

	pi.registerCommand("murmur", {
		description: "Send to murmur peers or groups: /murmur <targets> <message>; bare shows peers and groups",
		async handler(args, ctx) {
			const trimmed = args.trim();
			const out = await oneShot(async (c) => {
				if (!trimmed) {
					const status = (await c.request({ type: "status" })) as Json;
					const groups = await c.request({ type: "groups", action: "list" });
					return fmtOverview(status, groups);
				}
				const m = /^(\S+)\s+([\s\S]+)$/.exec(trimmed);
				if (!m) return "usage: /murmur <handle|group[,handle|group...]> <message>";
				const to = m[1]!.split(",").filter(Boolean);
				const r = (await c.request({ type: "send", threadId: null, to, body: m[2]! })) as Json;
				return fmtDeliveries(r);
			});
			ctx.ui.notify(out, out.startsWith("murmur:") || out.startsWith("usage:") ? "error" : "info");
		},
	});

	// The same tools and fields as the MCP server (src/mcp.ts), so a hummin session can do what a Claude one can.
	const KIND = Type.Union(["decision", "pivot", "action", "question", "answer", "status", "blocker", "fyi"].map((k) => Type.Literal(k)));
	const UNTIL = Type.Union([Type.Literal("all_replied"), Type.Literal("any_replied")]);
	const send = Type.Object({
		to: Type.Array(Type.String(), { description: "Peer handles, session names or groups (bare name or @name)" }),
		body: Type.String({ minLength: 1 }),
		threadId: Type.Optional(Type.Number({ description: "Existing thread to continue" })),
		references: Type.Optional(Type.Array(Type.String(), { description: "Topic label first, then ids: rows, decisions, m<id>, paths, commits" })),
		mode: Type.Optional(Type.Union([Type.Literal("push"), Type.Literal("notify"), Type.Literal("silent")])),
		kind: Type.Optional(Type.Union(KIND.anyOf, { description: "If someone waits for this, reply to their message instead: a status or fyi wakes no one" })),
		supersedes: Type.Optional(Type.Number({ description: "The earlier decision or pivot this one replaces" })),
		topic: Type.Optional(Type.String({ description: "Goes on in your group's thread of this name, or starts it" })),
		purpose: Type.Optional(Type.String({ description: "With a new topic: one line on what belongs there" })),
		wait: Type.Optional(UNTIL),
		timeoutMs: Type.Optional(Type.Number({ minimum: 0, maximum: 300_000 })),
	});
	register({
		name: "murmur_send",
		label: "Murmur Send",
		description:
			"Send one message to any mix of handles, session names and groups (bare name or @name); one send fans out to all. With wait (all_replied or any_replied, timeoutMs as murmur_wait) it also returns the replies, so asking is one call.",
		promptSnippet: "murmur_send: message other agent sessions over the murmur bus",
		promptGuidelines: [INSTRUCTIONS],
		parameters: send,
		async execute(_id, p) {
			const msg = {
				type: "send",
				threadId: p.threadId ?? null,
				to: p.to,
				body: p.body,
				...(p.references ? { references: p.references } : {}),
				...(p.mode ? { mode: p.mode } : {}),
				...(p.kind ? { kind: p.kind } : {}),
				...(p.supersedes !== undefined ? { supersedes: p.supersedes } : {}),
				...(p.topic !== undefined ? { topic: p.topic } : {}),
				...(p.purpose !== undefined ? { purpose: p.purpose } : {}),
			};
			if (!p.wait && p.topic === undefined) return call(msg);
			if (!client) return text("murmur broker is not connected (retrying every 5s).", true);
			const timeoutMs = Math.min(p.timeoutMs ?? 110_000, 300_000);
			try {
				const sent = (await client.request(msg)) as { threadId: number; notes?: string[] };
				// An older broker ignores topic without a word; every broker with tags has topics.
				if (p.topic !== undefined && sent.notes === undefined && ((await client.request({ type: "status", live: true })) as { tags?: boolean }).tags !== true) sent.notes = [OLDER_THAN_TOPICS];
				if (!p.wait) return text(JSON.stringify(sent));
				const wait = await client.request({ type: "wait", threadId: sent.threadId, until: p.wait, timeoutMs }, timeoutMs + 10_000);
				return text(JSON.stringify({ sent, wait }));
			} catch (e) {
				return text(String(e instanceof Error ? e.message : e), true);
			}
		},
	});

	register({
		name: "murmur_reply",
		label: "Murmur Reply",
		description:
			"Reply to a message by id. The asker always gets it; to adds others and wakes them. The result lists who got it. Start the body with AGREE or DISAGREE (on a claim), CHOICE <option> (picking one of the options offered) or INFO, and set verdict to match.",
		promptSnippet: "murmur_reply: answer a [murmur m<id>] message",
		parameters: Type.Object({
			messageId: Type.Number({ description: "Id from the [murmur m<id>] tag" }),
			body: Type.String({ minLength: 1 }),
			to: Type.Optional(Type.Array(Type.String(), { description: "Everyone besides the asker whose next step this reply changes. If the body says someone must do or be told something, name them here: otherwise they never see it. Handles, session names or groups. To tell the whole team as well, write @team in this same body, never a second message" })),
			verdict: Type.Optional(Type.Union([Type.Literal("agree"), Type.Literal("disagree"), Type.Literal("info"), Type.Literal("choice")])),
			references: Type.Optional(Type.Array(Type.String(), { description: "Topic label first, then ids: rows, decisions, m<id>, paths, commits" })),
			kind: Type.Optional(KIND),
		}),
		async execute(_id, p) {
			const res = await call({
				type: "reply",
				messageId: p.messageId,
				body: p.body,
				...(p.to ? { to: p.to } : {}),
				...(p.verdict ? { verdict: p.verdict } : {}),
				...(p.references ? { references: p.references } : {}),
				...(p.kind ? { kind: p.kind } : {}),
			});
			if (res.isError || !p.to?.length) return res;
			// A broker older than `to` ignores it and returns no recipients.
			const r = JSON.parse(res.content[0]!.text) as { messageId: number; recipients?: string[] };
			return r.recipients ? res : text(`m${r.messageId} reached only the asker: the running broker is older than this client and ignored to. Restart the broker, and do not send the same text again.`, true);
		},
	});

	register({
		name: "murmur_ack",
		label: "Murmur Ack",
		description: "Tell senders you saw these messages and will answer later.",
		parameters: Type.Object({ ids: Type.Array(Type.Number(), { minItems: 1 }) }),
		async execute(_id, p) {
			return call({ type: "ack", ids: p.ids });
		},
	});

	register({
		name: "murmur_search",
		label: "Murmur Search",
		description:
			"Search every message (words or exact ids like m5936, ports, paths; word* for prefix). Filter by kinds, sender, threadId; current drops superseded decisions. Zoom into a hit with murmur_thread threadId around <seq>.",
		promptSnippet: "murmur_search: find past murmur messages and decisions",
		parameters: Type.Object({
			query: Type.String({ minLength: 1 }),
			kinds: Type.Optional(Type.Array(KIND)),
			sender: Type.Optional(Type.String()),
			threadId: Type.Optional(Type.Number()),
			current: Type.Optional(Type.Boolean()),
			limit: Type.Optional(Type.Number()),
		}),
		async execute(_id, p) {
			return call({
				type: "search",
				query: p.query,
				...(p.kinds ? { kinds: p.kinds } : {}),
				...(p.sender ? { sender: p.sender } : {}),
				...(p.threadId !== undefined ? { threadId: p.threadId } : {}),
				...(p.current !== undefined ? { current: p.current } : {}),
				...(p.limit !== undefined ? { limit: p.limit } : {}),
			});
		},
	});

	register({
		name: "murmur_thread",
		label: "Murmur Thread",
		description:
			"Without threadId or messageId, list the newest threads (limit, max 50). With messageId alone, that message whole, and its replies. With threadId, read a thread: first lines, full bodies with full, only newer than sinceSeq, or the rows near a seq with around and radius. With threadId and name, state or group (empty for none), also names, resolves or moves it; resolving tells the participants and marks your waiting messages done. leave stops its messages to you until the owner adds you back.",
		parameters: Type.Object({
			threadId: Type.Optional(Type.Number()),
			limit: Type.Optional(Type.Number()),
			sinceSeq: Type.Optional(Type.Number()),
			full: Type.Optional(Type.Boolean()),
			messageId: Type.Optional(Type.Number()),
			around: Type.Optional(Type.Number()),
			radius: Type.Optional(Type.Number()),
			name: Type.Optional(Type.String()),
			state: Type.Optional(Type.Union([Type.Literal("open"), Type.Literal("resolved")])),
			group: Type.Optional(Type.String()),
			leave: Type.Optional(Type.Boolean()),
		}),
		async execute(_id, p) {
			if (p.threadId === undefined && p.messageId === undefined) return call({ type: "threads", ...(p.limit !== undefined ? { limit: p.limit } : {}) });
			if (p.threadId !== undefined && (p.name !== undefined || p.state !== undefined || p.group !== undefined || p.leave === true)) {
				const updated = await call({
					type: "thread-update",
					threadId: p.threadId,
					...(p.name !== undefined ? { name: p.name } : {}),
					...(p.state !== undefined ? { state: p.state } : {}),
					...(p.group !== undefined ? { group: p.group === "" ? null : p.group } : {}),
					...(p.leave === true ? { left: true } : {}),
				});
				if (updated.isError) return updated;
			}
			return call({
				type: "thread",
				threadId: p.threadId ?? null,
				sinceSeq: p.sinceSeq ?? null,
				full: p.full ?? false,
				...(p.messageId !== undefined ? { messageId: p.messageId } : {}),
				...(p.around !== undefined ? { around: p.around } : {}),
				...(p.radius !== undefined ? { radius: p.radius } : {}),
			});
		},
	});

	register({
		name: "murmur_wait",
		label: "Murmur Wait",
		description: "Wait until all or any recipients of a thread have replied (default 110000 ms, max 300000, 0 returns now).",
		parameters: Type.Object({
			threadId: Type.Number(),
			until: Type.Union([Type.Literal("all_replied"), Type.Literal("any_replied")]),
			timeoutMs: Type.Optional(Type.Number({ minimum: 0, maximum: 300_000 })),
		}),
		async execute(_id, p) {
			const timeoutMs = Math.min(p.timeoutMs ?? 110_000, 300_000);
			return call({ type: "wait", threadId: p.threadId, until: p.until, timeoutMs }, timeoutMs + 10_000);
		},
	});

	register({
		name: "murmur_status",
		label: "Murmur Status",
		description: "Live peers with presence (busy, idle, online), CLI and unread counts, and how many are offline; all: true lists everyone.",
		parameters: Type.Object({ all: Type.Optional(Type.Boolean()) }),
		async execute(_id, p) {
			return call({ type: "status", ...(p.all ? {} : { live: true }) });
		},
	});

	register({
		name: "murmur_groups",
		label: "Murmur Groups",
		description: "Create, list, edit or delete murmur groups.",
		parameters: Type.Object({
			action: Type.Union([
				Type.Literal("create"),
				Type.Literal("list"),
				Type.Literal("add"),
				Type.Literal("remove"),
				Type.Literal("delete"),
			]),
			name: Type.Optional(Type.String()),
			members: Type.Optional(Type.Array(Type.String())),
		}),
		async execute(_id, p) {
			return call({
				type: "groups",
				action: p.action,
				...(p.name ? { name: p.name } : {}),
				...(p.members ? { members: p.members } : {}),
			});
		},
	});

	register({
		name: "murmur_name",
		label: "Murmur Name",
		description: "Rename this session's murmur handle.",
		parameters: Type.Object({ handle: Type.String({ minLength: 1 }) }),
		async execute(_id, p) {
			const res = await call({ type: "register", clientKind: "adapter", host, handle: p.handle });
			if (!res.isError) {
				try {
					const r = JSON.parse(res.content[0]!.text) as { handle?: string } | null;
					if (r?.handle) handle = r.handle;
				} catch {
					// keep the old handle
				}
			}
			return res;
		},
	});
}
