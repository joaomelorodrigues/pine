// Desktop notification platform adaptation and lifecycle tracking.
// Formatting and sanitization live in `src/notifications.ts` (shared with daemon mobile push).
import {
	approvalSummaryText,
	cleanText,
	formatApprovalNotification,
	formatDoneNotification,
	formatLateScheduleNotification,
	formatQuestionNotification,
	lateSchedule,
	plainSnippet,
	questionQuickChoices,
	sanitizeActions,
	type ApprovalNotificationInput,
	type FormattedNotification,
	type NotifyAction,
	type NotifyOptions,
	type QuestionNotificationInput,
} from "../../src/notifications.ts";

export {
	approvalSummaryText,
	cleanText,
	formatApprovalNotification,
	formatDoneNotification,
	formatLateScheduleNotification,
	formatQuestionNotification,
	lateSchedule,
	plainSnippet,
	questionQuickChoices,
	sanitizeActions,
	type ApprovalNotificationInput,
	type FormattedNotification,
	type NotifyAction,
	type NotifyOptions,
	type QuestionNotificationInput,
};

/** Subset of Electron's NotificationConstructorOptions that our pure builder produces. */
export interface NativeNotificationSpec {
	title: string;
	subtitle?: string;
	body: string;
	silent: boolean;
	id?: string;
	groupId?: string;
	urgency?: "normal" | "critical" | "low";
	actions?: Array<{ type: "button"; text: string }>;
}

/** Minimal interface matching Electron's `Notification` instance so `NotificationCenter` is testable without Electron. */
export interface NativeNotificationLike {
	on(event: "click", listener: () => void): unknown;
	on(event: "action", listener: (details: { actionIndex?: number } | unknown, actionIndex?: number) => void): unknown;
	on(event: "close", listener: () => void): unknown;
	on(event: "failed", listener: () => void): unknown;
	show(): void;
	close(): void;
}

/** Converts formatted notification fields into sanitized platform-appropriate Electron Notification options. */
export function buildNativeNotification(
	title: string,
	body: string,
	options: NotifyOptions | undefined,
	platform: string,
): { spec: NativeNotificationSpec; actions: NotifyAction[]; id?: string } {
	const cleanTitle = cleanText(title, 80) || "Pine";
	const cleanBody = cleanText(body, 220);
	const cleanSub = options?.subtitle ? cleanText(options.subtitle, 80) : "";
	const cleanWarn = options?.warning ? cleanText(options.warning, 60) : "";
	const id = typeof options?.id === "string" ? cleanText(options.id, 120) || undefined : undefined;
	const groupId = typeof options?.groupId === "string" ? cleanText(options.groupId, 120) || undefined : undefined;
	const actions = sanitizeActions(options?.actions);

	const spec: NativeNotificationSpec = {
		title: cleanTitle,
		body: cleanBody,
		silent: false,
	};

	if (platform === "darwin") {
		if (cleanSub) spec.subtitle = cleanSub;
		if (id) spec.id = id;
		if (groupId) spec.groupId = groupId;
	} else {
		// Windows and Linux ignore Electron's `subtitle`, so fold it cleanly onto the first line of `body`.
		const head = cleanSub || cleanWarn;
		if (head) spec.body = cleanBody ? `${head}\n${cleanBody}` : head;
		if (platform === "win32") {
			if (id) spec.id = id;
			if (groupId) spec.groupId = groupId;
		} else if (platform === "linux") {
			spec.urgency = "normal";
		}
	}

	if (actions.length) spec.actions = actions.map((a) => ({ type: "button", text: a.label }));
	return { spec, actions, id };
}

interface TrackedEntry<N extends NativeNotificationLike> {
	key: string;
	id?: string;
	envKey: string;
	windowId: string;
	tab?: string;
	approvalId?: string;
	actions: NotifyAction[];
	n: N;
	createdAt: number;
}

export interface NotificationShowRequest {
	envKey: string;
	windowId: string;
	title: string;
	body: string;
	tab?: string;
	options?: NotifyOptions;
	/** Called when the user clicks the notification body. */
	onClick: () => void;
	/** Called when the user clicks an action button on an approval notification. */
	onAction?: (approvalId: string, action: NotifyAction) => void;
}

export interface NotificationCenterDeps<N extends NativeNotificationLike> {
	platform: string;
	isSupported: () => boolean;
	isEnabled: () => boolean;
	/** True whenever the user is currently in the app (any window is visible and focused). */
	isAppFocused: () => boolean;
	/** Whether an approval id is currently pending on the given environment. */
	isApprovalPending: (envKey: string, approvalId: string) => boolean;
	create: (spec: NativeNotificationSpec) => N;
	/** Optional macOS `Notification.remove(id)` hook to clear delivered Notification Center banners. */
	removeDelivered?: (id: string) => void;
	now?: () => number;
}

const DEDUPE_MS = 2_000;
const MAX_LIVE = 50;

/**
 * Tracks live OS notifications in the main process:
 * - suppresses all OS notifications while the user is in the app (`isAppFocused()`),
 * - deduplicates bursts across multiple windows viewing the same environment,
 * - keeps live references so Electron does not garbage-collect instances before click/action events fire,
 * - routes approval action buttons directly to the daemon without stealing focus,
 * - auto-dismisses notifications when an approval is decided elsewhere or the user returns to the window.
 */
export class NotificationCenter<N extends NativeNotificationLike> {
	private live = new Map<string, TrackedEntry<N>>();
	private recent = new Map<string, number>();
	private seq = 0;
	private deps: NotificationCenterDeps<N>;

	constructor(deps: NotificationCenterDeps<N>) {
		this.deps = deps;
	}

	show(req: NotificationShowRequest): boolean {
		if (!this.deps.isEnabled() || !this.deps.isSupported()) return false;
		if (this.deps.isAppFocused()) return false;

		const rawOpts = req.options ?? {};
		const approvalId = typeof rawOpts.approvalId === "string" && rawOpts.approvalId.trim() ? rawOpts.approvalId.trim() : undefined;
		// Only attach action buttons when the approval id is actually pending on this environment.
		const safeOptions: NotifyOptions = {
			...rawOpts,
			...(approvalId ? { approvalId } : { approvalId: undefined }),
			actions: approvalId && this.deps.isApprovalPending(req.envKey, approvalId) ? rawOpts.actions : undefined,
		};

		const { spec, actions, id } = buildNativeNotification(req.title, req.body, safeOptions, this.deps.platform);
		const now = (this.deps.now ?? Date.now)();
		const dedupeKey = id ? `${req.envKey}|id:${id}` : `${req.envKey}|${req.tab ?? ""}|${spec.title}|${spec.body}`;
		const last = this.recent.get(dedupeKey);
		if (last !== undefined && now - last < DEDUPE_MS) return false;
		this.recent.set(dedupeKey, now);
		if (this.recent.size > 100) {
			for (const [k, ts] of this.recent) if (now - ts > 10_000) this.recent.delete(k);
		}

		const key = id ? `${req.envKey}|${id}` : `n:${++this.seq}`;
		const existing = this.live.get(key);
		if (existing) this.closeEntry(existing);

		const n = this.deps.create(spec);
		const entry: TrackedEntry<N> = {
			key,
			id,
			envKey: req.envKey,
			windowId: req.windowId,
			tab: req.tab,
			approvalId,
			actions,
			n,
			createdAt: now,
		};
		this.live.set(key, entry);
		this.trimLive();

		n.on("click", () => {
			if (this.live.get(key) === entry) this.live.delete(key);
			req.onClick();
		});
		n.on("action", (details, legacyIndex) => {
			if (this.live.get(key) === entry) this.live.delete(key);
			const idx = typeof (details as { actionIndex?: unknown })?.actionIndex === "number" ? (details as { actionIndex: number }).actionIndex : typeof legacyIndex === "number" ? legacyIndex : -1;
			const picked = actions[idx];
			if (picked && approvalId) req.onAction?.(approvalId, picked);
			try {
				n.close();
			} catch {
				// Already closed by the OS.
			}
		});
		n.on("close", () => {
			if (this.live.get(key) === entry) this.live.delete(key);
		});
		n.on("failed", () => {
			if (this.live.get(key) === entry) this.live.delete(key);
		});

		n.show();
		return true;
	}

	/** Dismisses any live notification for a resolved approval (decided elsewhere or timed out). */
	dismissApproval(envKey: string, approvalId: string): void {
		const expectedId = `approval:${approvalId}`;
		for (const entry of [...this.live.values()]) {
			if (entry.envKey === envKey && (entry.approvalId === approvalId || entry.id === expectedId)) {
				this.closeEntry(entry);
			}
		}
		// Also ask macOS Notification Center to drop it even if it aged out of our in-memory map.
		this.deps.removeDelivered?.(expectedId);
	}

	/** Dismisses live notifications associated with a window that just came to the front or closed. */
	dismissWindow(windowId: string, envKey?: string, tabKeys?: ReadonlySet<string>): void {
		for (const entry of [...this.live.values()]) {
			if (entry.windowId === windowId || (envKey !== undefined && entry.envKey === envKey && entry.tab && tabKeys?.has(entry.tab))) {
				this.closeEntry(entry);
			}
		}
	}

	/** Dismisses every tracked notification (app quit). */
	dismissAll(): void {
		for (const entry of [...this.live.values()]) this.closeEntry(entry);
	}

	/** Number of currently tracked live notifications (for tests). */
	get size(): number {
		return this.live.size;
	}

	private closeEntry(entry: TrackedEntry<N>): void {
		if (this.live.get(entry.key) === entry) this.live.delete(entry.key);
		try {
			entry.n.close();
		} catch {
			// Ignore OS errors when already dismissed.
		}
		if (entry.id) {
			try {
				this.deps.removeDelivered?.(entry.id);
			} catch {
				// Ignore.
			}
		}
	}

	private trimLive(): void {
		while (this.live.size > MAX_LIVE) {
			const oldest = this.live.keys().next().value;
			if (oldest === undefined) break;
			this.live.delete(oldest);
		}
	}
}
