/** Used both by the daemon's permission gate and by the browser's own tool allow/block lists.
 * A page can interpret a touch as a click, drag or scroll. Check all three before playback. */
export function browserInputTools(input: unknown): string[] {
	const { steps } = (input ?? {}) as { steps?: unknown };
	const tools = new Set<string>();
	if (Array.isArray(steps)) for (const step of steps) {
		switch (step?.type) {
			case "key": case "keyDown": case "keyUp": case "keyRepeat": tools.add("browser_press_key"); break;
			case "text": tools.add("browser_type"); break;
			case "move": case "moveBy": tools.add("browser_mouse_move_xy"); break;
			case "click": tools.add("browser_mouse_click_xy"); break;
			case "down": case "up":
				tools.add("browser_mouse_down"); tools.add("browser_mouse_up");
				tools.add("browser_mouse_click_xy"); tools.add("browser_mouse_drag_xy"); break;
			case "touch": case "pinch": case "rotate": case "swipe": case "smartZoom":
				tools.add("browser_mouse_move_xy"); tools.add("browser_mouse_down"); tools.add("browser_mouse_up");
				tools.add("browser_mouse_click_xy"); tools.add("browser_mouse_drag_xy"); tools.add("browser_mouse_wheel"); break;
			case "scroll": case "pan": case "zoom": tools.add("browser_mouse_wheel"); break;
			case "capture": case "waitForChange": tools.add("browser_take_screenshot"); break;
		}
	}
	return [...tools];
}
