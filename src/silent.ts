// An agent that has nothing to say answers exactly NO_REPLY (or SILENT): a routine check that found
// nothing, or a notice of pine's own (a command in the background ended, an MCP server is connected)
// about something it has already reported. Such an answer is sent nowhere and shown nowhere. Pure, with
// no Node in it: the app's page uses it too.

const SILENT = /^\s*(NO_REPLY|SILENT)\s*$/;
const ROUTE = /^\s*ROUTE:\s*@?([A-Za-z0-9][A-Za-z0-9._:-]{0,63})\s*$/i;
const ROUTE_PREFIX = /^ROUTE:(?:\s*@?[A-Za-z0-9._:-]{0,64})?$/i;
const WORDS = ["NO_REPLY", "SILENT", "ROUTE:"];

/** Whether an answer is the word for "nothing to say". */
export const silent = (text: string | undefined): boolean => !!text && SILENT.test(text);

/** Parse a shared-room handoff directive (`ROUTE:@<handle>`), returning the target handle or undefined. */
export const parseRouteDirective = (text: string | undefined): string | undefined => {
	if (!text) return undefined;
	const m = ROUTE.exec(text);
	return m ? m[1] : undefined;
};

/** Whether text that is still being written could yet turn out to be NO_REPLY, SILENT, or ROUTE:@<handle>: it is held back until it cannot. */
export const maybeSilent = (text: string): boolean => {
	const t = text.trim();
	if (!t) return true;
	if (t.includes("\n")) return false;
	const upper = t.toUpperCase();
	return WORDS.some((w) => w.startsWith(upper)) || ROUTE_PREFIX.test(t);
};
