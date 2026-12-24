// The address of a topic on an ntfy server, as the owner writes it in the app or in pine.json (src/ntfy.ts sends to it).
import { isLocalHost, isMetadataHost, isPrivateAddress, normalizeHost } from "./net.ts";

/** What ntfy takes as a topic's name. */
const NAME = /^[-_A-Za-z0-9]{1,64}$/;

/** A name that only a network of one's own answers to. */
const homeName = (host: string) => !host.includes(".") || /\.(local|lan|home|internal|home\.arpa|ts\.net)$/.test(host);

/** The server and the topic in an address such as `http://192.168.1.5:8093/pine-x7Kq2`. Throws a plain sentence. */
export function ntfyAddress(raw: string): { server: string; topic: string } {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new Error("write the topic's whole address, like http://192.168.1.5:8093/pine-alerts");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("the address starts with http:// or https://");
	if (url.username || url.password || url.search || url.hash) throw new Error("the address is only the server and the topic; an access token has a field of its own");
	const host = normalizeHost(url.hostname);
	if (isMetadataHost(host)) throw new Error(`${url.hostname} cannot be used`);
	// What the agents are doing, and the token, cross the internet readable without TLS.
	if (url.protocol === "http:" && !isLocalHost(host) && !isPrivateAddress(host) && !homeName(host)) throw new Error("a server on the internet needs https://. http:// is for an address in your own network or VPN");
	const topic = url.pathname.replace(/^\/|\/$/g, "");
	if (!NAME.test(topic)) throw new Error("the address ends in the topic's name, like /pine-alerts: letters, digits, - and _, up to 64");
	return { server: url.origin, topic };
}

/** What is wrong with an address in pine.json, in a few words; nothing for one that can be used. */
export function ntfyProblem(raw: unknown): string | undefined {
	if (typeof raw !== "string") return "the address of a topic, like http://192.168.1.5:8093/pine-alerts";
	try {
		ntfyAddress(raw);
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	}
}
