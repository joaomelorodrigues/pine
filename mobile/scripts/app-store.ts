// Submits an already-uploaded iOS build on App Store Connect to the App Store:
// checks that the release build is VALID, creates or reuses an editable App Store version,
// attaches the build, sets "What's New" (en-US), and (unless --no-submit) submits it to App Review
// through the reviewSubmissions API. Idempotent when the same version is already in review or live.
//
//   node scripts/app-store.ts --key AuthKey_ABC123DEFG.p8 --key-id ABC123DEFG --issuer-id <uuid> \
//     --version 0.96.0 --notes "Highlights..."
//
// The key may be given as content in ASC_KEY instead of --key (the workflow's secret), and the ids
// as ASC_KEY_ID and ASC_ISSUER_ID; the bundle id is --bundle-id, or IOS_BUNDLE_ID, or BUNDLE_ID.
// Node's own modules only; the key is never printed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { parseArgs } from "node:util";
import { BUNDLE_ID, privateKey, token, type Key } from "./testflight.ts";
import { iosVersion } from "./version-code.ts";

export type ReleaseType = "AFTER_APPROVAL" | "MANUAL";

const API = "https://api.appstoreconnect.apple.com";
const LOCALE = "en-US";
// App Store Connect takes at most 4000 characters of "What's New".
const NOTES_LIMIT = 4000;

const IN_FLIGHT = new Set([
	"WAITING_FOR_REVIEW",
	"IN_REVIEW",
	"PENDING_DEVELOPER_RELEASE",
	"PENDING_APPLE_RELEASE",
	"PROCESSING_FOR_APP_STORE",
	"PREORDER_READY_FOR_SALE",
	"WAITING_FOR_EXPORT_COMPLIANCE",
]);

const EDITABLE = new Set([
	"PREPARE_FOR_SUBMISSION",
	"DEVELOPER_REJECTED",
	"REJECTED",
	"METADATA_REJECTED",
	"INVALID_BINARY",
]);

export type Options = {
	key: Key;
	bundleId: string;
	/** CFBundleShortVersionString, X.Y.Z (a release from main, never a -next preview). */
	version: string;
	/** CFBundleVersion; defaults to iosVersion(version).build. */
	build?: string;
	/** App Store "What's New" (en-US), or a resolver given the currently live version string. */
	notes: string | ((liveVersion: string | undefined) => string);
	/** How Apple releases the version once approved. */
	releaseType?: ReleaseType;
	/** False prepares the version, build, and notes in App Store Connect without submitting. */
	submit?: boolean;
	/** Where the API answers: Apple's, or a stand-in in a test. */
	base?: string;
	now?: () => number;
	log?: (line: string) => void;
};

export type Result = {
	status: "live" | "in-review" | "prepared" | "submitted";
	version: string;
	build: string;
	liveVersion?: string;
};

type Resource = {
	type: string;
	id: string;
	attributes?: Record<string, unknown>;
	relationships?: Record<string, { data?: Resource | Resource[] | null }>;
};
type ApiErrorEntry = { status?: string; code?: string; title?: string; detail?: string };

function advice(status: number, errors: ApiErrorEntry[]): string {
	const codes = errors.map((e) => e.code ?? "").join(" ");
	if (status === 401) return "Check the key id, the issuer id and the key file: they must be one App Store Connect API key of the team, not revoked.";
	if (status === 403) return "The API key needs the Admin or App Manager role in App Store Connect (Users and Access > Integrations).";
	if (codes.includes("CONTRACT")) return "Accept the current agreements in App Store Connect (Business) and the Program License Agreement at developer.apple.com, then run this again.";
	if (status === 429) return "App Store Connect limits how often it is called: run this again later.";
	if (status >= 500) return "App Store Connect failed on its side: run this again later.";
	return "";
}

class ApiError extends Error {
	status: number;
	errors: ApiErrorEntry[];
	constructor(status: number, call: string, text: string) {
		let errors: ApiErrorEntry[] = [];
		try {
			errors = JSON.parse(text).errors ?? [];
		} catch {}
		const said = errors.map((e) => [e.code, e.detail ?? e.title].filter(Boolean).join(": ")).join("; ") || text.slice(0, 300);
		super([`App Store Connect answered ${status} to ${call}: ${said}.`, advice(status, errors)].filter(Boolean).join(" "));
		this.status = status;
		this.errors = errors;
	}
}

const versionState = (v: Resource) => String(v.attributes?.appStoreState ?? v.attributes?.appVersionState ?? "");

export async function submitToAppStore(options: Options): Promise<Result> {
	if (!/^\d+\.\d+\.\d+$/.test(options.version)) {
		throw new Error(`version must be a release X.Y.Z (not a preview), got "${options.version}".`);
	}
	const buildNumber = options.build ?? String(iosVersion(options.version).build);
	const releaseType: ReleaseType = options.releaseType ?? "AFTER_APPROVAL";
	const submit = options.submit ?? true;
	const base = options.base ?? API;
	const now = options.now ?? Date.now;
	const log = options.log ?? ((line: string) => console.log(line));

	async function call(method: string, path: string, body?: object): Promise<{ data?: Resource | Resource[] } | undefined> {
		const response = await fetch(base + path, {
			method,
			headers: { authorization: `Bearer ${token(options.key, now())}`, ...(body ? { "content-type": "application/json" } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		const text = await response.text();
		if (!response.ok) throw new ApiError(response.status, `${method} ${path.split("?")[0]}`, text);
		return text ? JSON.parse(text) : undefined;
	}
	const list = async (path: string) => ((await call("GET", path))?.data ?? []) as Resource[];
	const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

	const [app] = await list(`/v1/apps?${query({ "filter[bundleId]": options.bundleId })}`);
	if (!app) {
		throw new Error(`App Store Connect has no app with the bundle id ${options.bundleId} that this key can see.`);
	}

	const versions = await list(`/v1/apps/${app.id}/appStoreVersions?${query({ "filter[platform]": "IOS", limit: "20" })}`);
	const live = versions.find((v) => versionState(v) === "READY_FOR_SALE");
	const liveVersion = live ? String(live.attributes?.versionString ?? "") || undefined : undefined;

	if (liveVersion === options.version) {
		log(`Pine ${options.version} is already live on the App Store.`);
		return { status: "live", version: options.version, build: buildNumber, liveVersion };
	}

	const inFlight = versions.find((v) => IN_FLIGHT.has(versionState(v)));
	if (inFlight) {
		const inFlightVersion = String(inFlight.attributes?.versionString ?? "");
		const state = versionState(inFlight);
		if (inFlightVersion === options.version) {
			log(`Pine ${options.version} is already submitted to the App Store (${state}).`);
			return { status: "in-review", version: options.version, build: buildNumber, liveVersion };
		}
		throw new Error(`Pine ${inFlightVersion} is already ${state} in App Store Connect: wait for that review to finish or cancel it before submitting ${options.version}.`);
	}

	const buildQuery = query({
		"filter[app]": app.id,
		"filter[version]": buildNumber,
		"filter[preReleaseVersion.version]": options.version,
		"filter[preReleaseVersion.platform]": "IOS",
	});
	const [build] = await list(`/v1/builds?${buildQuery}`);
	if (!build) {
		throw new Error(`App Store Connect has no iOS build ${buildNumber} of ${options.version}: run the Release workflow with apps=ios for ${options.version} first.`);
	}
	const processing = String(build.attributes?.processingState ?? "");
	if (processing !== "VALID") {
		throw new Error(`Build ${buildNumber} of ${options.version} is not ready in App Store Connect (${processing || "unknown"}): wait for processing to finish, then run this again.`);
	}

	let versionResource = versions.find((v) => EDITABLE.has(versionState(v)));
	if (versionResource) {
		const currentVersion = String(versionResource.attributes?.versionString ?? "");
		const currentReleaseType = String(versionResource.attributes?.releaseType ?? "");
		if (currentVersion !== options.version || currentReleaseType !== releaseType) {
			await call("PATCH", `/v1/appStoreVersions/${versionResource.id}`, {
				data: {
					type: "appStoreVersions",
					id: versionResource.id,
					attributes: { versionString: options.version, releaseType },
				},
			});
		}
		log(`Using App Store version ${options.version} (${versionResource.id}).`);
	} else {
		const created = (await call("POST", "/v1/appStoreVersions", {
			data: {
				type: "appStoreVersions",
				attributes: { platform: "IOS", versionString: options.version, releaseType },
				relationships: { app: { data: { type: "apps", id: app.id } } },
			},
		}))?.data as Resource | undefined;
		if (!created?.id) throw new Error(`App Store Connect returned no version id when creating ${options.version}.`);
		versionResource = created;
		log(`Created App Store version ${options.version} (${versionResource.id}).`);
	}

	await call("PATCH", `/v1/appStoreVersions/${versionResource.id}/relationships/build`, {
		data: { type: "builds", id: build.id },
	});
	log(`Attached build ${buildNumber} (${build.id}).`);

	const resolvedNotes = (typeof options.notes === "function" ? options.notes(liveVersion) : options.notes).trim().slice(0, NOTES_LIMIT);
	if (resolvedNotes) {
		const localizations = await list(`/v1/appStoreVersions/${versionResource.id}/appStoreVersionLocalizations`);
		const enUs = localizations.find((l) => l.attributes?.locale === LOCALE);
		if (enUs) {
			await call("PATCH", `/v1/appStoreVersionLocalizations/${enUs.id}`, {
				data: { type: "appStoreVersionLocalizations", id: enUs.id, attributes: { whatsNew: resolvedNotes } },
			});
		} else {
			await call("POST", "/v1/appStoreVersionLocalizations", {
				data: {
					type: "appStoreVersionLocalizations",
					attributes: { locale: LOCALE, whatsNew: resolvedNotes },
					relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: versionResource.id } } },
				},
			});
		}
		log(`What's New (${LOCALE}) is set.`);
	}

	if (!submit) {
		log(`Pine ${options.version} (${buildNumber}) is prepared in App Store Connect (not submitted).`);
		return { status: "prepared", version: options.version, build: buildNumber, liveVersion };
	}

	const openSubmissions = await list(`/v1/apps/${app.id}/reviewSubmissions?${query({ "filter[platform]": "IOS", "filter[state]": "READY_FOR_REVIEW" })}`);
	let submission = openSubmissions[0];
	if (!submission) {
		const created = (await call("POST", "/v1/reviewSubmissions", {
			data: {
				type: "reviewSubmissions",
				attributes: { platform: "IOS" },
				relationships: { app: { data: { type: "apps", id: app.id } } },
			},
		}))?.data as Resource | undefined;
		if (!created?.id) throw new Error("App Store Connect returned no review submission id.");
		submission = created;
	}

	const existingItems = await list(`/v1/reviewSubmissions/${submission.id}/items`);
	const alreadyAttached = existingItems.some((item) => {
		const rel = item.relationships?.appStoreVersion?.data;
		return !Array.isArray(rel) && rel?.id === versionResource.id;
	});
	if (!alreadyAttached) {
		try {
			await call("POST", "/v1/reviewSubmissionItems", {
				data: {
					type: "reviewSubmissionItems",
					relationships: {
						reviewSubmission: { data: { type: "reviewSubmissions", id: submission.id } },
						appStoreVersion: { data: { type: "appStoreVersions", id: versionResource.id } },
					},
				},
			});
		} catch (e) {
			if (!(e instanceof ApiError && e.status === 409 && e.errors.some((x) => /already/i.test(`${x.detail} ${x.title}`)))) throw e;
		}
	}

	await call("PATCH", `/v1/reviewSubmissions/${submission.id}`, {
		data: { type: "reviewSubmissions", id: submission.id, attributes: { submitted: true } },
	});
	log(`Pine ${options.version} (${buildNumber}) is submitted to App Store Review (${releaseType}).`);
	return { status: "submitted", version: options.version, build: buildNumber, liveVersion };
}

/** Formats user-facing commit subjects between the live App Store tag and the target tag. */
export function notesFromGit(version: string, liveVersion?: string): string {
	const toRef = `v${version}`;
	const range = liveVersion ? `v${liveVersion}..${toRef}` : toRef;
	const args = ["log", "--first-parent", "--format=%s", "-n", liveVersion ? "60" : "15", range];
	let out = "";
	try {
		out = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	} catch {
		try {
			out = execFileSync("git", ["log", "--first-parent", "--format=%s", "-n", "15", toRef], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
		} catch {
			return `Updates and fixes in Pine ${version}.`;
		}
	}
	const lines = out
		.split("\n")
		.map((s) => s.trim())
		.filter((s) => s && !/^merge /i.test(s) && !/^(ci|chore|test|docs|refactor|style)(\(|:)/i.test(s))
		.map((s) => s.replace(/\s*\[skip release\]/gi, "").replace(/\s*\(#\d+\)$/, "").replace(/^(feat|fix)(\([^)]*\))?!?:\s*/i, ""))
		.filter(Boolean)
		.map((s) => `- ${s[0].toUpperCase()}${s.slice(1)}`);
	if (lines.length === 0) return `Updates and fixes in Pine ${version}.`;
	return lines.join("\n").slice(0, NOTES_LIMIT);
}

const USAGE = `Usage: node scripts/app-store.ts --version <X.Y.Z> [--build <number>]
  [--notes <What's New> | --notes-from-git] [--release-type AFTER_APPROVAL|MANUAL] [--no-submit]
  [--key <AuthKey.p8>] [--key-id <id>] [--issuer-id <uuid>] [--bundle-id <id>]
The key's content may be in ASC_KEY instead of --key, the ids in ASC_KEY_ID and ASC_ISSUER_ID,
the bundle id in IOS_BUNDLE_ID (default ${BUNDLE_ID}).`;

function writeSummary(line: string) {
	const file = process.env.GITHUB_STEP_SUMMARY;
	if (file) fs.appendFileSync(file, `${line}\n`);
}

async function main() {
	const { values } = parseArgs({
		options: {
			key: { type: "string" },
			"key-id": { type: "string" },
			"issuer-id": { type: "string" },
			"bundle-id": { type: "string" },
			version: { type: "string" },
			build: { type: "string" },
			notes: { type: "string" },
			"notes-from-git": { type: "boolean", default: false },
			"release-type": { type: "string", default: "AFTER_APPROVAL" },
			"no-submit": { type: "boolean", default: false },
			api: { type: "string" },
		},
	});
	const keyId = values["key-id"] ?? process.env.ASC_KEY_ID;
	const issuerId = values["issuer-id"] ?? process.env.ASC_ISSUER_ID;
	const bundleId = values["bundle-id"] || process.env.IOS_BUNDLE_ID || BUNDLE_ID;
	const { version, build, notes } = values;
	const releaseType = values["release-type"];
	const pem = values.key ? fs.readFileSync(values.key, "utf8") : process.env.ASC_KEY;
	const missing = Object.entries({ "--key or ASC_KEY": pem, "--key-id": keyId, "--issuer-id": issuerId, "--version": version }).filter(([, v]) => !v).map(([k]) => k);
	if (missing.length > 0) throw new Error(`Missing ${missing.join(", ")}.\n${USAGE}`);
	if (!/^\d+\.\d+\.\d+$/.test(version!)) throw new Error(`--version must be a release X.Y.Z, not "${version}".`);
	if (build !== undefined && !/^\d+$/.test(build)) throw new Error(`--build is a number (CFBundleVersion), not "${build}".`);
	if (releaseType !== "AFTER_APPROVAL" && releaseType !== "MANUAL") {
		throw new Error(`--release-type must be AFTER_APPROVAL or MANUAL, not "${releaseType}".`);
	}
	privateKey(pem!);
	const resolvedNotes = notes?.trim()
		? notes
		: values["notes-from-git"]
			? (liveVersion: string | undefined) => notesFromGit(version!, liveVersion)
			: "";
	const result = await submitToAppStore({
		key: { pem: pem!, keyId: keyId!, issuerId: issuerId! },
		bundleId,
		version: version!,
		build,
		notes: resolvedNotes,
		releaseType,
		submit: !values["no-submit"],
		base: values.api,
	});
	const label = result.status === "submitted"
		? `Pine ${result.version} (${result.build}) submitted to App Store Review (${releaseType}).`
		: result.status === "prepared"
			? `Pine ${result.version} (${result.build}) prepared in App Store Connect (draft, not submitted).`
			: result.status === "live"
				? `Pine ${result.version} is already live on the App Store.`
				: `Pine ${result.version} is already in review on the App Store.`;
	writeSummary(label);
}

if (import.meta.main) {
	main().catch((e: Error) => {
		console.error(e.message);
		process.exit(1);
	});
}
