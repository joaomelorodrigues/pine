// What a call to the bundled "simulator" server (mcp/simulator.ts) is about, and who gets it.
// Shared by the gate in src/agents.ts, classify() in src/actions.ts, and the server itself.
import path from "node:path";
import type { Level } from "./config.ts";

/** Tools of the simulator server that only read state or capture a screenshot. */
export const SIM_LOOK = ["sim_devices", "sim_screenshot", "sim_logs"];

/** Tools that open/activate the Simulator tab in the desktop Code pane when called by an agent. */
export const SIM_OPEN_TOOLS = new Set(["sim_boot", "sim_launch", "sim_install", "sim_open_url", "sim_screenshot", "sim_tap", "sim_swipe", "sim_type", "sim_button"]);

/**
 * Whether a session gets mobile simulator/emulator tools, and what pine tells the server.
 * Like app control (`computer`), running local simulators/emulators and adb acts outside the
 * agent sandbox on the owner's machine, so it is registered only for owner conversations in
 * `auto` or `bypass` mode (never untrusted `~u` runs, never sandboxed runs).
 *
 * Non-intrusive: registering the server never probes Xcode or Android SDK until a tool is
 * actually called or the owner opens the Simulator tab.
 */
export function simulatorSession(o: {
	owner: boolean;
	level: Level;
	dataDir: string;
	viewFile?: string;
}): { helperDir: string; viewFile?: string } | undefined {
	if (!o.owner || (o.level !== "auto" && o.level !== "bypass")) return undefined;
	return {
		helperDir: path.join(o.dataDir, "simulator"),
		...(o.viewFile ? { viewFile: o.viewFile } : {}),
	};
}
