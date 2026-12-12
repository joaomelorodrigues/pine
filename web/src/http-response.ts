// HTTP/1.1 framing for a single response on an SSH channel. Only control lines span reads in
// the parser: even a large chunk reaches the caller's size check a packet at a time.
export type Head = { status: number; headers: Record<string, string> };
const MAX_HEADER_BYTES = 64 * 1024;

export function responseReader(onHead: (head: Head) => void, onBody: (data: Uint8Array) => void) {
	// Keep a leading BOM: only a bare CRLF counts as an empty line.
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	let line = "";
	let headerBytes = 0;
	let status = 0;
	const headers: Record<string, string> = {};
	let chunked = false;
	let left = 0;
	let phase: "head" | "size" | "body" | "separator" | "trailers" = "head";

	function header(value: string) {
		if (!status) {
			const match = /^HTTP\/1\.[01] ([1-5]\d\d)(?: |$)/.exec(value);
			if (!match) throw new Error("the daemon sent an invalid HTTP status");
			status = Number(match[1]);
		} else if (value) {
			const at = value.indexOf(":");
			if (at > 0) headers[value.slice(0, at).trim().toLowerCase()] = value.slice(at + 1).trim();
		} else {
			chunked = /chunked/i.test(headers["transfer-encoding"] ?? "");
			if (chunked) phase = "size";
			else {
				const length = headers["content-length"];
				if (length !== undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) throw new Error("invalid Content-Length in response");
				left = length === undefined ? Infinity : Number(length);
				phase = "body";
			}
			headerBytes = 0;
			onHead({ status, headers });
		}
	}

	return {
		/** True once the complete body has arrived, without waiting for the channel to close. */
		push(data: Uint8Array): boolean {
			let at = 0;
			while (at < data.length) {
				if (phase === "body") {
					const end = Math.min(data.length, at + left);
					onBody(data.subarray(at, end));
					left -= end - at;
					at = end;
					if (left) continue;
					if (!chunked) return true;
					phase = "separator";
					continue;
				}
				const lf = data.indexOf(10, at);
				const end = lf < 0 ? data.length : lf + 1;
				headerBytes += end - at;
				if (headerBytes > MAX_HEADER_BYTES) {
					if (phase === "trailers") throw new Error("response trailers are too large");
					throw new Error(phase === "head" ? "response headers are too large" : "a chunk header is too large");
				}
				line += decoder.decode(data.subarray(at, end), { stream: lf < 0 });
				if (lf < 0) return false;
				const value = line.slice(0, -2);
				if (!line.endsWith("\r\n") || /[\x00-\x08\x0a-\x1f\x7f]/.test(value)) throw new Error("the daemon sent an invalid HTTP line");
				line = "";
				at = end;
				if (phase === "head") {
					header(value);
					if (!chunked && left === 0 && !value) return true;
				} else if (phase === "trailers") {
					// Ignore trailer fields so they can't replace the original headers.
					if (!value) return true;
					if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+:/.test(value)) throw new Error("the daemon sent an invalid HTTP trailer");
				} else if (phase === "separator") {
					if (value) throw new Error("a chunk of the answer could not be read");
					phase = "size";
					headerBytes = 0;
				} else {
					const size = value.split(";", 1)[0].trim();
					left = /^[0-9a-fA-F]{1,15}$/.test(size) ? parseInt(size, 16) : NaN;
					if (!Number.isSafeInteger(left)) throw new Error("a chunk of the answer could not be read");
					phase = left ? "body" : "trailers";
					headerBytes = 0;
				}
			}
			return false;
		},
		/** EOF is a delimiter only when the server gave no other length. */
		end() {
			if (phase === "head") throw new Error("the daemon closed the connection without an answer");
			if (left !== Infinity) throw new Error("the daemon closed the connection before the response was complete");
		},
	};
}
