// MCP OAuth sign-in for pine: the same flow as `pi mcp login`, with Pine's callback page.
// Pi's CLI draws Pi's mark and cannot take another page, so login does not go through that CLI.

import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	completeMcpSignIn,
	listenForLoopbackSignIn,
	McpSignInCancelledError,
	startMcpSignIn,
	waitForLoopbackSignIn,
	type McpOAuthSettings,
	type OAuthCallbackPage,
} from "@earendil-works/pi-mcp/oauth";
import { mcpCallbackPage } from "./mcp-oauth-page.ts";

const piDist = path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
const pi = (file: string) => import(pathToFileURL(path.join(piDist, file)).href);

const { getAgentDir, APP_NAME } = await pi("config.js");
const { loadMcpConfig } = await pi("extensions/mcp/config.js");
const { createDefaultTransport, McpOAuthCredentialStore, McpServerConnection, McpServerLog } = await pi("extensions/mcp/runtime.js");
const { isClientMetadataDocumentCallback } = await pi("core/mcp-servers.js");
const { openBrowser } = await pi("utils/open-browser.js");

const PI_CLIENT_METADATA_DOCUMENTS = {
	baseUrl: "https://pi.dev/oauth",
	listsRedirectUrl: isClientMetadataDocumentCallback as (url: string) => boolean,
};

function piSettings(settings: McpOAuthSettings): McpOAuthSettings {
	const auto = (settings.clientRegistration ?? "auto") === "auto";
	return auto && APP_NAME !== "pi" ? { ...settings, clientRegistration: "dcr" } : settings;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function waitForRedirectUrl(signal: AbortSignal, interactive: boolean): Promise<string | undefined> {
	if (!interactive) {
		if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
		return undefined;
	}
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	try {
		return await new Promise<string | undefined>((resolve) => {
			const stop = () => {
				rl.close();
				resolve(undefined);
			};
			signal.addEventListener("abort", stop, { once: true });
			rl.question("If the browser cannot reach this machine, paste the URL it was redirected to: ", (line) => {
				signal.removeEventListener("abort", stop);
				rl.close();
				resolve(line);
			});
		});
	} catch {
		return undefined;
	}
}

async function signIn(options: {
	serverUrl: string;
	store: unknown;
	settings: McpOAuthSettings;
	challenge?: unknown;
	prompt: {
		showAuthorizationUrl(url: URL): void;
		promptForRedirectUrl(signal: AbortSignal): Promise<string | undefined>;
	};
	signal?: AbortSignal;
}): Promise<void> {
	const settings = piSettings(options.settings);
	const { callback, redirectUrl } = await listenForLoopbackSignIn({
		serverUrl: options.serverUrl,
		store: options.store as never,
		settings,
		clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS,
		renderPage: (page: OAuthCallbackPage) => mcpCallbackPage(page),
	});
	try {
		const signIn = {
			serverUrl: options.serverUrl,
			store: options.store as never,
			settings,
			redirectUrl,
			challenge: options.challenge as never,
			signal: options.signal,
			clientName: APP_NAME as string,
			clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS,
		};
		const authorization = await startMcpSignIn(signIn);
		if (authorization.kind === "authorized") return;
		options.prompt.showAuthorizationUrl(new URL(authorization.authorizationUrl));
		const response = await waitForLoopbackSignIn({
			callback,
			authorization,
			promptForRedirectUrl: (promptSignal) => options.prompt.promptForRedirectUrl(promptSignal),
			signal: options.signal,
		});
		await completeMcpSignIn({ ...signIn, authorization, response });
	} finally {
		await callback.close();
	}
}

const name = process.argv[2];
if (!name) {
	console.error("usage: mcp-login <server>");
	process.exit(1);
}

const agentDir = getAgentDir() as string;
const loaded = loadMcpConfig({ agentDir, cwd: process.cwd(), projectTrusted: false }) as {
	servers: Array<{ name: string; config: { url?: string } }>;
	errors: string[];
};
const entry = loaded.servers.find((server) => server.name === name);
if (!entry || !("url" in entry.config) || !entry.config.url) {
	console.error(`MCP server "${name}" is not a remote server in ${path.join(agentDir, "mcp.json")}`);
	process.exit(1);
}

const credentials = new McpOAuthCredentialStore();
const connection = new McpServerConnection({
	entry,
	cwd: process.cwd(),
	createTransport: createDefaultTransport,
	credentials,
	log: new McpServerLog(path.join(agentDir, "mcp.log")),
	onTools: () => {},
});

const timeoutMs = 300_000;
try {
	await connection.getClient();
	console.log(`Already signed in to MCP server "${name}" (${connection.tools.length} tools).`);
	await connection.close();
	process.exit(0);
} catch {
	if (connection.state !== "needs-auth") {
		console.error(`MCP server "${name}" failed to connect: ${connection.error ?? "unknown error"}`);
		process.exit(1);
	}
}

const interactive = process.stdin.isTTY === true;
try {
	await signIn({
		serverUrl: entry.config.url,
		store: credentials.forServer(name, entry.config.url),
		settings: connection.oauthSettings(),
		challenge: connection.challenge,
		prompt: {
			showAuthorizationUrl: (authorizationUrl) => {
				console.log(`Sign in to MCP server "${name}" in your browser:\n${authorizationUrl.href}`);
				void openBrowser(authorizationUrl.href);
			},
			promptForRedirectUrl: (signal) => waitForRedirectUrl(signal, interactive),
		},
		signal: AbortSignal.timeout(timeoutMs),
	});
} catch (signInError) {
	console.error(
		signInError instanceof McpSignInCancelledError
			? `Sign-in to MCP server "${name}" was cancelled or not completed within ${Math.round(timeoutMs / 1000)} seconds.`
			: `Sign-in to MCP server "${name}" failed: ${errorMessage(signInError)}`,
	);
	process.exit(1);
}

connection.challenge = undefined;
try {
	await connection.reconnect();
} catch (connectError) {
	console.error(`Signed in, but ${errorMessage(connectError)}`);
	process.exit(1);
}
console.log(`Signed in to MCP server "${name}" (${connection.tools.length} tools).`);
await connection.close();
