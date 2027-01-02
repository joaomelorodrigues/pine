// Pure daemon media URL factories, free of DOM/window/Vite globals so both the renderer (`src/api.ts`)
// and pure-Node contract tests (`test/daemon.test.ts` against `electron/daemon.ts` `MEDIA`) share one source.
import type { DesignScope } from "../../../src/design.ts";

const e = encodeURIComponent;

/** Control API path prefix for an agent — routes `<agent>@<peer>` through the peer proxy. */
export const agentBasePath = (agent: string): string => {
	const at = agent.indexOf("@");
	if (at > 0 && at < agent.length - 1) {
		return `/peers/proxy/${e(agent.slice(at + 1))}/agents/${e(agent.slice(0, at))}`;
	}
	return `/agents/${e(agent)}`;
};

/** Optional `/peers/proxy/<peer>` prefix for daemon routes scoped to a remote peer. */
export const peerRoot = (peer?: string): string => (peer ? `/peers/proxy/${e(peer)}` : "");

/** Build the `media.*` URL factories for a given media base (`pine-media://...` or preview `/__pine/media`). */
export function createMediaUrls(mediaBase: string) {
	return {
		/** The page of a conversation's browser as a picture; `n` only makes each address a new one. */
		browser: (agent: string, session: string, n: number) => `${mediaBase}${agentBasePath(agent)}/browser/frame?session=${e(session)}&n=${n}`,
		/** Latest live JPEG frame of the app currently steered by computer-use; `n` busts browser cache. */
		computer: (agent: string, session: string, n: number) => `${mediaBase}${agentBasePath(agent)}/computer/frame?session=${e(session)}&n=${n}`,
		/** Latest live JPEG/PNG frame of the conversation's iOS Simulator or Android device; `n` busts cache. */
		simulator: (agent: string, session: string, n: number) => `${mediaBase}${agentBasePath(agent)}/simulator/frame?session=${e(session)}&n=${n}`,
		/** Native Apple device chrome bezel PNG for the active simulator; `id` caches per device/chrome. */
		simulatorChrome: (agent: string, session: string, id: string) => `${mediaBase}${agentBasePath(agent)}/simulator/chrome?session=${e(session)}&id=${e(id)}`,
		tool: (id: string, peer?: string) => `${mediaBase}${peerRoot(peer)}/media/tool/${e(id)}`,
		/** An uploaded P2P shared-room media file (`<dataDir>/media/share/<file>`). */
		share: (file: string, peer?: string) => `${mediaBase}${peerRoot(peer)}/media/share/${e(file)}`,
		task: (task: number, n: number, peer?: string) => `${mediaBase}${peerRoot(peer)}/tasks/${task}/images/${n}`,
		workspace: (agent: string, file: string, session?: string, folder?: string) =>
			`${mediaBase}${agentBasePath(agent)}/image?path=${e(file)}${session ? `&session=${e(session)}` : ""}${folder ? `&folder=${e(folder)}` : ""}`,
		/** A picture, a video or a sound in pine's home, for the Files tab. */
		home: (file: string) => `${mediaBase}/home/media?path=${e(file)}`,
		/** An image frame inside a session's or agent's design workspace. */
		designAsset: (agent: string, workspace: string, file: string, v?: number, opts?: { session?: string; scope?: DesignScope }) =>
			`${mediaBase}${agentBasePath(agent)}/design/asset?workspace=${e(workspace)}&file=${e(file)}${opts?.scope ? `&scope=${e(opts.scope)}` : ""}${opts?.session ? `&session=${e(opts.session)}` : ""}${v ? `&v=${v}` : ""}`,
		/** An allowlisted image fetched over P2P from a remote live share. */
		remoteShare: (id: string, ref: string) => `${mediaBase}/shares/remote/${e(id)}/media?ref=${e(ref)}`,
		/** A staged or host-local conversation artifact (`GET /artifacts/:id`, optional `?entry=` for folder entries). */
		artifact: (id: string, inline = false, entry?: string) => {
			const params: string[] = [];
			if (inline) params.push("inline=1");
			if (entry) params.push(`entry=${e(entry)}`);
			return `${mediaBase}/artifacts/${e(id)}${params.length ? `?${params.join("&")}` : ""}`;
		},
		/** A room file artifact pulled over P2P from a remote live share (`GET /shares/remote/:id/artifacts/:artifactId`). */
		remoteShareArtifact: (shareId: string, artifactId: string, inline = false) =>
			`${mediaBase}/shares/remote/${e(shareId)}/artifacts/${e(artifactId)}${inline ? "?inline=1" : ""}`,
		/** An A2A file artifact pulled over P2P from a paired peer (`GET /peers/:name/artifacts/:artifactId`). */
		peerArtifact: (peerName: string, artifactId: string, inline = false) =>
			`${mediaBase}/peers/${e(peerName)}/artifacts/${e(artifactId)}${inline ? "?inline=1" : ""}`,
	};
}
