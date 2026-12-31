// An answer, drawn. What an agent writes can repeat what a web page told it to write, so the
// text is treated as content from outside. Streamdown parses it and draws it as it streams, and
// three things of pine's own replace its defaults, which are not safe here (a picture at any
// address loaded by itself, a button that downloads, links opened by the page):
//
//   - CLEAN, the rule set the text is cleaned with: no scripts, styles, forms, frames, svg, media
//     tags, no style, class or id attributes, and links only to http(s) and mailto. Pictures in
//     the text itself (`data:`) are kept, which GitHub's rules, Streamdown's default, drop;
//   - Link: web links open in the owner's browser, only for http(s), with no href that the page
//     could follow, and their address beside them whenever their words are not the address itself.
//     In owner chats (`where.localFiles`), validated workspace-relative file paths open in the
//     conversation's CodePanel Files view (never via direct OS execution); guest/shared views stay
//     plain text;
//   - Picture: one at a web address is never fetched because an answer contains it. It is a line
//     to click, and then the daemon fetches it (the page's own policy allows no address on the
//     web). One at a path is shown from the agent's workspace, through the daemon; a `data:` png,
//     jpeg, gif or webp is shown as it is. Nothing else, and no download button.
//     A sound is a line of its own (components/sound.tsx). It plays by itself only where it is a
//     file the daemon serves and its answer arrived while the owner was looking (`arrived`), as
//     in the terminal UI: never one from earlier, and one at a web address only after its click.
//
// A code block for a shell (```bash and the like, runnable.ts) has a Run button beside its copy
// button: the owner's click types it into the conversation's terminal (Terminal.tsx), exactly as
// it is shown, and never one that holds a character that does not show as itself. Nothing runs
// without that click, and a block still being written has no button.
//
// When Streamdown is upgraded, read its defaults again (`defaultRehypePlugins`, the components
// it draws, its controls) and run the desktop suite: its markdown test fails without each of the three.
import { createCodePlugin } from "@streamdown/code";
import type { HighlightResult } from "@streamdown/code";
import { ArrowRightIcon, ChevronRightIcon, FileCodeIcon, FilmIcon, PlayIcon, RotateCwIcon } from "lucide-react";
import { Children, createContext, Fragment, isValidElement, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import type { GrammarState } from "shiki/core";
import { CLEAN, resolveMarkdownMediaPath, safeLocalFilePath } from "./markdown-clean.ts";
export { CLEAN };
import { Block, type BlockProps, Streamdown, useIsCodeFenceIncomplete, type Components, type ControlsConfig, type ExtraProps } from "streamdown";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "@/components/ui/code-block";
import { ImageLightboxAttachment, ImageLightboxTrigger } from "@/components/image-lightbox";
import { DiffBlock } from "@/components/diff-block";
import { MarkdownBlock } from "@/components/markdown-block";
import { MermaidBlock } from "@/components/mermaid-block";
import { PINE_CODE_THEME } from "@/lib/code-theme";
import { getLoadedHighlighter, hasFastHighlighter, loadHighlighter, type LineHighlighter } from "@/lib/highlighter";
import { needsRawHtml, parsePlainParagraph, parseStandaloneFence } from "@/lib/markdown-fast";
import { canPreviewMarkdown } from "@/lib/markdown-preview";
import { isMermaidLanguage, looksLikeMermaid } from "@/lib/mermaid-safe";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Checkbox } from "@/components/ui/checkbox";
import { Kbd } from "@/components/ui/kbd";
import { ScrollContent } from "@/components/scroll-content";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCaption, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fileIconOf } from "@/components/file-icon";
import { Pulse } from "@/components/pulse";
import { type Heard, Sound } from "@/components/sound";
import { cn } from "@/lib/utils";
import { SHARE_MEDIA_PREFIX } from "../../src/live-links.ts";
import { api, bytesOf, media, mediaSrcSet } from "./api.ts";
import { bridge } from "./bridge.ts";
import { mediaKind, store, useSignal } from "./model.ts";
import { SHELLS } from "./runnable.ts";
import { canShareText, shareUrl } from "./share.ts";
import { remoteAgentName } from "./peer-names.ts";
import { baseName, errText, isFolderPath, localAddress, short, splitLinksAndMentions } from "./text.ts";
import { contextMenu } from "@/components/page-menu";
import { lightboxActions, onMediaContextMenu } from "./media-menu.ts";

interface HastNode {
	type: string;
	tagName?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
}

/**
 * Footnotes as GFM writes them: a section with a heading meant for screen readers alone, which CLEAN
 * would leave as a heading for everyone, since it takes the class that hides it. The heading goes and a
 * separator stands in its place, above the notes. It runs before CLEAN, which takes away the marks it
 * goes by; it only removes, so an answer that imitates the section gains nothing.
 */
function quietFootnotes() {
	const walk = (node: HastNode) => {
		if (node.tagName === "section" && node.properties?.dataFootnotes !== undefined) {
			node.children = (node.children ?? []).map((child) => (child.tagName === "h2" && child.properties?.id === "footnote-label" ? { type: "element", tagName: "hr", properties: {}, children: [] } : child));
		}
		node.children?.forEach(walk);
	};
	return walk;
}

/**
 * A task list's item (`- [x] done`) as GFM writes it: a checkbox input in front of the item's words,
 * which CLEAN takes away with every input. Its state goes onto the item instead (`data-task`), which
 * the item draws as the stock Checkbox, read only. It only moves a done/to-do mark, so raw HTML that
 * imitates it gains a drawn box and nothing more.
 */
function taskBoxes() {
	const isBox = (node: HastNode) => node.tagName === "input" && node.properties?.type === "checkbox";
	const walk = (node: HastNode) => {
		if (node.tagName === "li") {
			const first = node.children?.find((child) => child.type === "element");
			const box = first && isBox(first) ? first : first?.tagName === "p" ? first.children?.find(isBox) : undefined;
			if (box) {
				node.properties = { ...node.properties, dataTask: box.properties?.checked ? "done" : "todo" };
				const drop = (parent: HastNode) => (parent.children = parent.children?.filter((child) => child !== box));
				drop(node);
				if (first && first !== box) drop(first);
			}
		}
		node.children?.forEach(walk);
	};
	return walk;
}

const REHYPE_RAW = [rehypeRaw, quietFootnotes, taskBoxes, [rehypeSanitize, CLEAN]] as const;
const REHYPE_PLAIN = [quietFootnotes, taskBoxes, [rehypeSanitize, CLEAN]] as const;

const isWeb = (url: string) => /^https?:\/\//i.test(url);
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,/i;

export interface Where {
	agent: string;
	session?: string;
	/** The folder of a conversation that is still a draft (`Tab.viewFolder`), for the pictures of a file shown beside it. */
	folder?: string;
	/** Directory of the Markdown file being previewed (POSIX-relative, e.g. `classes`), so relative media and links resolve beside the file. */
	baseDir?: string;
	/** Set when previewing a Markdown file from Pine's home Files tab so relative media loads via `media.home`. */
	home?: boolean;
	/** A name for this answer that stays the same while the page lives: a sound of it that plays is found again by it. */
	id?: string;
	/** On an answer that arrived while the owner was looking at its conversation: its first sound plays by itself, once. */
	arrived?: Heard;
	/** Set inside a Pine guest LiveShareTab so `__pine_share__/` media fetches via `/shares/remote/<shareId>/media`. */
	shareId?: string;
	/** Set inside the web browser GuestConversation iframe so `__pine_share__/` media fetches via `/share/media/<ref>`. */
	guestShare?: boolean;
	/** Owner chat only: allow safe workspace-relative file links to open in the conversation's CodePanel. */
	localFiles?: boolean;
}

/** Whose workspace a path in the answer is in: a context, so that the components below stay the same for every answer. */
const WhereContext = createContext<Where | undefined>(undefined);
/** Where a link that is not a web address goes, for text that is pine's own (the manual: a link to another of its files). Unset in an answer. */
const FollowContext = createContext<Follow | undefined>(undefined);
/** Nesting depth of embedded Markdown previews so inner markdown fences stay plain code blocks. */
const MarkdownDepthContext = createContext(0);

/** Links of text that is pine's own: which of them it takes (`can`), and where one goes (`go`). */
export interface Follow {
	can: (href: string) => boolean;
	go: (href: string) => void;
}

type Node = ExtraProps["node"];
const textOf = (node: Node | { type: string; value?: string; children?: unknown[] }): string => {
	if (!node) return "";
	if (node.type === "text") return (node as { value?: string }).value ?? "";
	return ((node as { children?: Node[] }).children ?? []).map(textOf).join("");
};

/**
 * What makes a link without an href one all the same. By default (`store.openLinks === "pine"`), a click opens a
 * web page in the conversation's browser and a modifier-click (⌘, Ctrl or ⌥) opens it in the owner's own browser;
 * when set to `"browser"`, those swap. Where agents use the owner's own browser (`ownBrowser`, `defaults.browser`
 * = chrome) a click still opens there. Addresses on this computer or the local network still open in the owner's
 * own browser on any click (including modifier-click), and reach the conversation's browser only through the
 * right-click menu. Enter, once it has the focus, opens it as a plain click does; it takes the focus in the order
 * of the page, with the stock focus ring. See `store.openLink`.
 */
function linkHandlers(url: string, where: Where | undefined) {
	const agent = where?.agent ?? "";
	const open = (modified: boolean) => {
		const outside = (store.openLinks === "browser") !== modified;
		if (!where || outside) void bridge.open(url);
		else store.openLink(agent, where.session, url, "click");
	};
	return {
		role: "link",
		tabIndex: 0,
		onClick: (e: React.MouseEvent) => {
			e.preventDefault();
			open(e.metaKey || e.ctrlKey || e.altKey);
		},
		onKeyDown: (e: React.KeyboardEvent) => {
			if (e.key !== "Enter") return;
			e.preventDefault();
			open(e.metaKey || e.ctrlKey || e.altKey);
		},
		onContextMenu: (e: React.MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			void linkMenu(url, where);
		},
	};
}
const FOCUS = "rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring";
const LINK_CLASS = cn("cursor-pointer text-primary underline decoration-primary/40 underline-offset-2 wrap-anywhere", FOCUS);

async function linkMenu(url: string, where: Where | undefined): Promise<void> {
	const local = localAddress(url);
	const tab = where ? store.answerTab(where.agent, where.session) : undefined;
	const picked = await contextMenu([
		{ id: "pine", label: local ? `Open in Pine's Browser (lets the agent reach ${local})` : "Open in Pine's Browser", enabled: Boolean(tab) },
		{ id: "outside", label: "Open in Your Browser" },
		{ id: "sep", label: "", separator: true },
		{ id: "copy", label: "Copy Address" },
		...(canShareText() ? [{ id: "share", label: "Share Link…" }] : []),
	]);
	if (picked === "pine" && where) store.openLink(where.agent, where.session, url, "inPine");
	else if (picked === "outside") void bridge.open(url);
	else if (picked === "copy") void navigator.clipboard.writeText(url).then(() => store.flash("Copied the address."), () => store.flash("Could not copy the address.", "warn"));
	else if (picked === "share") void shareUrl(url);
}

async function fileLinkMenu(file: string, where: Where): Promise<void> {
	const picked = await contextMenu([
		{ id: "open", label: "Open in Files" },
		{ id: "sep", label: "", separator: true },
		{ id: "copy", label: "Copy Path" },
	]);
	if (picked === "open") store.openCodeFile(where.agent, where.session, file);
	else if (picked === "copy") void navigator.clipboard.writeText(file).then(() => store.flash("Copied the path."), () => store.flash("Could not copy the path.", "warn"));
}

function fileLinkHandlers(file: string, where: Where) {
	const open = () => store.openCodeFile(where.agent, where.session, file);
	return {
		role: "link",
		tabIndex: 0,
		onClick: (e: React.MouseEvent) => {
			e.preventDefault();
			open();
		},
		onKeyDown: (e: React.KeyboardEvent) => {
			if (e.key !== "Enter") return;
			e.preventDefault();
			open();
		},
		onContextMenu: (e: React.MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			void fileLinkMenu(file, where);
		},
	};
}

// Even a picture inside emphasis can turn into a button, a player or a retry action.
function hasPicture(node: HastNode): boolean {
	return node.tagName === "img" || Boolean(node.children?.some(hasPicture));
}

function Link({ href, children, node }: React.ComponentProps<"a"> & ExtraProps) {
	const where = useContext(WhereContext);
	const follow = useContext(FollowContext);
	const url = typeof href === "string" ? href : "";
	const shown = textOf(node).trim();
	// A place in the answer itself, as a footnote's number is: its words alone. The way back from a note
	// to where it was called is no words at all.
	if (url.startsWith("#user-content-fnref-")) return null;
	const media = node && hasPicture(node);
	if (follow && url && !url.startsWith("#user-content-") && follow.can(url)) {
		const go = (e: React.SyntheticEvent) => (e.preventDefault(), follow.go(url));
		return <>{media ? children : null}<a data-follow={url} role="link" tabIndex={0} className={LINK_CLASS} onClick={go} onKeyDown={(e) => e.key === "Enter" && go(e)}>{media ? url : children}</a></>;
	}
	if (url.startsWith("#")) return <>{children}</>;
	if (!isWeb(url)) {
		const file = where?.localFiles && where.agent && where.session && !where.shareId && !where.guestShare ? safeLocalFilePath(url, where.baseDir) : undefined;
		if (file && where) {
			const plain = !media && (shown === file || shown === url || shown === `./${file}`);
			const on = fileLinkHandlers(file, where);
			return (
				<>
					{media ? children : <a data-file={file} title={file} className={LINK_CLASS} {...on}>{children}</a>}
					{plain ? null : (
						<span data-target="" className={cn("ml-1 inline cursor-pointer font-mono text-xs text-muted-foreground wrap-anywhere", FOCUS)} title={file} {...on}>
							<ArrowRightIcon className="mr-1 inline size-3" aria-hidden />
							{short(file, 72)}
						</span>
					)}
				</>
			);
		}
		return <span>{url && shown !== url ? <>{children} ({url})</> : children}</span>;
	}
	const plain = !media && (shown === url || shown === url.replace(/^https?:\/\//, "").replace(/\/$/, ""));
	const on = linkHandlers(url, where);
	return (
		<>
			{media ? children : <a data-href={url} title={url} className={LINK_CLASS} {...on}>{children}</a>}
			{/* Beside the link, not inside it: it is the address in plain letters, not more of the link's words.
			    It flows with the sentence: a line of its own would cut the link off from where it leads. */}
			{plain ? null : (
				<span data-target="" className={cn("ml-1 inline cursor-pointer font-mono text-xs text-muted-foreground wrap-anywhere", FOCUS)} title={url} {...on}>
					<ArrowRightIcon className="mr-1 inline size-3" aria-hidden />
					{short(url.replace(/^https?:\/\//, ""), 72)}
				</span>
			)}
		</>
	);
}

/** A file or folder named in a sent message: its own name, with the whole path as the hint. */
function PathChip({ path }: { path: string }) {
	const Icon = fileIconOf(baseName(path), isFolderPath(path));
	return (
		<span data-slot="path-chip" title={path} className="inline-flex max-w-full items-center gap-1 rounded-sm bg-foreground/10 px-1 align-bottom font-medium">
			<Icon className="size-3.5 shrink-0" aria-hidden="true" />
			<span className="truncate">{baseName(path)}</span>
		</span>
	);
}

/**
 * Plain text with `http(s)://` web addresses made clickable and `@handle` mentions highlighted,
 * without parsing Markdown. Used for human chat messages so pasted code, `#` comments and `>`
 * lines stay verbatim while links open and offer the same context menu as links in answers.
 */
export function LinkedText({ text, where }: { text: string; where?: Where }) {
	const segments = useMemo(() => splitLinksAndMentions(text), [text]);
	if (segments.length === 1 && !segments[0].href && !segments[0].mention && !segments[0].path) return <>{text}</>;
	return (
		<>
			{segments.map((seg, i) =>
				seg.href ? (
					<a key={i} data-href={seg.href} title={seg.href} className={LINK_CLASS} {...linkHandlers(seg.href, where)}>
						{seg.text}
					</a>
				) : seg.path ? (
					<PathChip key={i} path={seg.path} />
				) : seg.mention ? (
					<span key={i} data-mention="" title={seg.text.includes("@", 1) ? seg.text : undefined} className="font-medium text-info">
						{seg.text.includes("@", 1) ? `@${remoteAgentName(seg.text.slice(1)) ?? seg.text.slice(1)}` : seg.text}
					</span>
				) : (
					<Fragment key={i}>{seg.text}</Fragment>
				),
			)}
		</>
	);
}

/** How a picture, a video or a sound is drawn, in an answer and in a conversation: never wider than its place. */
export const MEDIA = {
	box: { image: "block max-w-md", video: "block max-w-lg", audio: "block max-w-md" },
	image: "block max-h-80 max-w-full cursor-zoom-in rounded-md border",
	video: "block max-h-90 max-w-full rounded-md bg-black",
	cap: "mt-1 block text-xs wrap-anywhere text-muted-foreground",
};

/** Clickable image attachment card (stock `Attachment`) that opens enlarged in a zoomable, annotatable lightbox dialog. */
export function ImageAttachment({ src, alt = "", ariaLabel, size, orientation = "vertical", className }: { src: string; alt?: string; ariaLabel?: string; size?: "default" | "sm" | "xs"; orientation?: "horizontal" | "vertical"; className?: string }) {
	const where = useContext(WhereContext);
	const actions = lightboxActions(src, where);
	const srcSet = mediaSrcSet(src);
	return (
		<ImageLightboxAttachment
			src={src}
			srcSet={srcSet}
			sizes={srcSet ? (size === "xs" ? "auto, 48px" : size === "sm" ? "auto, 96px" : "auto, 120px") : undefined}
			alt={alt}
			ariaLabel={ariaLabel}
			size={size}
			orientation={orientation}
			className={className}
			onContextMenu={onMediaContextMenu("image", src)}
			{...actions}
		/>
	);
}

/** Clickable image that opens enlarged in a zoomable, annotatable lightbox dialog. */
export function ImageLightbox({ src, alt = "", ariaLabel, draggable }: { src: string; alt?: string; ariaLabel?: string; draggable?: boolean }) {
	const where = useContext(WhereContext);
	const actions = lightboxActions(src, where);
	const srcSet = mediaSrcSet(src);
	return (
		<ImageLightboxTrigger
			src={src}
			srcSet={srcSet}
			sizes={srcSet ? "(max-width: 480px) 92vw, 448px" : undefined}
			alt={alt}
			ariaLabel={ariaLabel}
			draggable={draggable}
			imageClassName={MEDIA.image}
			onContextMenu={onMediaContextMenu("image", src)}
			{...actions}
		/>
	);
}

/**
 * Inline video player with mobile-safe defaults (`playsInline`) and recovery: a transient
 * disconnect or app-resume race leaves `<video>` stuck in `MEDIA_ERR_SRC_NOT_SUPPORTED`, so it
 * shows a retry card instead of Android WebView's broken poster and reloads automatically when
 * the daemon connection returns.
 */
export function Video({ src, className = MEDIA.video, preload = "metadata", onContextMenu }: { src: string; className?: string; preload?: "none" | "metadata" | "auto"; onContextMenu?: React.MouseEventHandler<HTMLElement> }) {
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [prevSrc, setPrevSrc] = useState(src);
	const ref = useRef<HTMLVideoElement>(null);
	if (src !== prevSrc) {
		setPrevSrc(src);
		setFailed(false);
		setAttempt(0);
	}

	const retry = useCallback(() => {
		setFailed(false);
		setAttempt((n) => n + 1);
	}, []);

	useSignal("reconnected", () => {
		if (failed || ref.current?.error) retry();
	});

	if (failed) {
		const offline = !bridge.onGuestShare && !store.connected;
		return (
			<span
				data-slot="video-error"
				onContextMenu={onContextMenu}
				className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
			>
				<FilmIcon className="size-4 shrink-0" />
				<span>{offline ? "Waiting to reconnect…" : "Could not play video"}</span>
				{offline ? null : (
					<Button
						variant="outline"
						size="xs"
						onClick={(e) => {
							e.stopPropagation();
							retry();
						}}
					>
						<RotateCwIcon data-icon="inline-start" />
						Retry
					</Button>
				)}
			</span>
		);
	}

	return (
		<video
			ref={ref}
			key={attempt}
			className={className}
			src={src}
			controls
			playsInline
			preload={preload}
			onLoadedMetadata={() => setFailed(false)}
			onError={() => setFailed(true)}
			onContextMenu={onContextMenu}
		/>
	);
}

export const MAX_GUEST_MEDIA_BYTES = 30 * 1024 * 1024;
export const GUEST_MEDIA_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v";

const ALLOWED_GUEST_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const ALLOWED_GUEST_VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);

/** Classify an attached file for P2P shared-room uploads (`"image"` | `"video"`), falling back to extension when OS/browser leaves `file.type` blank (common for `.mov`). */
export function guestMediaKind(file: { type: string; name: string }): "image" | "video" | undefined {
	const mime = file.type.trim().toLowerCase();
	if (ALLOWED_GUEST_IMAGE_TYPES.has(mime)) return "image";
	if (ALLOWED_GUEST_VIDEO_TYPES.has(mime)) return "video";
	const byName = mediaKind(file.name);
	if (!mime && (byName === "image" || byName === "video")) return byName;
	return undefined;
}

/** Render a shared-room image, video, or audio attachment consistently across host, desktop guest, and web guest views. */
export function SharedMedia({ src, kind, alt = "", ariaLabel }: { src: string; kind?: "image" | "video" | "audio"; alt?: string; ariaLabel?: string }) {
	let resolved = kind ?? mediaKind(alt);
	if (!resolved) {
		try {
			resolved = mediaKind(decodeURIComponent(src.split(/[?#]/)[0]));
		} catch {
			resolved = mediaKind(src.split(/[?#]/)[0]);
		}
	}
	if (resolved === "video") {
		return (
			<div className={MEDIA.box.video}>
				<Video className={MEDIA.video} src={src} onContextMenu={onMediaContextMenu("video", src)} />
			</div>
		);
	}
	if (resolved === "audio") {
		return (
			<div className={MEDIA.box.audio}>
				<Sound src={src} name={alt || "audio"} onContextMenu={onMediaContextMenu("audio", src)} />
			</div>
		);
	}
	return (
		<div className={MEDIA.box.image}>
			<ImageLightbox src={src} alt={alt} ariaLabel={ariaLabel ?? "Enlarge image"} />
		</div>
	);
}

function Player({ kind, src, alt, sound }: { kind: "image" | "video" | "audio"; src: string; alt: string; sound?: { id?: string; name: string; bytes: () => Promise<ArrayBuffer>; auto?: Heard } }) {
	// A sound says its name in its own line.
	if (kind === "audio") return <span className={cn("my-2.5", MEDIA.box.audio)}><Sound src={src} name={alt || sound?.name || "sound"} id={sound?.id} bytes={sound?.bytes} auto={sound?.auto} onContextMenu={onMediaContextMenu("audio", src)} /></span>;
	return (
		<span className={cn("my-2.5", MEDIA.box[kind])}>
			{kind === "image" ? <ImageLightbox src={src} alt={alt} draggable={false} /> : <Video className={MEDIA.video} src={src} onContextMenu={onMediaContextMenu("video", src)} />}
			{alt ? <span className={MEDIA.cap}>{alt}</span> : null}
		</span>
	);
}

/** A line to click instead of a picture: the address is shown, and nothing is fetched before the click. */
function Remote({ url, alt }: { url: string; alt: string }) {
	const [state, setState] = useState<{ loading?: boolean; error?: string; got?: { kind: "image" | "video" | "audio"; src: string; sound: { name: string; bytes: () => Promise<ArrayBuffer>; auto: Heard } } }>({});
	// Own the URL even if the line disappears between the response and React's next commit.
	const request = useRef<{ src?: string }>(undefined);
	useEffect(() => () => {
		if (request.current?.src) URL.revokeObjectURL(request.current.src);
		request.current = undefined;
	}, []);
	if (state.got) return <Player kind={state.got.kind} src={state.got.src} alt={alt} sound={state.got.sound} />;
	const kind = mediaKind(url.split(/[?#]/)[0]) ?? "image";
	const load = async () => {
		if (request.current) return;
		const pending: { src?: string } = {};
		request.current = pending;
		setState({ loading: true });
		try {
			const got = await api.fetchImage(url);
			if (request.current !== pending) return;
			const kind = got.mime.startsWith("video/") ? "video" : got.mime.startsWith("audio/") ? "audio" : "image";
			const blob = new Blob([bytesOf(got.base64)], { type: got.mime });
			// The click asked for it: a sound that was loaded plays, as it does in the terminal UI.
			pending.src = URL.createObjectURL(blob);
			setState({ got: { kind, src: pending.src, sound: { name: baseName(url.split(/[?#]/)[0]), bytes: () => blob.arrayBuffer(), auto: { heard: false } } } });
		} catch (err) {
			if (request.current !== pending) return;
			request.current = undefined;
			setState({ error: errText(err) });
		}
	};
	const label = state.loading ? "Loading" : state.error ? "Retry" : `Load ${kind === "image" ? "picture" : kind}`;
	return (
		<span className="inline-flex max-w-full flex-col items-start gap-1 align-middle">
			<Button variant="outline" size="xs" data-remote={url} title={url} className="max-w-full" disabled={state.loading} onClick={() => void load()}>
				{state.loading ? <Pulse label="Loading" data-icon="inline-start" /> : null}
				<span className="truncate">{label} · {short(url, 90)}</span>
			</Button>
			{state.error ? <span role="status" className="text-xs wrap-anywhere text-muted-foreground">{state.error}</span> : null}
		</span>
	);
}

function Picture({ src, alt, node }: React.ComponentProps<"img"> & ExtraProps) {
	const where = useContext(WhereContext);
	const url = typeof src === "string" ? src : "";
	const words = alt ?? "";
	if (isWeb(url)) return <Remote key={url} url={url} alt={words} />;
	if (DATA_IMAGE.test(url)) return <Player kind="image" src={url} alt={words} />;
	if (url.startsWith(SHARE_MEDIA_PREFIX)) {
		const token = url.slice(SHARE_MEDIA_PREFIX.length).split(/[?#]/)[0];
		const kind = mediaKind(token);
		if (kind && token) {
			const ref = token.startsWith("ws-") ? `ws:${token.slice(3)}` : `share:${token}`;
			const resolvedSrc = where?.guestShare
				? `${bridge.mediaBase ?? "pine-media://daemon"}/share/media/${encodeURIComponent(ref)}`
				: where?.shareId
					? media.remoteShare(where.shareId, ref)
					: media.share(token);
			const sound =
				kind === "audio"
					? {
							id: where?.id && `${where.id}:${node?.position?.start.offset ?? token}`,
							name: baseName(token),
							bytes: async () => (await fetch(resolvedSrc)).arrayBuffer(),
							auto: where?.arrived,
						}
					: undefined;
			return <Player kind={kind} src={resolvedSrc} alt={words} sound={sound} />;
		}
	}
	if (where && !where.shareId && !where.guestShare && url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) {
		const clean = url.split(/[?#]/)[0];
		const kind = mediaKind(clean);
		let file = clean;
		try {
			file = decodeURIComponent(clean);
		} catch {
			// as written
		}
		const resolved = resolveMarkdownMediaPath(file, where.baseDir);
		if (kind && resolved) {
			if (where.home) {
				const safeHome = safeLocalFilePath(clean, where.baseDir);
				if (safeHome) {
					const src = media.home(safeHome);
					const sound = kind === "audio" ? { id: where.id && `${where.id}:${node?.position?.start.offset ?? safeHome}`, name: baseName(safeHome), bytes: async () => (await fetch(src)).arrayBuffer(), auto: where.arrived } : undefined;
					return <Player kind={kind} src={src} alt={words} sound={sound} />;
				}
			} else if (where.agent) {
				// Where in the answer it stands tells two sounds of one answer apart.
				const sound = kind === "audio" ? { id: where.id && `${where.id}:${node?.position?.start.offset ?? resolved}`, name: baseName(resolved), bytes: async () => (await api.workspaceSound(where.agent, resolved, where.session, where.folder)).buffer, auto: where.arrived } : undefined;
				return <Player kind={kind} src={media.workspace(where.agent, resolved, where.session, where.folder)} alt={words} sound={sound} />;
			}
		}
	}
	return <>{words || url}</>;
}

/** A folded part written as raw HTML (`<details>`), drawn as shadcn's Collapsible. `open` in the text is
 *  where it starts; from then on it is the reader's, and it stays as they left it while the text grows,
 *  since the component is the same on every render (COMPONENTS is a constant) and keeps its own state. */
function Details({ open, children }: React.ComponentProps<"details"> & ExtraProps) {
	const parts = Children.toArray(children);
	const summary = parts.find((part) => isValidElement<ExtraProps>(part) && part.props.node?.tagName === "summary");
	return (
		<Collapsible defaultOpen={open !== undefined && open !== false} data-details="" className="my-3 rounded-lg border px-3">
			{summary ?? <Summary>Details</Summary>}
			<CollapsibleContent className="pb-2.5">{parts.filter((part) => part !== summary)}</CollapsibleContent>
		</Collapsible>
	);
}

function Summary({ children, node }: React.ComponentProps<"summary"> & ExtraProps) {
	const label = useId();
	// Keep the whole heading clickable, with the link and media targets above it as siblings.
	return (
		<div className="relative flex items-start gap-1 py-2 font-medium text-muted-foreground select-none hover:text-foreground">
			<CollapsibleTrigger aria-labelledby={label} className={cn("group absolute inset-0 flex cursor-pointer items-start py-2", FOCUS)}>
				<span className="flex h-lh items-center">
					<ChevronRightIcon className="size-4 transition-transform group-data-panel-open:rotate-90" aria-hidden />
				</span>
			</CollapsibleTrigger>
			<span id={label} className="pointer-events-none relative min-w-0 ps-5 [&_:is(a,button,video,[role=link])]:pointer-events-auto">
				{node && !textOf(node).trim() && !hasPicture(node) ? "Details" : children}
			</span>
		</div>
	);
}

/** Inline code is scaled to match the surrounding sans x-height; a block is the stock Code Block (AnswerCode). */
function Code(props: React.ComponentProps<"code"> & ExtraProps) {
	if (!("data-block" in props)) {
		const { node: _, className, ...rest } = props;
		return (
			<code
				data-streamdown="inline-code"
				className={cn("rounded border border-border/60 bg-muted px-1.5 py-0.5 font-mono text-[0.86em] tracking-normal wrap-anywhere", className)}
				{...rest}
			/>
		);
	}
	const language = /(?:^|\s)language-(\S+)/.exec(props.className ?? "")?.[1]?.toLowerCase() ?? "";
	const meta = (props as { metastring?: unknown }).metastring;
	const title = typeof meta === "string" ? /\btitle=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(meta) : null;
	return <AnswerCode code={textOf(props.node).replace(/\n$/, "")} language={language} file={(title?.[1] ?? title?.[2] ?? title?.[3])?.trim() || undefined} />;
}

/** Bounded LRU cache of rendered code lines keyed by `language\0code` so re-renders and tab switches skip re-tokenizing. */
const CODE_LINES_CACHE = new Map<string, ReactNode[]>();
const CODE_LINES_MAX = 400;
function getCachedCodeLines(key: string): ReactNode[] | undefined {
	const hit = CODE_LINES_CACHE.get(key);
	if (!hit) return undefined;
	// Refresh LRU order
	CODE_LINES_CACHE.delete(key);
	CODE_LINES_CACHE.set(key, hit);
	return hit;
}
function cacheCodeLines(key: string, lines: ReactNode[]): void {
	if (CODE_LINES_CACHE.size >= CODE_LINES_MAX) {
		const oldest = CODE_LINES_CACHE.keys().next().value;
		if (oldest !== undefined) CODE_LINES_CACHE.delete(oldest);
	}
	CODE_LINES_CACHE.set(key, lines);
}

function tokensToLines(result: HighlightResult): ReactNode[] {
	return result.tokens.map((line) =>
		line.map((token, i) => {
			const raw = token.htmlStyle as Record<string, string> | undefined;
			if (!raw) return token.content;
			const color = raw.color;
			const fontStyle = raw["--shiki-dark-font-style"] ?? raw["font-style"];
			const fontWeight = raw["--shiki-dark-font-weight"] ?? raw["font-weight"];
			const textDecoration = raw["--shiki-dark-text-decoration"] ?? raw["text-decoration"];
			if (!color && !fontStyle && !fontWeight && !textDecoration) return token.content;
			return (
				<span key={i} style={{ color, fontStyle, fontWeight, textDecoration }}>
					{token.content}
				</span>
			);
		}),
	);
}

/**
 * Highlights a code block's lines in pine's code colors (`PINE_CODE_THEME`):
 * - Completed blocks hit a bounded LRU cache in O(1) with zero Shiki work.
 * - Common languages (`lib/highlighter.tsx`) stream incrementally line-by-line via Shiki grammar
 *   state (O(1) per streamed line, synchronous once loaded, zero flash and zero fence-close stall).
 * - Rarer languages fall back to `@streamdown/code` with a leading+trailing throttle and retain
 *   already-highlighted lines while new lines arrive so code never flashes back to plain text.
 */
function useCodeLines(code: string, language: string, incomplete: boolean): ReactNode[] {
	const fastSupported = language !== "" && hasFastHighlighter(language);
	const fallbackSupported = !fastSupported && language !== "" && PLUGINS.code.supportsLanguage(language as never);
	const key = fastSupported || fallbackSupported ? `${language}\0${code}` : "";
	const cached = !incomplete && key ? getCachedCodeLines(key) : undefined;

	// Fast incremental path (shiki/core JS engine with grammar state)
	const syncHl = fastSupported ? getLoadedHighlighter(language) : null;
	const [asyncHl, setAsyncHl] = useState<{ language: string; hl: LineHighlighter | null } | undefined>();
	const fastHl = syncHl ?? (asyncHl?.language === language ? asyncHl.hl : null);

	useEffect(() => {
		if (!fastSupported || syncHl || cached) return;
		let alive = true;
		void loadHighlighter(language).then((hl) => {
			if (alive) setAsyncHl({ language, hl });
		});
		return () => {
			alive = false;
		};
	}, [fastSupported, syncHl, cached, language]);

	const committedRef = useRef<{
		hl: LineHighlighter | null;
		text: string;
		lines: ReactNode[];
		state?: GrammarState;
	}>({ hl: null, text: "", lines: [] });

	// Fallback path (@streamdown/code for rare languages)
	const [fallback, setFallback] = useState<{ key: string; lines: ReactNode[] } | undefined>();
	const throttleRef = useRef<{ timer: number | undefined; lastAt: number }>({ timer: undefined, lastAt: 0 });

	useEffect(() => {
		if (!fallbackSupported || cached) return;
		let alive = true;
		const run = () => {
			throttleRef.current.timer = undefined;
			throttleRef.current.lastAt = performance.now();
			const finish = (tokens: HighlightResult) => {
				if (!alive) return;
				const built = tokensToLines(tokens);
				if (!incomplete) cacheCodeLines(key, built);
				setFallback({ key, lines: built });
			};
			const now = PLUGINS.code.highlight({ code, language: language as never, themes: CODE_THEMES, isIncomplete: incomplete }, finish);
			if (now) finish(now);
		};
		if (incomplete) {
			const elapsed = performance.now() - throttleRef.current.lastAt;
			const wait = elapsed >= 120 ? 0 : 120 - elapsed;
			if (throttleRef.current.timer !== undefined) window.clearTimeout(throttleRef.current.timer);
			throttleRef.current.timer = window.setTimeout(run, wait);
			return () => {
				alive = false;
				if (throttleRef.current.timer !== undefined) {
					window.clearTimeout(throttleRef.current.timer);
					throttleRef.current.timer = undefined;
				}
			};
		}
		run();
		return () => {
			alive = false;
		};
	}, [fallbackSupported, cached, key, code, language, incomplete]);

	return useMemo(() => {
		if (cached) return cached;

		if (fastSupported && fastHl) {
			let cur = committedRef.current;
			if (cur.hl !== fastHl || !code.startsWith(cur.text)) {
				cur = { hl: fastHl, text: "", lines: [] };
			}
			const end = code.lastIndexOf("\n") + 1;
			if (end > cur.text.length) {
				const res = fastHl.highlight(code.slice(cur.text.length, end - 1), cur.state);
				cur = {
					hl: fastHl,
					text: code.slice(0, end),
					lines: [...cur.lines, ...res.lines],
					state: res.state,
				};
			}
			committedRef.current = cur;
			const tail = code.slice(end);
			const lines = [...cur.lines, fastHl.highlight(tail, cur.state).lines[0]];
			if (!incomplete && key) cacheCodeLines(key, lines);
			return lines;
		}

		if (fallbackSupported) {
			if (fallback?.key === key) return fallback.lines;
			const rawLines = code.split("\n");
			// A streamed chunk can extend the last line or replace the whole block. Only reuse complete, unchanged lines.
			if (fallback && key.startsWith(fallback.key)) {
				const keep = fallback.lines.length - (key[fallback.key.length] === "\n" ? 0 : 1);
				if (keep > 0) return [...fallback.lines.slice(0, keep), ...rawLines.slice(keep)];
			}
			return rawLines;
		}

		return code.split("\n");
	}, [cached, fastSupported, fastHl, fallbackSupported, fallback, key, code, language, incomplete]);
}

/**
 * A block of code in an answer: unified diffs share `DiffBlock` with the Changes panel, Mermaid
 * diagrams draw as inert themed SVGs (`MermaidBlock`), Markdown fences (`md`/`markdown`/`mdx` at
 * top level) offer a one-click rendered preview (`MarkdownBlock`), and every other language uses
 * the stock Code Block with pine's highlighter theme (`PINE_CODE_THEME`).
 * A block of shell commands in a conversation also has a Run button, which runs it in a terminal of
 * this computer: where the app uses another machine's pine, there is none, and while the block is
 * still being written it waits.
 */
const AnswerCode = memo(function AnswerCode({ code, language, file, incomplete: incompleteProp }: { code: string; language: string; file?: string; incomplete?: boolean }) {
	const where = useContext(WhereContext);
	const depth = useContext(MarkdownDepthContext);
	const ctxIncomplete = useIsCodeFenceIncomplete();
	const incomplete = incompleteProp ?? ctxIncomplete;
	if (language === "diff" || language === "patch") return <DiffBlock text={code} language={language} file={file} />;
	if (isMermaidLanguage(language)) {
		const { onCopy, onShare, onAttach } = lightboxActions("", where);
		return <MermaidBlock code={code} language={language} file={file} incomplete={incomplete} onCopy={onCopy} onShare={onShare} onAttach={onAttach} />;
	}
	if ((language === "" || language === "flowchart") && looksLikeMermaid(code)) {
		const { onCopy, onShare, onAttach } = lightboxActions("", where);
		return <MermaidBlock code={code} language="mermaid" file={file} incomplete={incomplete} onCopy={onCopy} onShare={onShare} onAttach={onAttach} fallback={<HighlightedCode code={code} language={language} file={file} incomplete={incomplete} />} />;
	}
	if (canPreviewMarkdown(language, depth)) {
		return <AnswerMarkdown code={code} language={language} file={file} incomplete={incomplete} />;
	}
	return <HighlightedCode code={code} language={language} file={file} incomplete={incomplete} />;
});

const AnswerMarkdown = memo(function AnswerMarkdown({ code, language, file, incomplete: incompleteProp }: { code: string; language: string; file?: string; incomplete?: boolean }) {
	const where = useContext(WhereContext);
	const follow = useContext(FollowContext);
	const depth = useContext(MarkdownDepthContext);
	const ctxIncomplete = useIsCodeFenceIncomplete();
	const incomplete = incompleteProp ?? ctxIncomplete;
	const lines = useCodeLines(code, language, incomplete);
	// Drop `arrived` so audio inside a previewed markdown fence never auto-plays.
	const previewWhere = useMemo(
		() => (where ? { agent: where.agent, session: where.session, folder: where.folder, baseDir: where.baseDir, home: where.home, id: where.id } : undefined),
		[where?.agent, where?.session, where?.folder, where?.baseDir, where?.home, where?.id],
	);
	const renderPreview = useCallback(
		() => (
			<MarkdownDepthContext.Provider value={depth + 1}>
				<Markdown text={code} where={previewWhere} follow={follow} />
			</MarkdownDepthContext.Provider>
		),
		[code, depth, follow, previewWhere],
	);
	return <MarkdownBlock code={code} language={language} file={file} incomplete={incomplete} sourceLines={lines} renderPreview={renderPreview} />;
});

const HighlightedCode = memo(function HighlightedCode({ code, language, file, incomplete: incompleteProp }: { code: string; language: string; file?: string; incomplete?: boolean }) {
	const where = useContext(WhereContext);
	const ctxIncomplete = useIsCodeFenceIncomplete();
	const incomplete = incompleteProp ?? ctxIncomplete;
	const lines = useCodeLines(code, language, incomplete);
	const runnable = Boolean(where?.session) && SHELLS.has(language) && !store.remote;
	// The header names the file the block's opening line gives (```ts title="src/app.ts"), with a file's
	// icon as shadcn's example of Code Block shows one; otherwise the language, or "text", as shadcn's
	// Markdown example does.
	return (
		<CodeBlock data-language={language || undefined} data-shell={runnable || undefined}>
			<CodeBlockHeader>
				{file ? (
					<CodeBlockTitle title={file}>
						<FileCodeIcon />
						{file}
					</CodeBlockTitle>
				) : (
					<CodeBlockTitle>{language || "text"}</CodeBlockTitle>
				)}
				<CodeBlockActions>
					<CodeBlockCopyButton value={code} />
					{runnable && where?.session && !incomplete ? (
						<Button variant="ghost" size="icon-xs" data-run="" aria-label="Run in the terminal" title="Run in this conversation's terminal" onClick={() => store.runInTerminal(where.agent, where.session!, code)}>
							<PlayIcon />
						</Button>
					) : null}
				</CodeBlockActions>
			</CodeBlockHeader>
			<CodeBlockContent>
				{lines.map((line, i) => (
					<CodeBlockLine key={i}>{line}</CodeBlockLine>
				))}
			</CodeBlockContent>
		</CodeBlock>
	);
});

// A table is shadcn's Table, not Streamdown's own (a frame of its own that stops at 300 pixels and
// scrolls inside the conversation). It scrolls sideways in a ScrollArea, as shadcn scrolls sideways,
// rather than in Table's own container, whose scrollbar is the system's and covers the last row. A side
// with more of the table beyond it fades out (stock scroll-fade-x), which says there is more to see.
// Unlike stock, a cell's text goes onto more lines, between words only, so that a sentence in a cell
// is not one long line on a phone; an address or a piece of code is one long word, and breaks anywhere.
function AnswerTable({ node: _, className, ...props }: React.ComponentProps<"table"> & ExtraProps) {
	return (
		<ScrollArea className="*:data-[slot=scroll-area-viewport]:scroll-fade-x **:data-[slot=table-container]:overflow-visible">
			<ScrollContent className="min-w-fit">
				<Table className={cn("tabular-nums wrap-break-word [&_:is(a,code)]:wrap-anywhere", className)} {...props} />
			</ScrollContent>
			<ScrollBar orientation="horizontal" />
		</ScrollArea>
	);
}

function AnswerCell({ node: _, className, ...props }: React.ComponentProps<"td"> & ExtraProps) {
	return <TableCell className={cn("align-top whitespace-normal has-[a,code,[data-target]]:min-w-44", className)} {...props} />;
}

// Lists as shadcn's typography draws them: the marker outside, so that a wrapped line starts under the
// text and not under the bullet (Streamdown puts it inside, and makes a paragraph in an item inline,
// which runs an item's two paragraphs into one line).
function List({ node: _, className, ...props }: React.ComponentProps<"ul"> & ExtraProps) {
	return <ul className={cn("ml-6 list-disc [&>li]:mt-2", className)} {...props} />;
}

function NumberedList({ node: _, className, ...props }: React.ComponentProps<"ol"> & ExtraProps) {
	return <ol className={cn("ml-6 list-decimal [&>li]:mt-2", className)} {...props} />;
}

function ListItem({ node: _, className, children, ...props }: React.ComponentProps<"li"> & ExtraProps & { "data-task"?: "done" | "todo" }) {
	const task = props["data-task"];
	// A task: the stock Checkbox where the marker was, read only, centred on the first line of its words.
	if (task) {
		return (
			<li className={cn("-ms-6 flex list-none items-start gap-2", className)} {...props}>
				<span className="flex h-lh items-center">
					<Checkbox checked={task === "done"} readOnly aria-label={task === "done" ? "Done" : "To do"} />
				</span>
				<div className="min-w-0 flex-1 [&>p:not(:first-child)]:mt-2">{children}</div>
			</li>
		);
	}
	return (
		<li className={cn("[&>p:not(:first-child)]:mt-2", className)} {...props}>
			{children}
		</li>
	);
}

// A quote stays upright with slightly softer ink so long quoted passages remain comfortable to read
// in system sans without oblique fatigue.
function Quote({ node: _, className, ...props }: React.ComponentProps<"blockquote"> & ExtraProps) {
	return <blockquote className={cn("flex flex-col gap-2 border-s-2 ps-6 text-foreground/85", className)} {...props} />;
}

// Headings as shadcn's typography sets them, on the answer's own scale: the reading part is at the
// reading size, and each level stands a clear step above the next, not at Streamdown's fixed 30 pixels.
// A heading has more room above it than below (Streamdown's gap between blocks), so it reads with
// what it opens, apart from what it closes; h2 carries typography's rule under it.
const HEADING = {
	h1: "mt-10 text-2xl leading-tight font-semibold tracking-tight",
	h2: "mt-10 border-b pb-2 text-xl leading-tight font-semibold tracking-tight",
	h3: "mt-8 text-lg leading-snug font-semibold tracking-tight",
	h4: "mt-6 text-read font-semibold",
	h5: "mt-6 text-read font-medium",
	h6: "mt-6 text-read font-medium text-muted-foreground",
} as const;
function heading(Tag: keyof typeof HEADING) {
	return function Heading({ node: _, className, ...props }: React.ComponentProps<"h1"> & ExtraProps) {
		return <Tag className={cn("scroll-mt-4 text-balance", HEADING[Tag], className)} {...props} />;
	};
}

function KeyName({ node: _, ...props }: React.ComponentProps<"kbd"> & ExtraProps) {
	return <Kbd {...props} />;
}

/** Bold as <strong>, which says it matters, where Streamdown draws a span. */
function Strong({ node: _, ...props }: React.ComponentProps<"strong"> & ExtraProps) {
	return <strong className="font-semibold" {...props} />;
}

function Rule() {
	return <Separator />;
}

/** A section of the answer; the footnotes are secondary text, muted as a description is. */
function Section({ node: _, className, ...props }: React.ComponentProps<"section"> & ExtraProps & { "data-footnotes"?: unknown }) {
	return <section className={cn(props["data-footnotes"] !== undefined && "text-sm text-muted-foreground", className)} {...props} />;
}

/** A stock part drawn for an element of the answer, without the syntax tree Streamdown hands it. */
function bare<P extends object>(Part: React.ComponentType<P>) {
	return function Bare({ node: _, ...props }: P & ExtraProps) {
		return <Part {...(props as P)} />;
	};
}

const COMPONENTS: Components = {
	a: Link,
	img: Picture,
	details: Details,
	summary: Summary,
	code: Code,
	ul: List,
	ol: NumberedList,
	li: ListItem,
	blockquote: Quote,
	h1: heading("h1"),
	h2: heading("h2"),
	h3: heading("h3"),
	h4: heading("h4"),
	h5: heading("h5"),
	h6: heading("h6"),
	kbd: KeyName,
	strong: Strong,
	hr: Rule,
	section: Section,
	table: AnswerTable,
	thead: bare(TableHeader),
	tbody: bare(TableBody),
	tfoot: bare(TableFooter),
	tr: bare(TableRow),
	th: bare(TableHead),
	td: AnswerCell,
	caption: bare(TableCaption),
};
const CODE_THEMES: [typeof PINE_CODE_THEME, typeof PINE_CODE_THEME] = [PINE_CODE_THEME, PINE_CODE_THEME];
const PLUGINS = { code: createCodePlugin({ themes: CODE_THEMES }) };
const CONTROLS: ControlsConfig = { code: { copy: true, download: false }, table: false, mermaid: false, image: false };
const LINK_SAFETY = { enabled: false } as const;

// Streamdown draws every element with its own look, and a folded part written as raw HTML is
// Details above. `data-slot="markdown"` and `data-live` are what the tests look for.
const LOOK = "cursor-auto select-text wrap-break-word [--code-comment:var(--muted-foreground)]";

/**
 * Memoized block renderer for Streamdown that fast-paths standalone fenced code blocks and plain
 * prose paragraphs directly to React elements, and skips `rehype-raw` (`parse5`) on blocks without
 * `<` while preserving `quietFootnotes`, `taskBoxes`, and `rehype-sanitize(CLEAN)` everywhere.
 */
const FastBlock = memo(
	function FastBlock(props: BlockProps) {
		const { content, isIncomplete, dir } = props;
		const fence = parseStandaloneFence(content);
		if (fence) {
			return <AnswerCode code={fence.code} language={fence.language} file={fence.file} incomplete={Boolean(isIncomplete) || !fence.closed} />;
		}
		const plain = parsePlainParagraph(content);
		if (plain !== null) {
			return dir ? <p dir={dir}>{plain}</p> : <p>{plain}</p>;
		}
		const rehypePlugins = needsRawHtml(content) ? REHYPE_RAW : REHYPE_PLAIN;
		return <Block {...props} rehypePlugins={rehypePlugins as never} />;
	},
	(a, b) =>
		a.content === b.content &&
		a.isIncomplete === b.isIncomplete &&
		a.dir === b.dir &&
		a.index === b.index &&
		a.shouldNormalizeHtmlIndentation === b.shouldNormalizeHtmlIndentation &&
		a.components === b.components &&
		a.rehypePlugins === b.rehypePlugins &&
		a.remarkPlugins === b.remarkPlugins &&
		Boolean(a.animatePlugin) === Boolean(b.animatePlugin),
);

/** Markdown, drawn into the page. While `live`, the text grows; what the reader opened stays open. `follow` takes the
 *  links that are not web addresses, for text of pine's own: an answer has none, and its such links stay words. */
export const Markdown = memo(
	function Markdown({ text, where, live, follow }: { text: string; where?: Where; live?: boolean; follow?: Follow }): ReactNode {
		const stableWhere = useMemo(
			() =>
				where
					? {
							agent: where.agent,
							session: where.session,
							folder: where.folder,
							baseDir: where.baseDir,
							home: where.home,
							id: where.id,
							arrived: where.arrived,
							shareId: where.shareId,
							guestShare: where.guestShare,
							localFiles: where.localFiles,
						}
					: undefined,
			[where?.agent, where?.session, where?.folder, where?.baseDir, where?.home, where?.id, where?.arrived, where?.shareId, where?.guestShare, where?.localFiles],
		);
		return (
			<WhereContext.Provider value={stableWhere}>
				<FollowContext.Provider value={follow}>
					<Streamdown
						data-slot="markdown"
						data-live={live || undefined}
						className={LOOK}
						caret={live ? "block" : undefined}
						parseIncompleteMarkdown={Boolean(live)}
						BlockComponent={FastBlock}
						rehypePlugins={REHYPE_RAW as never}
						components={COMPONENTS}
						plugins={PLUGINS}
						controls={CONTROLS}
						linkSafety={LINK_SAFETY}
						shikiTheme={CODE_THEMES}
						isAnimating={Boolean(live)}
						lineNumbers={false}
					>
						{text}
					</Streamdown>
				</FollowContext.Provider>
			</WhereContext.Provider>
		);
	},
	(a, b) =>
		a.text === b.text &&
		a.live === b.live &&
		a.follow === b.follow &&
		a.where?.agent === b.where?.agent &&
		a.where?.session === b.where?.session &&
		a.where?.folder === b.where?.folder &&
		a.where?.baseDir === b.where?.baseDir &&
		a.where?.home === b.where?.home &&
		a.where?.id === b.where?.id &&
		a.where?.arrived === b.where?.arrived &&
		a.where?.shareId === b.where?.shareId &&
		a.where?.guestShare === b.where?.guestShare &&
		a.where?.localFiles === b.where?.localFiles,
);
