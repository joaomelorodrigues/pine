// The helper of pine's bundled MCP server "computer" (mcp/computer.ts), for macOS.
//
// It is the only native code in pine, and it is small on purpose: it does what Node cannot do
// (read an app's accessibility tree, press its controls, post mouse and key events, take a
// picture of a window) and decides nothing. Which app may be operated, what a result says and how
// a picture's coordinates become a point on the screen is all in computer.ts, where it is tested.
//
// pine compiles this file with `swiftc` the first time app control is used and keeps the program
// in its home. It speaks JSON lines: one request per line on stdin ({"id", "cmd", ...}), one
// answer per line on stdout ({"id", "ok", ...} or {"id", "ok": false, "code", "error"}).
//
// Points are global screen points: the origin is the top left corner of the main display, y
// grows downwards, and a second display continues the same plane. The accessibility API, mouse
// events and window bounds all use them.
//
// Started with --demo it opens a small window of its own ("Pine Demo"). A process may read its
// own accessibility tree without the owner's grant, so the live tests can drive the real code
// against that window on a machine where nothing was granted.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreImage
import CoreMedia
import CoreVideo
import QuartzCore
import ScreenCaptureKit

struct Fail: Error {
	let code: String
	let message: String
}

func send(_ obj: [String: Any]) {
	guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
	FileHandle.standardOutput.write(data)
	FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

/** Waits without stopping the run loop: what AppKit knows about other apps arrives through it. */
func wait(_ seconds: Double) {
	RunLoop.current.run(until: Date().addingTimeInterval(seconds))
}

// ---- references ----------------------------------------------------------------------------------

/** An accessibility element as a dictionary key: the same control gets the same reference every time. */
final class Key: Hashable {
	let el: AXUIElement
	init(_ el: AXUIElement) { self.el = el }
	static func == (a: Key, b: Key) -> Bool { return CFEqual(a.el, b.el) }
	func hash(into h: inout Hasher) { h.combine(CFHash(el)) }
}

var elements: [String: AXUIElement] = [:]
var names: [Key: String] = [:]
var counter = 0

func refFor(_ el: AXUIElement) -> String {
	let k = Key(el)
	if let r = names[k] { return r }
	// Controls that are gone are forgotten all at once, rarely: a reference that was dropped is answered with "gone".
	if elements.count > 50_000 {
		elements.removeAll()
		names.removeAll()
	}
	counter += 1
	let r = "e\(counter)"
	names[k] = r
	elements[r] = el
	return r
}

func element(_ p: [String: Any]) throws -> AXUIElement {
	guard let r = p["ref"] as? String, let el = elements[r] else { throw Fail(code: "gone", message: "no control has this reference") }
	return el
}

// ---- accessibility -------------------------------------------------------------------------------

func isMissing(_ v: AnyObject) -> Bool {
	if v is NSNull { return true }
	if CFGetTypeID(v) == AXValueGetTypeID() { return AXValueGetType(v as! AXValue) == .axError }
	return false
}

func copy(_ el: AXUIElement, _ name: String) -> AnyObject? {
	var v: CFTypeRef?
	guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let got = v, !isMissing(got) else { return nil }
	return got
}

func many(_ el: AXUIElement, _ attrs: [String]) -> [AnyObject?]? {
	var raw: CFArray?
	guard AXUIElementCopyMultipleAttributeValues(el, attrs as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &raw) == .success, let vals = raw as? [AnyObject], vals.count == attrs.count else { return nil }
	return vals.map { isMissing($0) ? nil : $0 }
}

func check(_ e: AXError, _ what: String) throws {
	switch e {
	case .success: return
	case .apiDisabled: throw Fail(code: "accessibility", message: "")
	case .invalidUIElement: throw Fail(code: "gone", message: "this control does not exist any more")
	case .cannotComplete: throw Fail(code: "failed", message: "\(what): the app did not answer")
	default: throw Fail(code: "failed", message: "\(what) did not work (accessibility error \(e.rawValue))")
	}
}

func point(_ v: AnyObject?) -> CGPoint? {
	guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
	var p = CGPoint.zero
	return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
}

func size(_ v: AnyObject?) -> CGSize? {
	guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
	var s = CGSize.zero
	return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
}

func frame(_ el: AXUIElement) -> CGRect? {
	guard let p = point(copy(el, "AXPosition")), let s = size(copy(el, "AXSize")) else { return nil }
	return CGRect(origin: p, size: s)
}

func frameDict(_ el: AXUIElement) -> [String: Double]? {
	guard let f = frame(el), f.width > 0, f.height > 0 else { return nil }
	return ["x": Double(f.minX), "y": Double(f.minY), "w": Double(f.width), "h": Double(f.height)]
}

/** Find a focused editable control in an app, even while the app is in the background. */
func findFocusedEditable(_ pid: pid_t) -> AXUIElement? {
	let app = appElement(pid)
	func isTarget(_ el: AXUIElement) -> Bool {
		var owner: pid_t = 0
		guard AXUIElementGetPid(el, &owner) == .success, owner == pid else { return false }
		return settable(el, "AXSelectedText")
	}
	if let raw = copy(app, "AXFocusedUIElement"), CFGetTypeID(raw) == AXUIElementGetTypeID() {
		let el = raw as! AXUIElement
		if isTarget(el) { return el }
	}
	let wins = windowsOf(app)
	let win = (copy(app, "AXFocusedWindow").flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil })
		?? (copy(app, "AXMainWindow").flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil })
		?? wins.first
	guard let w = win else { return nil }
	if let raw = copy(w, "AXFocusedUIElement"), CFGetTypeID(raw) == AXUIElementGetTypeID() {
		let el = raw as! AXUIElement
		if isTarget(el) { return el }
	}
	var visited = 0
	func walkFocused(_ el: AXUIElement, depth: Int) -> AXUIElement? {
		if visited >= 1200 || depth > 35 { return nil }
		visited += 1
		if (copy(el, "AXFocused") as? Bool) == true && isTarget(el) { return el }
		let kids = (copy(el, "AXVisibleRows") as? [AXUIElement]) ?? (copy(el, "AXChildren") as? [AXUIElement]) ?? []
		for kid in kids {
			if let hit = walkFocused(kid, depth: depth + 1) { return hit }
		}
		return nil
	}
	return walkFocused(w, depth: 0)
}

/**
 * Find the deepest actionable accessibility element inside a specific window containing screen point `p`,
 * without relying on system-wide hit testing (which would hit occluding windows in front of it).
 */
func axHitInWindow(_ w: AXUIElement, at p: CGPoint) -> (el: AXUIElement, role: String, subrole: String?, title: String?, frame: CGRect)? {
	var best: (el: AXUIElement, role: String, subrole: String?, title: String?, frame: CGRect, depth: Int, area: CGFloat)?
	var visited = 0
	let prunable: Set<String> = ["AXWindow", "AXScrollArea", "AXSplitGroup", "AXToolbar", "AXTable", "AXOutline", "AXList", "AXSheet", "AXPopover"]
	func walk(_ el: AXUIElement, depth: Int) {
		if visited >= 2000 || depth > 40 { return }
		visited += 1
		guard let v = many(el, ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXEnabled", "AXPosition", "AXSize", "AXVisibleRows", "AXChildren"]),
		      let role = v[0] as? String, !SKIPPED.contains(role) else { return }
		if (v[4] as? Bool) == false { return }
		let f: CGRect? = {
			guard let pt = point(v[5]), let sz = size(v[6]), sz.width > 0, sz.height > 0 else { return nil }
			return CGRect(origin: pt, size: sz)
		}()
		if let rect = f, prunable.contains(role), !rect.insetBy(dx: -4, dy: -4).contains(p) { return }
		if let rect = f, rect.contains(p) {
			let editable = EDITABLE.contains(role)
			let pressable = !PASSIVE.contains(role) && actions(el).contains(where: { PRESS.contains($0) })
			let selectable = !PASSIVE.contains(role) && settable(el, "AXSelected")
			if editable || pressable || selectable {
				let area = rect.width * rect.height
				if best == nil || depth > best!.depth || (depth == best!.depth && area < best!.area) {
					let sub = (v[1] as? String).flatMap { $0.isEmpty ? nil : $0 }
					let title = ((v[2] as? String).flatMap { $0.isEmpty ? nil : $0 }) ?? ((v[3] as? String).flatMap { $0.isEmpty ? nil : $0 })
					best = (el, role, sub, title, rect, depth, area)
				}
			}
		}
		let kids = (v[7] as? [AXUIElement]) ?? (v[8] as? [AXUIElement]) ?? []
		for kid in kids { walk(kid, depth: depth + 1) }
	}
	walk(w, depth: 0)
	guard let hit = best else { return nil }
	return (hit.el, hit.role, hit.subrole, hit.title, hit.frame)
}

func actions(_ el: AXUIElement) -> [String] {
	var raw: CFArray?
	guard AXUIElementCopyActionNames(el, &raw) == .success else { return [] }
	return (raw as? [String]) ?? []
}

func settable(_ el: AXUIElement, _ attr: String) -> Bool {
	var yes: DarwinBoolean = false
	return AXUIElementIsAttributeSettable(el, attr as CFString, &yes) == .success && yes.boolValue
}

/** Reading another app needs the owner's grant. A process may always read itself (the demo window). */
func needAccess(_ pid: pid_t) throws {
	if pid != getpid() && !AXIsProcessTrusted() { throw Fail(code: "accessibility", message: "") }
}

/** Mouse and key events go nowhere without the grant, and say nothing about it. */
func needInput() throws {
	if !AXIsProcessTrusted() { throw Fail(code: "accessibility", message: "") }
}

// ---- apps ----------------------------------------------------------------------------------------

func parentOf(_ pid: pid_t) -> pid_t {
	var info = kinfo_proc()
	var length = MemoryLayout<kinfo_proc>.stride
	var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
	guard sysctl(&mib, 4, &info, &length, nil, 0) == 0, length > 0 else { return 0 }
	return info.kp_eproc.e_ppid
}

/** The app pine itself runs in: the first app with windows among the processes that started this one. */
let hostApp: NSRunningApplication? = {
	var pid = getppid()
	for _ in 0..<32 {
		if pid <= 1 { break }
		if let a = NSRunningApplication(processIdentifier: pid), a.activationPolicy == .regular { return a }
		pid = parentOf(pid)
	}
	return nil
}()

let demoName = "Pine Demo"
var demo: Demo?

func nameOf(_ a: NSRunningApplication) -> String {
	if demo != nil && a.processIdentifier == getpid() { return demoName }
	return a.localizedName ?? a.executableURL?.lastPathComponent ?? "pid \(a.processIdentifier)"
}

func info(_ a: NSRunningApplication) -> [String: Any] {
	return [
		"name": nameOf(a),
		"pid": Int(a.processIdentifier),
		"bundle": a.bundleIdentifier ?? "",
		"host": hostApp != nil && a.processIdentifier == hostApp!.processIdentifier,
		"front": NSWorkspace.shared.frontmostApplication?.processIdentifier == a.processIdentifier,
		"hidden": a.isHidden,
	]
}

/** The running app somebody means by a name: its name, its bundle id, or the name of its file. */
func lookUp(_ query: String) -> NSRunningApplication? {
	let q = query.trimmingCharacters(in: .whitespaces).lowercased()
	if q.isEmpty { return nil }
	if demo != nil && q == demoName.lowercased() { return NSRunningApplication.current }
	let all = NSWorkspace.shared.runningApplications
	// An app with windows before a background one of the same name.
	let ordered = all.filter { $0.activationPolicy == .regular } + all.filter { $0.activationPolicy != .regular }
	let tests: [(NSRunningApplication) -> String?] = [
		{ $0.localizedName },
		{ $0.bundleIdentifier },
		{ $0.bundleURL?.deletingPathExtension().lastPathComponent },
		{ $0.executableURL?.lastPathComponent },
	]
	for test in tests {
		if let a = ordered.first(where: { test($0)?.lowercased() == q }) { return a }
	}
	return nil
}

func running(_ p: [String: Any]) throws -> NSRunningApplication {
	guard let n = p["pid"] as? Int, let a = NSRunningApplication(processIdentifier: pid_t(n)), !a.isTerminated else { throw Fail(code: "not_running", message: "the app is not running any more") }
	return a
}

func appElement(_ pid: pid_t) -> AXUIElement {
	let el = AXUIElementCreateApplication(pid)
	// An app that hangs must not hang pine with it.
	AXUIElementSetMessagingTimeout(el, 3)
	return el
}

func windowsOf(_ app: AXUIElement) -> [AXUIElement] {
	return (copy(app, "AXWindows") as? [AXUIElement]) ?? []
}

func describe(_ w: AXUIElement, index: Int) -> [String: Any] {
	var d: [String: Any] = ["index": index, "ref": refFor(w), "title": (copy(w, "AXTitle") as? String) ?? ""]
	if (copy(w, "AXMinimized") as? Bool) == true { d["minimized"] = true }
	if (copy(w, "AXMain") as? Bool) == true { d["main"] = true }
	if let f = frame(w) {
		d["x"] = Int(f.minX)
		d["y"] = Int(f.minY)
		d["w"] = Int(f.width)
		d["h"] = Int(f.height)
	}
	return d
}

func windowList(_ pid: pid_t) -> [[String: Any]] {
	return windowsOf(appElement(pid)).enumerated().map { describe($0.element, index: $0.offset + 1) }
}

// ---- the outline ---------------------------------------------------------------------------------

let ATTRS = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXEnabled", "AXFocused", "AXSelected", "AXPosition", "AXSize", "AXChildren", "AXHelp", "AXPlaceholderValue", "AXVisibleRows"]
/** Not worth a line in an outline, with everything inside. */
let SKIPPED: Set<String> = ["AXScrollBar", "AXGrowArea", "AXSplitter", "AXColumn", "AXRuler", "AXMenuBar"]
/** Containers: asking them what can be done with them is a wasted question. */
let PASSIVE: Set<String> = ["AXWindow", "AXScrollArea", "AXSplitGroup", "AXTable", "AXOutline", "AXList", "AXToolbar", "AXTabGroup", "AXLayoutArea", "AXStaticText", "AXSheet", "AXWebArea"]
let PRESS = ["AXPress", "AXPick", "AXOpen", "AXConfirm"]
let EDITABLE: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSlider", "AXIncrementor"]

struct Walk {
	var count = 0
	var cut = false
	let limit: Int
}

func node(_ el: AXUIElement, depth: Int, walk: inout Walk) -> [String: Any]? {
	if walk.count >= walk.limit || depth > 60 {
		walk.cut = true
		return nil
	}
	guard let v = many(el, ATTRS), let role = v[0] as? String, !SKIPPED.contains(role) else { return nil }
	walk.count += 1
	var n: [String: Any] = ["role": role]
	if let s = v[1] as? String, !s.isEmpty { n["subrole"] = s }
	if let s = v[2] as? String, !s.isEmpty { n["title"] = s }
	if let s = v[3] as? String, !s.isEmpty { n["desc"] = s }
	if let s = v[4] as? String {
		if !s.isEmpty { n["value"] = s.count > 6000 ? String(s.prefix(6000)) : s }
		if s.count > 6000 { n["more"] = s.count - 6000 }
	} else if let num = v[4] as? NSNumber {
		if num.doubleValue.isFinite { n["value"] = num }
	}
	if (v[5] as? Bool) == false { n["disabled"] = true }
	if (v[6] as? Bool) == true { n["focused"] = true }
	if (v[7] as? Bool) == true { n["selected"] = true }
	if let s = v[11] as? String, !s.isEmpty { n["help"] = s }
	if let s = v[12] as? String, !s.isEmpty { n["placeholder"] = s }
	let press = PASSIVE.contains(role) ? false : actions(el).contains(where: { PRESS.contains($0) })
	let edit = EDITABLE.contains(role) && settable(el, "AXValue")
	if press { n["press"] = true }
	if edit { n["edit"] = true }
	// A reference for what can be acted on: pressed, written into, or (a row) selected.
	if press || edit || role == "AXRow" || EDITABLE.contains(role) { n["ref"] = refFor(el) }
	// A long table is its visible rows: the rest is reached by scrolling.
	let kids = (v[13] as? [AXUIElement]) ?? (v[10] as? [AXUIElement]) ?? []
	var children: [[String: Any]] = []
	for kid in kids {
		if let c = node(kid, depth: depth + 1, walk: &walk) { children.append(c) }
	}
	if !children.isEmpty { n["children"] = children }
	return n
}

// ---- input ---------------------------------------------------------------------------------------

let source = CGEventSource(stateID: .hidSystemState)
// The reader sees EOF even when Node only half-closes a socket and poll reports no hangup.
let disconnected = DispatchGroup()

let modifiers: [String: (Int, CGEventFlags)] = [
	"cmd": (kVK_Command, .maskCommand), "shift": (kVK_Shift, .maskShift), "ctrl": (kVK_Control, .maskControl),
	"alt": (kVK_Option, .maskAlternate), "fn": (kVK_Function, .maskSecondaryFn),
	"rightalt": (kVK_RightOption, .maskAlternate), "rightctrl": (kVK_RightControl, .maskControl),
	"rightshift": (kVK_RightShift, .maskShift), "rightcmd": (kVK_RightCommand, .maskCommand),
]
let buttons: [String: CGMouseButton] = ["left": .left, "right": .right, "middle": .center, "back": CGMouseButton(rawValue: 3)!, "forward": CGMouseButton(rawValue: 4)!]

let NAMED_KEYS: [String: Int] = [
	"return": kVK_Return, "enter": kVK_Return, "tab": kVK_Tab, "space": kVK_Space, "delete": kVK_Delete, "backspace": kVK_Delete,
	"forwarddelete": kVK_ForwardDelete, "escape": kVK_Escape, "esc": kVK_Escape, "left": kVK_LeftArrow, "right": kVK_RightArrow,
	"down": kVK_DownArrow, "up": kVK_UpArrow, "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
	"f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
	"f13": kVK_F13, "f14": kVK_F14, "f15": kVK_F15, "f16": kVK_F16, "f17": kVK_F17, "f18": kVK_F18, "f19": kVK_F19, "f20": kVK_F20,
	"numpad0": kVK_ANSI_Keypad0, "numpad1": kVK_ANSI_Keypad1, "numpad2": kVK_ANSI_Keypad2, "numpad3": kVK_ANSI_Keypad3, "numpad4": kVK_ANSI_Keypad4,
	"numpad5": kVK_ANSI_Keypad5, "numpad6": kVK_ANSI_Keypad6, "numpad7": kVK_ANSI_Keypad7, "numpad8": kVK_ANSI_Keypad8, "numpad9": kVK_ANSI_Keypad9,
	"numpadadd": kVK_ANSI_KeypadPlus, "numpadsubtract": kVK_ANSI_KeypadMinus, "numpadmultiply": kVK_ANSI_KeypadMultiply, "numpaddivide": kVK_ANSI_KeypadDivide,
	"numpaddecimal": kVK_ANSI_KeypadDecimal, "numpadequal": kVK_ANSI_KeypadEquals, "numpadenter": kVK_ANSI_KeypadEnter, "numpadclear": kVK_ANSI_KeypadClear, "insert": kVK_Help,
]
/** Where the characters are on an American keyboard: used when the layout in use cannot be read. */
let ANSI_KEYS: [String: Int] = [
	"a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
	"1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33,
	"i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
]

/**
 * Which key makes which character on the keyboard layout in use. A shortcut is pressed by key,
 * and on a German keyboard the key for "z" is where an American one has "y".
 */
func layoutKeys() -> [String: (Int, Bool)] {
	var map: [String: (Int, Bool)] = [:]
	for candidate in [TISCopyCurrentKeyboardLayoutInputSource(), TISCopyCurrentASCIICapableKeyboardLayoutInputSource()] {
		guard let src = candidate?.takeRetainedValue(), let raw = TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData) else { continue }
		let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
		data.withUnsafeBytes { (buf: UnsafeRawBufferPointer) in
			guard let layout = buf.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return }
			for shift in [false, true] {
				// A keypad digit or operator is not a shortcut on the main keyboard.
				for code in 0..<128 where !NAMED_KEYS.values.contains(code) {
					var dead: UInt32 = 0
					var chars = [UniChar](repeating: 0, count: 4)
					var length = 0
					let mods: UInt32 = shift ? UInt32((shiftKey >> 8) & 0xFF) : 0
					let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), mods, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, 4, &length, &chars)
					if status == noErr && length == 1 && chars[0] > 32 {
						let s = String(utf16CodeUnits: chars, count: 1)
						if map[s] == nil { map[s] = (code, shift) }
					}
				}
			}
		}
	}
	return map
}

/** AppKit can use flags on a single event, but Blender and other custom editors track modifier
 * transitions themselves. Post real flagsChanged events and keep the flags on *every* event.
 * The state belongs to one command, never to the conversation or to the user's keyboard. */
final class Playback {
	let pid: pid_t
	let layout: [String: (Int, Bool)]
	var held: [String] = []
	var pressed: [CGMouseButton] = []
	var counts: [CGMouseButton: Int] = [:]
	var last: CGPoint?
	let moved = Fail(code: "moved", message: "")
	let failed = Fail(code: "failed", message: "macOS could not create an input event")

	init(_ pid: pid_t, keyboard: Bool) throws {
		try needInput()
		if buttons.values.contains(where: { CGEventSource.buttonState(.combinedSessionState, button: $0) }) {
			throw Fail(code: "failed", message: "a mouse button is already down. Wait until it's released and try again")
		}
		self.pid = pid
		layout = keyboard ? layoutKeys() : [:]
	}

	func check(_ point: CGPoint? = nil, finishing: Bool = false) throws {
		if !finishing && disconnected.wait(timeout: .now()) == .success { throw Fail(code: "ended", message: "input cancelled") }
		guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { throw moved }
		if let p = point {
			// AX hit-testing skips click-through overlays (including the system screenshot HUD).
			// Window bounds alone can report an overlay covering the entire display.
			var hit: AXUIElement?
			var owner: pid_t = 0
			let system = AXUIElementCreateSystemWide()
			AXUIElementSetMessagingTimeout(system, 0.25)
			if AXUIElementCopyElementAtPosition(system, Float(p.x), Float(p.y), &hit) == .success, let el = hit, AXUIElementGetPid(el, &owner) == .success {
				guard owner == pid else { throw moved }
			} else if windowOwner(at: p) != pid { throw moved }
		}
	}

	func delay(_ ms: Int) throws {
		// Pump the app loop: NSWorkspace needs it to notice a focus change during a hold.
		let end = ProcessInfo.processInfo.systemUptime + Double(ms) / 1000
		while true {
			let left = end - ProcessInfo.processInfo.systemUptime
			if left <= 0 { break }
			wait(min(left, 0.04))
			try check()
		}
	}

	var flags: CGEventFlags {
		var result: CGEventFlags = []
		for key in held {
			if let (_, flag) = modifiers[key] { result.insert(flag) }
			if layout[key]?.1 == true { result.insert(.maskShift) }
		}
		return result
	}

	func code(_ key: String) throws -> Int {
		if let value = modifiers[key]?.0 ?? NAMED_KEYS[key] ?? layout[key]?.0 ?? ANSI_KEYS[key] { return value }
		throw Fail(code: "unknown_key", message: "there is no key \"\(key)\" on this keyboard")
	}

	func keyEvent(_ key: String, down: Bool, repeating: Bool = false) throws {
		let vk = try code(key)
		guard let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(vk), keyDown: down) else { throw failed }
		let before = flags
		// AppKit drops PID-targeted events marked as hardware autorepeat. Post another
		// down with the same keycode and flags, but keep a single outstanding release.
		if !repeating {
			if down { held.append(key) } else { held.removeAll { $0 == key } }
		}
		let after = flags
		if modifiers[key] != nil { e.type = .flagsChanged }
		// A symbol such as '+' can itself need Shift on this layout. Keep Shift down
		// through key-up, without releasing a separate Shift the caller is holding.
		let needsShift = layout[key]?.1 == true && before.contains(.maskShift) != after.contains(.maskShift)
		if needsShift && down { try shiftTransition(true, after) }
		e.flags = needsShift && !down ? before : after
		if key.hasPrefix("numpad") { e.flags.insert(.maskNumericPad) }
		e.postToPid(pid)
		if needsShift && !down { try shiftTransition(false, after) }
		if down {
			let mods = modifierGlyphs(from: held)
			if modifiers[key] != nil {
				if !mods.isEmpty && held.allSatisfy({ modifiers[$0] != nil }) {
					cursorBadge.show(label: "Holding", keys: mods, at: last)
				}
			} else {
				cursorBadge.show(label: "Pressing", keys: mods + [macKeyGlyph(key)], at: last)
			}
		}
	}

	func shiftTransition(_ down: Bool, _ state: CGEventFlags) throws {
		guard let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_Shift), keyDown: down) else { throw failed }
		e.type = .flagsChanged
		e.flags = state
		e.postToPid(pid)
	}

	func typeText(_ text: String, delayMs: Int) throws {
		// Blender takes only the first Unicode scalar of each event. Even one Swift
		// Character can contain several, e.g. an accent or a joined emoji. Keep each
		// scalar's UTF-16 pair together and treat a Windows line break as one Return.
		let scalars = Array(text.replacingOccurrences(of: "\r\n", with: "\n").unicodeScalars)
		var typed = ""
		var lastBadgeAt: TimeInterval = 0
		for (index, ch) in scalars.enumerated() {
			if index > 0 { try delay(10 + delayMs) }
			try check()
			let s = String(ch)
			let special = ch == "\t" ? kVK_Tab : ch == "\n" || ch == "\r" ? kVK_Return : nil
			let vk = special ?? (ch == " " ? kVK_Space : layout[s]?.0 ?? kVK_ANSI_A)
			let units = Array(s.utf16)
			for down in [true, false] {
				guard let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(vk), keyDown: down) else { throw failed }
				e.flags = layout[s]?.1 == true ? .maskShift : []
				if special == nil { units.withUnsafeBufferPointer { e.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) } }
				e.postToPid(pid)
			}
			typed += ch == "\n" || ch == "\r" ? "↩" : ch == "\t" ? "⇥" : s
			let now = ProcessInfo.processInfo.systemUptime
			if index == 0 || index == scalars.count - 1 || now - lastBadgeAt >= 0.04 {
				lastBadgeAt = now
				let preview = typed.count > 18 ? "…" + String(typed.suffix(17)) : typed
				cursorBadge.show(label: "Typing", detail: preview, at: last)
			}
		}
	}

	func mouse(_ type: CGEventType, _ at: CGPoint, _ button: CGMouseButton, count: Int = 0, pen: [String: Double]? = nil) throws {
		guard let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: button) else { throw failed }
		e.flags = flags
		e.setIntegerValueField(.mouseEventButtonNumber, value: Int64(button.rawValue))
		e.setIntegerValueField(.mouseEventClickState, value: Int64(count))
		if let tip = pen {
			e.setIntegerValueField(.mouseEventSubtype, value: Int64(CGEventMouseSubtype.tabletPoint.rawValue))
			e.setIntegerValueField(.tabletEventPointButtons, value: type == .leftMouseUp ? 0 : 1)
			e.setDoubleValueField(.mouseEventPressure, value: tip["pressure"] ?? 0)
			e.setDoubleValueField(.tabletEventPointPressure, value: tip["pressure"] ?? 0)
			e.setDoubleValueField(.tabletEventTiltX, value: tip["tiltX"] ?? 0)
			e.setDoubleValueField(.tabletEventTiltY, value: tip["tiltY"] ?? 0)
		}
		if let p = last {
			e.setIntegerValueField(.mouseEventDeltaX, value: Int64(at.x.rounded() - p.x.rounded()))
			e.setIntegerValueField(.mouseEventDeltaY, value: Int64(at.y.rounded() - p.y.rounded()))
		}
		e.post(tap: .cghidEventTap)
		last = at
		let mods = modifierGlyphs(from: held)
		switch type {
		case .mouseMoved:
			cursorBadge.show(label: "Moving", keys: mods, at: at, lingerMs: 900)
		case .leftMouseDragged:
			cursorBadge.show(label: "Dragging", keys: mods, at: at)
		case .rightMouseDragged:
			cursorBadge.show(label: "Right-dragging", keys: mods, at: at)
		case .otherMouseDragged:
			cursorBadge.show(label: button == .center ? "Middle-dragging" : "Dragging", keys: mods, at: at)
		default:
			break
		}
	}

	func button(_ b: CGMouseButton, _ down: Bool, _ p: CGPoint, _ count: Int, pen: [String: Double]? = nil) throws {
		let type: CGEventType
		switch b {
		case .left: type = down ? .leftMouseDown : .leftMouseUp
		case .right: type = down ? .rightMouseDown : .rightMouseUp
		default: type = down ? .otherMouseDown : .otherMouseUp
		}
		try mouse(type, p, b, count: count, pen: pen)
		if down {
			pressed.append(b); counts[b] = count
			let label: String
			switch b {
			case .right: label = "Right-clicking"
			case .center: label = "Middle-clicking"
			case .left: label = count >= 3 ? "Triple-clicking" : count == 2 ? "Double-clicking" : "Clicking"
			default: label = "Clicking"
			}
			cursorBadge.show(label: label, keys: modifierGlyphs(from: held), at: p)
		} else {
			pressed.removeAll { $0 == b }; counts[b] = nil
		}
	}

	// AppKit routes trackpad gestures to the view under the system pointer, not just the
	// event's location. Don't send them after a physical move, even within the same app.
	func checkCursor(_ p: CGPoint, starting: Bool = false, finishing: Bool = false) throws {
		// The window server processes a posted move asynchronously. Allow it a few frames
		// before the first sample, but never chase a displaced cursor mid-gesture.
		for i in 0...5 {
			try check(p, finishing: finishing)
			if let cursor = CGEvent(source: nil)?.location, abs(cursor.x - p.x) <= 1.5, abs(cursor.y - p.y) <= 1.5 { return }
			if !starting || i == 5 { throw moved }
			try delay(8)
		}
	}

	// Quartz has no named Swift fields for these AppKit gestures. Check the resulting
	// NSEvent before posting: never substitute a wheel or a system-wide shortcut.
	func gesture(_ step: [String: Any], at p: CGPoint) throws {
		let kind = step["type"] as? String ?? ""
		let hid: Int64, expected: NSEvent.EventType
		switch kind {
		case "pinch": hid = 8; expected = .magnify
		case "rotate": hid = 5; expected = .rotate
		case "swipe": hid = 16; expected = .swipe
		case "smartZoom": hid = 22; expected = .smartMagnify
		default: throw failed
		}
		let directions: [String: Int64] = ["up": 1, "down": 2, "left": 4, "right": 8]
		func post(_ phase: CGGesturePhase, _ value: Double = 0) throws {
			guard let e = CGEvent(source: source) else { throw failed }
			e.type = CGEventType(rawValue: UInt32(NSEvent.EventType.gesture.rawValue))!
			e.location = p
			e.flags = flags
			e.setIntegerValueField(CGEventField(rawValue: 110)!, value: hid)
			e.setIntegerValueField(CGEventField(rawValue: 132)!, value: Int64(phase.rawValue))
			if expected == .magnify { e.setDoubleValueField(CGEventField(rawValue: 113)!, value: value) }
			if expected == .rotate { e.setDoubleValueField(CGEventField(rawValue: 114)!, value: value) }
			if expected == .swipe && phase == .began {
				guard let dir = directions[step["direction"] as? String ?? ""] else { throw failed }
				e.setIntegerValueField(CGEventField(rawValue: 115)!, value: dir)
			}
			guard NSEvent(cgEvent: e)?.type == expected else { throw Fail(code: "failed", message: "this version of macOS doesn't recognize the gesture") }
			try checkCursor(p, starting: phase == .began || phase == .none, finishing: phase == .cancelled)
			e.post(tap: .cghidEventTap)
		}
		if expected == .smartMagnify {
			cursorBadge.show(label: "Zooming", keys: modifierGlyphs(from: held), at: p)
			return try post(.none)
		}
		let gLabel: String
		let gDetail: String?
		switch kind {
		case "pinch": gLabel = "Zooming"; gDetail = nil
		case "rotate": gLabel = "Rotating"; gDetail = nil
		case "swipe":
			gLabel = "Swiping"
			let arrows: [String: String] = ["up": "↑", "down": "↓", "left": "←", "right": "→"]
			gDetail = arrows[step["direction"] as? String ?? ""]
		default: gLabel = "Gesture"; gDetail = nil
		}
		cursorBadge.show(label: gLabel, keys: modifierGlyphs(from: held), detail: gDetail, at: p)
		try post(.began)
		do {
			if expected != .swipe {
				let ms = step["ms"] as? Int ?? 240, n = max(1, (ms + 14) / 15)
				let sample = try num(step, "delta") / Double(n)
				for i in 1...n {
					try delay(i * ms / n - (i - 1) * ms / n)
					try post(.changed, sample)
				}
			}
			try post(.ended)
		} catch {
			try? post(.cancelled)
			throw error
		}
	}

	func scroll(_ event: [String: Any], at p: CGPoint) throws {
		let unit = event["unit"] as? String
		let pan = event["type"] as? String == "pan"
		let pixels = pan || unit == "pixel"
		let step: Int32 = pixels ? 12 : unit == "tick" ? 1 : 3
		var dx = Int32(event["dx"] as? Int ?? 0), dy = Int32(event["dy"] as? Int ?? 0)
		let arrow: String? = dy > 0 ? "↑" : dy < 0 ? "↓" : dx > 0 ? "←" : dx < 0 ? "→" : nil
		cursorBadge.show(label: pan ? "Panning" : "Scrolling", keys: modifierGlyphs(from: held), detail: arrow, at: p)
		var scrolling = false
		func turn(_ x: Int32, _ y: Int32, _ phase: CGScrollPhase) throws {
			try checkCursor(p, starting: phase == .began, finishing: phase == .cancelled)
			guard let e = CGEvent(scrollWheelEvent2Source: source, units: pixels ? .pixel : .line, wheelCount: 2, wheel1: y, wheel2: x, wheel3: 0) else { throw failed }
			e.flags = flags
			e.location = p
			if pixels {
				e.setIntegerValueField(.scrollWheelEventScrollPhase, value: Int64(phase.rawValue))
				scrolling = phase == .began || phase == .changed
			}
			e.post(tap: .cghidEventTap)
		}
		defer { if scrolling { try? turn(0, 0, .cancelled) } }
		if pan {
			let ms = event["ms"] as? Int ?? 240
			let n = max(1, min((ms + 14) / 15, max(abs(Int(dx)), abs(Int(dy)))))
			for i in 1...n {
				func part(_ d: Int32) -> Int32 { Int32(Int(d) * i / n - Int(d) * (i - 1) / n) }
				try turn(part(-dx), part(-dy), i == 1 ? .began : .changed)
				try delay(ms * i / n - ms * (i - 1) / n)
			}
			return try turn(0, 0, .ended)
		}
		var phase = CGScrollPhase.began
		while dx != 0 || dy != 0 {
			let sx = max(-step, min(step, dx)), sy = max(-step, min(step, dy))
			try turn(sx, sy, phase)
			phase = .changed
			dx -= sx; dy -= sy
			try delay(15)
		}
		if pixels { try turn(0, 0, .ended) }
	}

	func validate(_ events: [[String: Any]]) throws {
		for event in events {
			if let key = event["key"] as? String { _ = try code(key) }
		}
	}

	func play(_ events: [[String: Any]], capture: () throws -> Void) throws {
		defer {
			if let p = last { for b in pressed.reversed() { try? button(b, false, p, 1) } }
			for k in held.reversed() { try? keyEvent(k, down: false) }
		}
		// A key posted directly to the app can overtake a move sent through the window
		// server. Let the hover reach the editor first, and don't press a shortcut if
		// the pointer has since moved away. Dragging tools may warp the cursor themselves.
		var hover: TimeInterval?
		for event in events {
			let type = event["type"] as? String ?? ""
			if let since = hover, let p = last, type == "keyDown" || type == "keyRepeat" || type == "text" {
				let remaining = 0.03 - (ProcessInfo.processInfo.systemUptime - since)
				if remaining > 0 { try delay(Int(ceil(remaining * 1000))) }
				try checkCursor(p)
				hover = nil
			}
			switch type {
			case "wait": try delay(event["ms"] as? Int ?? 0)
			case "capture":
				try check()
				try capture()
				try check()
			case "text":
				guard let text = event["text"] as? String else { throw failed }
				try typeText(text, delayMs: event["delayMs"] as? Int ?? 0)
			case "pinch", "rotate", "swipe", "smartZoom", "pan":
				let p = CGPoint(x: try num(event, "x"), y: try num(event, "y"))
				if type == "pan" { try scroll(event, at: p) } else { try gesture(event, at: p) }
				hover = ProcessInfo.processInfo.systemUptime
			case "keyDown", "keyUp", "keyRepeat":
				try check()
				try keyEvent(event["key"] as? String ?? "", down: type != "keyUp", repeating: type == "keyRepeat")
			case "move", "down", "up", "scroll":
				let p = CGPoint(x: try num(event, "x"), y: try num(event, "y"))
				let pen = event["pen"] as? [String: Double]
				hover = nil
				if type == "scroll" {
					try scroll(event, at: p)
				} else if type == "move" {
					try check(p)
					let b = pressed.last
					let motion: CGEventType = b == nil ? .mouseMoved : b == .left ? .leftMouseDragged : b == .right ? .rightMouseDragged : .otherMouseDragged
					try mouse(motion, p, b ?? .left, count: b.flatMap { counts[$0] } ?? 0, pen: pen)
					if b == nil { hover = ProcessInfo.processInfo.systemUptime }
				} else {
					try check(p)
					guard let b = buttons[event["button"] as? String ?? ""] else { throw failed }
					try button(b, type == "down", p, event["count"] as? Int ?? 1, pen: pen)
				}
			default: throw failed
			}
		}
	}
}

// ---- pictures ------------------------------------------------------------------------------------

func runTool(_ path: String, _ args: [String]) -> (Int32, String) {
	let p = Process()
	p.executableURL = URL(fileURLWithPath: path)
	p.arguments = args
	let err = Pipe()
	p.standardError = err
	p.standardOutput = FileHandle.nullDevice
	do { try p.run() } catch { return (-1, "\(error.localizedDescription)") }
	let data = err.fileHandleForReading.readDataToEndOfFile()
	p.waitUntilExit()
	return (p.terminationStatus, String(data: data, encoding: .utf8) ?? "")
}

/** The window server's number for a window of an app, found by where the window is. */
func windowNumber(pid: pid_t, at f: CGRect) -> Int? {
	guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
	for w in list {
		guard (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid, (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 else { continue }
		guard let b = w[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: b), let id = (w[kCGWindowNumber as String] as? NSNumber)?.intValue else { continue }
		if alike(rect, f) { return id }
	}
	return nil
}

func alike(_ a: CGRect, _ b: CGRect) -> Bool {
	return abs(a.minX - b.minX) < 3 && abs(a.minY - b.minY) < 3 && abs(a.width - b.width) < 3 && abs(a.height - b.height) < 3
}

/**
 * The area that holds a window and what its app has open over it that is no window of its own:
 * a menu, a sheet, a popover. nil when there is nothing of the kind. `own` are the frames of the
 * app's windows, which stay out of it: another document is not part of this one.
 */
func withAttached(pid: pid_t, window f: CGRect, own: [CGRect]) -> (area: CGRect, parts: [CGRect])? {
	guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
	var above: [CGRect] = []
	// The list goes from the front to the back: what comes after the window is behind it.
	for w in list {
		if let num = (w[kCGWindowNumber as String] as? NSNumber)?.intValue, screenGlow.owns(windowNumber: num) || cursorBadge.owns(windowNumber: num) { continue }
		guard (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid else { continue }
		guard let b = w[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: b) else { continue }
		let layer = (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
		if layer == 0 && alike(rect, f) { break }
		// 25 is the level of the icons in the menu bar: an app's icon there is not part of its window.
		if layer == 25 || ((w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) <= 0 || rect.width < 2 || rect.height < 2 { continue }
		if layer == 0 && own.contains(where: { alike($0, rect) }) { continue }
		above.append(rect)
	}
	var area = f
	var parts = [f]
	var grew = true
	// A submenu hangs on a menu, not on the window: so again until nothing is added.
	while grew {
		grew = false
		for (i, r) in above.enumerated().reversed() where r.intersects(area.insetBy(dx: -8, dy: -8)) {
			area = area.union(r)
			parts.append(r)
			above.remove(at: i)
			grew = true
		}
	}
	return parts.count > 1 ? (area, parts) : nil
}

/** The part of an area that is on a screen, in whole points. */
func onScreens(_ r: CGRect) -> CGRect {
	var all = CGRect.null
	for d in displays() { all = all.union(CGRect(x: d["x"] as! Int, y: d["y"] as! Int, width: d["w"] as! Int, height: d["h"] as! Int)) }
	let part = all.isNull ? r : r.intersection(all)
	if part.isNull || part.width < 2 || part.height < 2 { return .null }
	let x = part.minX.rounded(.down)
	let y = part.minY.rounded(.down)
	return CGRect(x: x, y: y, width: (part.maxX - x).rounded(.down), height: (part.maxY - y).rounded(.down))
}

func pixels(_ file: URL) -> (Double, Double)? {
	guard let src = CGImageSourceCreateWithURL(file as CFURL, nil), let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any] else { return nil }
	guard let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue, let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue else { return nil }
	return (w, h)
}

/** Whose window is on top at a point, including floating panels/sheets/dialogs above normal layer 0. */
func windowOwner(at p: CGPoint) -> pid_t? {
	guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
	for w in list {
		if let num = (w[kCGWindowNumber as String] as? NSNumber)?.intValue, screenGlow.owns(windowNumber: num) || cursorBadge.owns(windowNumber: num) { continue }
		let layer = (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
		guard layer >= 0, ((w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) > 0 else { continue }
		guard let b = w[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: b), rect.contains(p) else { continue }
		return (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
	}
	return nil
}

func displays() -> [[String: Any]] {
	var ids = [CGDirectDisplayID](repeating: 0, count: 16)
	var count: UInt32 = 0
	guard CGGetActiveDisplayList(16, &ids, &count) == .success else { return [] }
	return (0..<Int(count)).map { i in
		let b = CGDisplayBounds(ids[i])
		return ["index": i + 1, "x": Int(b.minX), "y": Int(b.minY), "w": Int(b.width), "h": Int(b.height), "main": CGDisplayIsMain(ids[i]) != 0]
	}
}

/** Crop in original pixels, before scaling. Return the actual pixel-aligned region to the server. */
func shrinkImage(_ srcImage: CGImage, to: URL, edge: Double, area: Double, keep: [CGRect], crop: [String: Any]?, sample: Bool) throws -> (Int, Int, [String: Double]?) {
	var image = srcImage
	var keep = keep
	var region: [String: Double]?
	if let c = crop {
		let width = Double(image.width), height = Double(image.height)
		let raw = CGRect(x: try num(c, "x") * width, y: try num(c, "y") * height, width: try num(c, "w") * width, height: try num(c, "h") * height)
		let rect = raw.integral.intersection(CGRect(x: 0, y: 0, width: width, height: height))
		guard !rect.isEmpty, let piece = image.cropping(to: rect) else { throw Fail(code: "failed", message: "the crop is outside the picture") }
		image = piece
		region = ["x": rect.minX / width, "y": rect.minY / height, "w": rect.width / width, "h": rect.height / height]
		// Preserve the mask around attached menus, even if the entire crop is in a gap.
		keep = keep.map { CGRect(x: ($0.minX * width - rect.minX) / rect.width, y: ($0.minY * height - rect.minY) / rect.height, width: $0.width * width / rect.width, height: $0.height * height / rect.height) }
	}
	let W = Double(image.width)
	let H = Double(image.height)
	let scale = min(1, edge / max(W, H), (area / (W * H)).squareRoot())
	let w = max(1, Int((W * scale).rounded()))
	let h = max(1, Int((H * scale).rounded()))
	guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw Fail(code: "failed", message: "the picture could not be made smaller") }
	// `keep`: the parts of the picture that are shown, as fractions of it from its top left corner.
	// The rest stays grey: a picture of one app does not show what lies beside it on the screen.
	ctx.setFillColor(CGColor(gray: keep.isEmpty ? 1 : 0.5, alpha: 1))
	ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
	if !keep.isEmpty { ctx.clip(to: keep.map { CGRect(x: $0.minX * Double(w), y: (1 - $0.maxY) * Double(h), width: $0.width * Double(w), height: $0.height * Double(h)) }) }
	ctx.interpolationQuality = .high
	ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
	if sample {
		guard let pixels = ctx.data?.assumingMemoryBound(to: UInt8.self) else { throw Fail(code: "failed", message: "could not sample the window") }
		var rgb = Data(capacity: w * h * 3)
		for y in 0..<h {
			let row = pixels.advanced(by: y * ctx.bytesPerRow)
			for x in 0..<w { rgb.append(row.advanced(by: 4 * x), count: 3) }
		}
		try rgb.write(to: to)
		return (w, h, region)
	}
	guard let small = ctx.makeImage(), let dest = CGImageDestinationCreateWithURL(to as CFURL, (crop == nil ? "public.jpeg" : "public.png") as CFString, 1, nil) else { throw Fail(code: "failed", message: "the picture could not be written") }
	CGImageDestinationAddImage(dest, small, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
	guard CGImageDestinationFinalize(dest) else { throw Fail(code: "failed", message: "the picture could not be written") }
	return (w, h, region)
}

func shrink(_ from: URL, to: URL, edge: Double, area: Double, keep: [CGRect], crop: [String: Any]?, sample: Bool) throws -> (Int, Int, [String: Double]?) {
	guard let src = CGImageSourceCreateWithURL(from as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { throw Fail(code: "failed", message: "the picture could not be read") }
	return try shrinkImage(image, to: to, edge: edge, area: area, keep: keep, crop: crop, sample: sample)
}

/** Whether a bundle identifier belongs to the Pine desktop app (packaged or dev copy). */
func isPineDesktop(bundle: String?) -> Bool {
	guard let b = bundle else { return false }
	return b == "dev.pine.desktop" || b.hasPrefix("dev.pine.desktop.")
}

func backingScale(displayID: CGDirectDisplayID) -> CGFloat {
	let key = NSDeviceDescriptionKey("NSScreenNumber")
	for s in NSScreen.screens {
		if let num = s.deviceDescription[key] as? NSNumber, num.uint32Value == displayID {
			return max(1.0, s.backingScaleFactor)
		}
	}
	return max(1.0, NSScreen.main?.backingScaleFactor ?? 2.0)
}

func backingScale(for rect: CGRect) -> CGFloat {
	let screens = NSScreen.screens
	guard !screens.isEmpty else { return 2.0 }
	let mainH = screens[0].frame.height
	let pt = NSPoint(x: rect.midX, y: mainH - rect.midY)
	if let s = screens.first(where: { $0.frame.contains(pt) }) { return max(1.0, s.backingScaleFactor) }
	return max(1.0, NSScreen.main?.backingScaleFactor ?? 2.0)
}

/**
 * Flicker-free capture via ScreenCaptureKit (macOS 14+): excludes Pine's own overlays (border glow,
 * notice pill, cursor badge) and any floating Pine desktop window (`windowLayer > 0`) from agent
 * screenshots while leaving them visible to external screen recorders (QuickTime, OBS, Cmd+Shift+5).
 */
@available(macOS 14.0, *)
func captureScreenCaptureKit(windowId: Int?, expectedWindow: CGRect?, area: CGRect, targetPid: pid_t?) -> (image: CGImage?, wrongWindowSize: Bool) {
	var shareDone = false
	var shareContent: SCShareableContent?
	SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, _ in
		shareContent = content
		shareDone = true
	}
	let shareDeadline = Date().addingTimeInterval(4.0)
	while !shareDone && Date() < shareDeadline {
		RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.005))
	}
	guard let content = shareContent else { return (nil, false) }

	func grab(filter: SCContentFilter, cfg: SCStreamConfiguration) -> CGImage? {
		var done = false
		var out: CGImage?
		SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { cg, _ in
			out = cg
			done = true
		}
		let deadline = Date().addingTimeInterval(5.0)
		while !done && Date() < deadline {
			RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.005))
		}
		return out
	}

	if let wid = windowId, let expected = expectedWindow {
		guard let scWin = content.windows.first(where: { $0.windowID == CGWindowID(wid) }) else { return (nil, false) }
		let filter = SCContentFilter(desktopIndependentWindow: scWin)
		let scale = backingScale(for: scWin.frame)
		let cfg = SCStreamConfiguration()
		cfg.width = max(1, Int((scWin.frame.width * scale).rounded()))
		cfg.height = max(1, Int((scWin.frame.height * scale).rounded()))
		cfg.showsCursor = false
		cfg.scalesToFit = false
		cfg.ignoreShadowsSingleWindow = true
		guard let cg = grab(filter: filter, cfg: cfg) else { return (nil, false) }
		let W = Double(cg.width), H = Double(cg.height)
		let k = (W / expected.width).rounded()
		if k < 1 || abs(W - expected.width * k) > 2 * k || abs(H - expected.height * k) > 2 * k {
			return (nil, true)
		}
		return (cg, false)
	}

	// Screen region / attached menu / full display capture: only when contained on a single display.
	guard let disp = content.displays.first(where: { $0.frame.insetBy(dx: -2, dy: -2).contains(area) }) else {
		return (nil, false)
	}
	let excluded = content.windows.filter { w in
		let wid = Int(w.windowID)
		if screenGlow.owns(windowNumber: wid) || cursorBadge.owns(windowNumber: wid) { return true }
		if isPineDesktop(bundle: w.owningApplication?.bundleIdentifier), w.windowLayer > 0 {
			if let tp = targetPid, w.owningApplication?.processID == tp { return false }
			return true
		}
		return false
	}
	let filter = SCContentFilter(display: disp, excludingWindows: excluded)
	let scale = backingScale(displayID: disp.displayID)
	let cfg = SCStreamConfiguration()
	cfg.sourceRect = CGRect(x: area.minX - disp.frame.minX, y: area.minY - disp.frame.minY, width: area.width, height: area.height)
	cfg.width = max(1, Int((area.width * scale).rounded()))
	cfg.height = max(1, Int((area.height * scale).rounded()))
	cfg.showsCursor = false
	cfg.scalesToFit = false
	return (grab(filter: filter, cfg: cfg), false)
}

// ---- live single-window preview stream (macOS 14+) -----------------------------------------------

@available(macOS 14.0, *)
final class LiveWindowStream: NSObject, SCStreamOutput, SCStreamDelegate {
	private var stream: SCStream?
	private var windowId: CGWindowID = 0
	private var filePath: String = ""
	private var outW = 0
	private var outH = 0
	private let queue = DispatchQueue(label: "com.pmndre.pine.computer.stream", qos: .utility)
	private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
	private let stateLock = NSLock()
	private var active = false

	private func writeJpeg(_ cg: CGImage, to path: String) {
		let tmp = URL(fileURLWithPath: path + ".tmp")
		let dst = URL(fileURLWithPath: path)
		guard let dest = CGImageDestinationCreateWithURL(tmp as CFURL, "public.jpeg" as CFString, 1, nil) else { return }
		CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.72] as CFDictionary)
		guard CGImageDestinationFinalize(dest) else {
			try? FileManager.default.removeItem(at: tmp)
			return
		}
		_ = rename(tmp.path, dst.path)
	}

	func start(windowId wid: Int, pid: pid_t, expected: CGRect?, file: String, edge: Double, fps: Int) -> (ok: Bool, wid: Int, w: Int, h: Int) {
		stateLock.lock()
		let same = active && wid > 0 && self.windowId == CGWindowID(wid) && self.filePath == file && stream != nil
		let curW = outW, curH = outH, curWid = Int(self.windowId)
		stateLock.unlock()
		if same { return (true, curWid, curW, curH) }
		stop()

		var shareDone = false
		var shareContent: SCShareableContent?
		SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { content, _ in
			shareContent = content
			shareDone = true
		}
		let shareDeadline = Date().addingTimeInterval(2.5)
		while !shareDone && Date() < shareDeadline {
			RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.005))
		}
		let pidWins = (shareContent?.windows ?? []).filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 && $0.frame.width > 1 && $0.frame.height > 1 }
		let scWin = (wid > 0 ? shareContent?.windows.first(where: { $0.windowID == CGWindowID(wid) }) : nil)
			?? (expected != nil ? pidWins.first(where: { abs($0.frame.minX - expected!.minX) <= 4 && abs($0.frame.minY - expected!.minY) <= 4 && abs($0.frame.width - expected!.width) <= 4 && abs($0.frame.height - expected!.height) <= 4 }) : nil)
			?? pidWins.first(where: { $0.isOnScreen && !($0.title ?? "").isEmpty })
			?? pidWins.first(where: { $0.isOnScreen })
			?? pidWins.first
		guard let scWin = scWin else {
			return (false, 0, 0, 0)
		}

		let scale = backingScale(for: scWin.frame)
		let srcW = max(2.0, Double(scWin.frame.width * scale))
		let srcH = max(2.0, Double(scWin.frame.height * scale))
		let fit = min(1.0, max(160.0, edge) / max(srcW, srcH))
		let w = max(2, (Int((srcW * fit).rounded()) / 2) * 2)
		let h = max(2, (Int((srcH * fit).rounded()) / 2) * 2)

		let filter = SCContentFilter(desktopIndependentWindow: scWin)
		let cfg = SCStreamConfiguration()
		cfg.width = w
		cfg.height = h
		cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, min(10, fps))))
		cfg.queueDepth = 2
		cfg.showsCursor = false
		cfg.scalesToFit = true
		cfg.ignoreShadowsSingleWindow = true
		cfg.pixelFormat = kCVPixelFormatType_32BGRA

		// Seed an immediate initial frame: SCStream on desktopIndependentWindow is damage-driven
		// and may not deliver a sample buffer until the background window repaints.
		var initDone = false
		var initImg: CGImage?
		SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { cg, _ in
			initImg = cg
			initDone = true
		}
		let initDeadline = Date().addingTimeInterval(1.5)
		while !initDone && Date() < initDeadline {
			RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.005))
		}
		if let cg = initImg {
			writeJpeg(cg, to: file)
		}

		let s = SCStream(filter: filter, configuration: cfg, delegate: self)
		do {
			try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
		} catch {
			return (initImg != nil, Int(scWin.windowID), w, h)
		}

		stateLock.lock()
		self.stream = s
		self.windowId = scWin.windowID
		self.filePath = file
		self.outW = w
		self.outH = h
		self.active = true
		stateLock.unlock()

		var started = false
		var startErr: Error?
		s.startCapture { err in
			startErr = err
			started = true
		}
		let deadline = Date().addingTimeInterval(2.0)
		while !started && Date() < deadline {
			RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.005))
		}
		if !started || startErr != nil {
			stop()
			return (initImg != nil, Int(scWin.windowID), w, h)
		}
		return (true, Int(scWin.windowID), w, h)
	}

	func stop() {
		stateLock.lock()
		let s = stream
		stream = nil
		active = false
		windowId = 0
		stateLock.unlock()
		s?.stopCapture { _ in }
	}

	func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
		guard type == .screen, sampleBuffer.isValid else { return }
		if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
		   let statusRaw = attachments.first?[.status] as? Int,
		   let status = SCFrameStatus(rawValue: statusRaw),
		   status != .complete {
			return
		}
		guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
		stateLock.lock()
		let path = active ? filePath : ""
		stateLock.unlock()
		guard !path.isEmpty else { return }

		let ci = CIImage(cvPixelBuffer: pb)
		let rect = CGRect(x: 0, y: 0, width: CVPixelBufferGetWidth(pb), height: CVPixelBufferGetHeight(pb))
		guard let cg = ciContext.createCGImage(ci, from: rect) else { return }
		writeJpeg(cg, to: path)
	}

	func stream(_ stream: SCStream, didStopWithError error: Error) {
		stateLock.lock()
		if self.stream === stream {
			self.stream = nil
			self.active = false
			self.windowId = 0
		}
		stateLock.unlock()
	}
}

var liveStreamBox: AnyObject?

@available(macOS 14.0, *)
func getLiveStream() -> LiveWindowStream {
	if let existing = liveStreamBox as? LiveWindowStream { return existing }
	let created = LiveWindowStream()
	liveStreamBox = created
	return created
}

// ---- full-display steering glow ------------------------------------------------------------------

/**
 * Pmndre green (#5de4c7) faded border drawn around the display pine is actively steering.
 * Click-through, non-activating, above all apps and Spaces, and excluded from screen captures.
 */
final class GlowView: NSView {
	override var isOpaque: Bool { return false }

	override func draw(_ dirtyRect: NSRect) {
		guard let ctx = NSGraphicsContext.current?.cgContext else { return }
		let b = bounds
		let w = b.width
		let h = b.height
		guard w > 4, h > 4 else { return }
		ctx.clear(b)

		let cs = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
		let r: CGFloat = 93.0 / 255.0
		let g: CGFloat = 228.0 / 255.0
		let bl: CGFloat = 199.0 / 255.0
		let rgba = { (a: CGFloat) -> CGColor in CGColor(colorSpace: cs, components: [r, g, bl, a])! }
		let colors = [rgba(0.34), rgba(0.12), rgba(0.0)] as CFArray
		let locs: [CGFloat] = [0.0, 0.35, 1.0]
		guard let grad = CGGradient(colorsSpace: cs, colors: colors, locations: locs) else { return }

		let d = min(38.0, min(w, h) * 0.25)
		// Four mitered trapezoids meet cleanly on 45-degree corner diagonals without double-stacking brightness.
		let edges: [([CGPoint], CGPoint, CGPoint)] = [
			([CGPoint(x: 0, y: h), CGPoint(x: w, y: h), CGPoint(x: w - d, y: h - d), CGPoint(x: d, y: h - d)], CGPoint(x: 0, y: h), CGPoint(x: 0, y: h - d)),
			([CGPoint(x: 0, y: 0), CGPoint(x: w, y: 0), CGPoint(x: w - d, y: d), CGPoint(x: d, y: d)], CGPoint(x: 0, y: 0), CGPoint(x: 0, y: d)),
			([CGPoint(x: 0, y: 0), CGPoint(x: 0, y: h), CGPoint(x: d, y: h - d), CGPoint(x: d, y: d)], CGPoint(x: 0, y: 0), CGPoint(x: d, y: 0)),
			([CGPoint(x: w, y: 0), CGPoint(x: w, y: h), CGPoint(x: w - d, y: h - d), CGPoint(x: w - d, y: d)], CGPoint(x: w, y: 0), CGPoint(x: w - d, y: 0)),
		]
		for (pts, start, end) in edges {
			ctx.saveGState()
			ctx.beginPath()
			ctx.addLines(between: pts)
			ctx.closePath()
			ctx.clip()
			ctx.drawLinearGradient(grad, start: start, end: end, options: [])
			ctx.restoreGState()
		}

		ctx.setStrokeColor(rgba(0.36))
		ctx.setLineWidth(6.0)
		ctx.stroke(b.insetBy(dx: 3.0, dy: 3.0))

		ctx.setStrokeColor(rgba(0.92))
		ctx.setLineWidth(2.5)
		ctx.stroke(b.insetBy(dx: 1.25, dy: 1.25))
	}
}

/** Centered floating pill ("Pine is using your computer") shown briefly when steering begins. */
final class PillView: NSView {
	static let shadowPad: CGFloat = 32
	var text: String = ""
	override var isOpaque: Bool { return false }

	static func preferredSize(for text: String) -> NSSize {
		let font = NSFont.systemFont(ofSize: 15.5, weight: .semibold)
		let attr = NSAttributedString(string: text, attributes: [.font: font])
		let textSize = attr.size()
		let pillH = max(44.0, ceil(textSize.height) + 22.0)
		let pillW = 20.0 + 8.0 + 10.0 + ceil(textSize.width) + 20.0 + 2.0
		return NSSize(width: pillW + shadowPad * 2, height: pillH + shadowPad * 2)
	}

	override func draw(_ dirtyRect: NSRect) {
		guard !text.isEmpty, let ctx = NSGraphicsContext.current?.cgContext else { return }
		ctx.clear(bounds)

		let font = NSFont.systemFont(ofSize: 15.5, weight: .semibold)
		let textColor = NSColor(srgbRed: 0.082, green: 0.420, blue: 0.353, alpha: 1)
		let attrText = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: textColor])
		let textSize = attrText.size()
		let dotSize: CGFloat = 8
		let dotGap: CGFloat = 10
		let padX: CGFloat = 20
		let pillRect = bounds.insetBy(dx: PillView.shadowPad, dy: PillView.shadowPad)
		guard pillRect.width > 4, pillRect.height > 4 else { return }
		let pillPath = CGPath(roundedRect: pillRect, cornerWidth: pillRect.height / 2, cornerHeight: pillRect.height / 2, transform: nil)

		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 22, color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.28))
		ctx.setFillColor(CGColor(srgbRed: 0.957, green: 0.986, blue: 0.976, alpha: 0.96))
		ctx.addPath(pillPath)
		ctx.fillPath()
		ctx.restoreGState()

		ctx.saveGState()
		ctx.setStrokeColor(CGColor(srgbRed: 0.24, green: 0.80, blue: 0.67, alpha: 0.32))
		ctx.setLineWidth(1)
		ctx.addPath(CGPath(roundedRect: pillRect.insetBy(dx: 0.5, dy: 0.5), cornerWidth: (pillRect.height - 1) / 2, cornerHeight: (pillRect.height - 1) / 2, transform: nil))
		ctx.strokePath()
		ctx.restoreGState()

		let dotRect = CGRect(x: pillRect.minX + padX, y: pillRect.midY - dotSize / 2, width: dotSize, height: dotSize)
		ctx.setFillColor(CGColor(srgbRed: 0.22, green: 0.78, blue: 0.65, alpha: 0.95))
		ctx.fillEllipse(in: dotRect)

		let textPoint = CGPoint(x: dotRect.maxX + dotGap, y: pillRect.midY - textSize.height / 2 + 0.5)
		attrText.draw(at: textPoint)
	}
}

final class ScreenGlow {
	private var window: NSPanel?
	private var container: NSView?
	private var view: GlowView?
	private var pill: PillView?
	private var timer: Timer?
	private var pillWork: DispatchWorkItem?
	private var generation = 0

	func owns(windowNumber: Int) -> Bool {
		return window != nil && window!.windowNumber == windowNumber
	}

	func setSharingType(_ type: NSWindow.SharingType) {
		window?.sharingType = type
	}

	private func pickScreen(pid: pid_t?, x: Double?, y: Double?) -> NSScreen? {
		let screens = NSScreen.screens
		guard !screens.isEmpty else { return nil }
		let mainH = screens[0].frame.height
		let screenAt = { (cx: Double, cy: Double) -> NSScreen? in
			let pt = NSPoint(x: cx, y: mainH - cy)
			return screens.first { $0.frame.contains(pt) }
		}
		if let x = x, let y = y, let s = screenAt(x, y) { return s }
		if let pid = pid, pid > 0 {
			for w in windowsOf(appElement(pid)) {
				if (copy(w, "AXMinimized") as? Bool) == true { continue }
				if let f = frame(w), f.width > 1, f.height > 1, let s = screenAt(Double(f.midX), Double(f.midY)) { return s }
			}
		}
		return NSScreen.main ?? screens[0]
	}

	private func layoutPill(in size: NSSize) {
		guard let pv = pill, !pv.text.isEmpty else { return }
		let sz = PillView.preferredSize(for: pv.text)
		pv.frame = NSRect(x: round((size.width - sz.width) / 2), y: round((size.height - sz.height) / 2), width: sz.width, height: sz.height)
	}

	private func showPill(text: String, noticeMs: Int, in size: NSSize, scale: CGFloat) {
		guard let pv = pill else { return }
		pillWork?.cancel()
		pillWork = nil
		pv.text = text
		layoutPill(in: size)
		pv.isHidden = false
		pv.needsDisplay = true
		pv.displayIfNeeded()

		let total = max(0.8, min(10.0, Double(noticeMs) / 1000.0))
		let fadeIn = min(0.22, total * 0.2)
		let fadeOut = min(0.55, total * 0.35)
		let tIn = fadeIn / total
		let tOut = max(tIn, (total - fadeOut) / total)
		if let layer = pv.layer {
			layer.contentsScale = scale
			layer.removeAnimation(forKey: "pinePill")
			layer.opacity = 0
			let anim = CAKeyframeAnimation(keyPath: "opacity")
			anim.values = [0.0, 1.0, 1.0, 0.0]
			anim.keyTimes = [0.0, NSNumber(value: tIn), NSNumber(value: tOut), 1.0]
			anim.timingFunctions = [
				CAMediaTimingFunction(name: .easeOut),
				CAMediaTimingFunction(name: .linear),
				CAMediaTimingFunction(name: .easeInEaseOut),
			]
			anim.duration = total
			anim.fillMode = .forwards
			anim.isRemovedOnCompletion = false
			layer.add(anim, forKey: "pinePill")
			CATransaction.flush()
		}
		let work = DispatchWorkItem { [weak self] in
			self?.clearPill()
		}
		pillWork = work
		DispatchQueue.main.asyncAfter(deadline: .now() + total + 0.1, execute: work)
	}

	private func clearPill() {
		pillWork?.cancel()
		pillWork = nil
		pill?.layer?.removeAnimation(forKey: "pinePill")
		pill?.isHidden = true
	}

	func show(pid: pid_t?, x: Double?, y: Double?, ms: Int, text: String? = nil, noticeMs: Int = 2800) {
		if ms <= 0 {
			hide(immediate: true)
			return
		}
		guard let screen = pickScreen(pid: pid, x: x, y: y) else { return }
		let frame = screen.frame
		let win: NSPanel
		let v: GlowView
		if let existing = window, let ev = view, let root = container {
			win = existing
			v = ev
			if win.frame != frame {
				win.setFrame(frame, display: true)
				root.frame = NSRect(origin: .zero, size: frame.size)
				v.frame = NSRect(origin: .zero, size: frame.size)
				v.needsDisplay = true
				layoutPill(in: frame.size)
			}
		} else {
			win = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
			win.isOpaque = false
			win.backgroundColor = .clear
			win.hasShadow = false
			win.hidesOnDeactivate = false
			win.ignoresMouseEvents = true
			win.level = .screenSaver
			win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
			win.sharingType = .readOnly
			win.isReleasedWhenClosed = false
			win.setAccessibilityElement(false)
			win.alphaValue = 0

			let root = NSView(frame: NSRect(origin: .zero, size: frame.size))
			root.wantsLayer = true
			root.autoresizingMask = [.width, .height]

			v = GlowView(frame: NSRect(origin: .zero, size: frame.size))
			v.wantsLayer = true
			v.autoresizingMask = [.width, .height]
			root.addSubview(v)

			let pv = PillView(frame: .zero)
			pv.wantsLayer = true
			pv.isHidden = true
			root.addSubview(pv)

			win.contentView = root
			window = win
			container = root
			view = v
			pill = pv
		}
		generation += 1
		win.orderFrontRegardless()
		if v.layer?.animation(forKey: "pinePulse") == nil {
			let pulse = CABasicAnimation(keyPath: "opacity")
			pulse.fromValue = 1.0
			pulse.toValue = 0.74
			pulse.duration = 1.15
			pulse.autoreverses = true
			pulse.repeatCount = .infinity
			pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
			v.layer?.add(pulse, forKey: "pinePulse")
		}
		if let msg = text?.trimmingCharacters(in: .whitespacesAndNewlines), !msg.isEmpty, noticeMs > 0 {
			showPill(text: msg, noticeMs: noticeMs, in: frame.size, scale: screen.backingScaleFactor)
		}
		NSAnimationContext.runAnimationGroup { ctx in
			ctx.duration = 0.18
			win.animator().alphaValue = 1.0
		}
		timer?.invalidate()
		let gen = generation
		timer = Timer.scheduledTimer(withTimeInterval: Double(ms) / 1000.0, repeats: false) { [weak self] _ in
			guard let self = self, self.generation == gen else { return }
			self.hide(immediate: false)
		}
	}

	func hide(immediate: Bool) {
		timer?.invalidate()
		timer = nil
		cursorBadge.hide(immediate: immediate)
		guard let win = window else { return }
		generation += 1
		let gen = generation
		if immediate {
			clearPill()
			view?.layer?.removeAnimation(forKey: "pinePulse")
			win.alphaValue = 0
			win.orderOut(nil)
			return
		}
		NSAnimationContext.runAnimationGroup({ ctx in
			ctx.duration = 0.42
			win.animator().alphaValue = 0.0
		}, completionHandler: { [weak self] in
			guard let self = self, self.generation == gen else { return }
			self.clearPill()
			self.view?.layer?.removeAnimation(forKey: "pinePulse")
			win.orderOut(nil)
		})
	}
}

let screenGlow = ScreenGlow()

// ---- cursor-attached action & keycap badge (KeyCastr-style) -------------------------------------

/** Standard macOS glyph order for held modifier keys (⌃ ⌥ ⇧ ⌘ fn). */
func modifierGlyphs(from held: [String]) -> [String] {
	var out: [String] = []
	let has = { (a: String, b: String) -> Bool in held.contains(a) || held.contains(b) }
	if has("ctrl", "rightctrl") { out.append("⌃") }
	if has("alt", "rightalt") { out.append("⌥") }
	if has("shift", "rightshift") { out.append("⇧") }
	if has("cmd", "rightcmd") { out.append("⌘") }
	if held.contains("fn") { out.append("fn") }
	return out
}

/** Human-readable macOS keycap glyph for a key name. */
func macKeyGlyph(_ key: String) -> String {
	switch key {
	case "cmd", "rightcmd": return "⌘"
	case "shift", "rightshift": return "⇧"
	case "alt", "rightalt": return "⌥"
	case "ctrl", "rightctrl": return "⌃"
	case "fn": return "fn"
	case "return", "numpadenter": return "↩"
	case "tab": return "⇥"
	case "space": return "Space"
	case "delete": return "⌫"
	case "forwarddelete": return "⌦"
	case "escape": return "⎋"
	case "left": return "←"
	case "right": return "→"
	case "up": return "↑"
	case "down": return "↓"
	case "home": return "↖"
	case "end": return "↘"
	case "pageup": return "⇞"
	case "pagedown": return "⇟"
	case "capslock": return "⇪"
	case "insert": return "Ins"
	case "numpadadd": return "Num +"
	case "numpadsubtract": return "Num −"
	case "numpadmultiply": return "Num ×"
	case "numpaddivide": return "Num ÷"
	case "numpaddecimal": return "Num ."
	case "numpadequal": return "Num ="
	case "numpadclear": return "Clear"
	default:
		if key.hasPrefix("numpad") { return "Num " + key.dropFirst(6) }
		if key.count == 1 { return key.uppercased() }
		if key.hasPrefix("f"), Int(key.dropFirst()) != nil { return key.uppercased() }
		return key.capitalized
	}
}

/** Pointer-attached badge showing the live action ("Clicking", "Typing", "Pressing") and KeyCastr-style keycaps. */
final class CursorBadgeView: NSView {
	static let shadowPad: CGFloat = 14
	enum Corner { case topLeft, topRight, bottomLeft, bottomRight }

	var label: String = ""
	var keys: [String] = []
	var detail: String = ""
	var sharpCorner: Corner = .topLeft
	override var isOpaque: Bool { return false }

	private static let labelFont = NSFont.systemFont(ofSize: 12.5, weight: .semibold)
	private static let keyFont = NSFont.systemFont(ofSize: 11.5, weight: .bold)
	private static let detailFont = NSFont.monospacedSystemFont(ofSize: 11.5, weight: .medium)
	private static let ink = NSColor(srgbRed: 0.090, green: 0.098, blue: 0.133, alpha: 1.0) // --on-accent (#171922)

	static func keycapWidth(_ text: String) -> CGFloat {
		let w = NSAttributedString(string: text, attributes: [.font: keyFont]).size().width
		return max(20.0, ceil(w) + 10.0)
	}

	static func preferredSize(label: String, keys: [String], detail: String) -> NSSize {
		let padLeft: CGFloat = 12
		let padRight: CGFloat = (keys.isEmpty && detail.isEmpty) ? 12 : 14
		let pillH: CGFloat = 30
		var contentW: CGFloat = 0
		if !label.isEmpty {
			contentW += ceil(NSAttributedString(string: label, attributes: [.font: labelFont]).size().width)
		}
		if !keys.isEmpty {
			if contentW > 0 { contentW += 7 }
			for (i, k) in keys.enumerated() {
				if i > 0 { contentW += 3 }
				contentW += keycapWidth(k)
			}
		}
		if !detail.isEmpty {
			if contentW > 0 { contentW += 7 }
			let dw = ceil(NSAttributedString(string: detail, attributes: [.font: detailFont]).size().width)
			contentW += max(18.0, dw + 10.0)
		}
		let pillW = max(36.0, padLeft + contentW + padRight)
		return NSSize(width: pillW + shadowPad * 2, height: pillH + shadowPad * 2)
	}

	/** Asymmetric rounded rect with one tight corner pointing at the cursor tip (like Figma / Claude cursor tags). */
	private func badgePath(in rect: CGRect, r: CGFloat, tight: CGFloat) -> CGPath {
		// CoreGraphics coordinates have origin at bottom-left of view.
		let tl = sharpCorner == .topLeft ? tight : r
		let tr = sharpCorner == .topRight ? tight : r
		let bl = sharpCorner == .bottomLeft ? tight : r
		let br = sharpCorner == .bottomRight ? tight : r
		let path = CGMutablePath()
		path.move(to: CGPoint(x: rect.minX + bl, y: rect.minY))
		path.addLine(to: CGPoint(x: rect.maxX - br, y: rect.minY))
		path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY + br), radius: br)
		path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - tr))
		path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.maxY), tangent2End: CGPoint(x: rect.maxX - tr, y: rect.maxY), radius: tr)
		path.addLine(to: CGPoint(x: rect.minX + tl, y: rect.maxY))
		path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.maxY - tl), radius: tl)
		path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + bl))
		path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.minX + bl, y: rect.minY), radius: bl)
		path.closeSubpath()
		return path
	}

	override func draw(_ dirtyRect: NSRect) {
		guard let ctx = NSGraphicsContext.current?.cgContext else { return }
		ctx.clear(bounds)
		let pillRect = bounds.insetBy(dx: CursorBadgeView.shadowPad, dy: CursorBadgeView.shadowPad)
		guard pillRect.width > 8, pillRect.height > 8 else { return }
		let r = min(13.0, pillRect.height / 2)
		let tight: CGFloat = 4.0
		let path = badgePath(in: pillRect, r: r, tight: tight)

		// Pmndre brand green (#5de4c7) pill with crisp shadow and hairline ink border (readable on dark and light apps).
		ctx.saveGState()
		ctx.setShadow(offset: CGSize(width: 0, height: -3), blur: 10, color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.28))
		ctx.setFillColor(CGColor(srgbRed: 93.0 / 255.0, green: 228.0 / 255.0, blue: 199.0 / 255.0, alpha: 0.96))
		ctx.addPath(path)
		ctx.fillPath()
		ctx.restoreGState()

		ctx.saveGState()
		ctx.setStrokeColor(CGColor(srgbRed: 0.090, green: 0.098, blue: 0.133, alpha: 0.18))
		ctx.setLineWidth(1.0)
		ctx.addPath(badgePath(in: pillRect.insetBy(dx: 0.5, dy: 0.5), r: max(1, r - 0.5), tight: max(1, tight - 0.5)))
		ctx.strokePath()
		ctx.restoreGState()

		var x = pillRect.minX + 12.0
		if !label.isEmpty {
			let attr = NSAttributedString(string: label, attributes: [.font: CursorBadgeView.labelFont, .foregroundColor: CursorBadgeView.ink])
			let sz = attr.size()
			attr.draw(at: CGPoint(x: x, y: pillRect.midY - sz.height / 2 + 0.5))
			x += ceil(sz.width)
		}
		if !keys.isEmpty {
			if !label.isEmpty { x += 7 }
			let capH: CGFloat = 20.0
			for (i, key) in keys.enumerated() {
				if i > 0 { x += 3 }
				let capW = CursorBadgeView.keycapWidth(key)
				let capRect = CGRect(x: x, y: pillRect.midY - capH / 2, width: capW, height: capH)
				let capPath = CGPath(roundedRect: capRect, cornerWidth: 5, cornerHeight: 5, transform: nil)
				ctx.saveGState()
				ctx.setFillColor(CGColor(srgbRed: 0.090, green: 0.098, blue: 0.133, alpha: 0.13))
				ctx.addPath(capPath)
				ctx.fillPath()
				ctx.setStrokeColor(CGColor(srgbRed: 0.090, green: 0.098, blue: 0.133, alpha: 0.25))
				ctx.setLineWidth(1.0)
				ctx.addPath(CGPath(roundedRect: capRect.insetBy(dx: 0.5, dy: 0.5), cornerWidth: 4.5, cornerHeight: 4.5, transform: nil))
				ctx.strokePath()
				ctx.restoreGState()
				let attr = NSAttributedString(string: key, attributes: [.font: CursorBadgeView.keyFont, .foregroundColor: CursorBadgeView.ink])
				let sz = attr.size()
				attr.draw(at: CGPoint(x: capRect.midX - sz.width / 2, y: capRect.midY - sz.height / 2 + 0.5))
				x += capW
			}
		}
		if !detail.isEmpty {
			if !label.isEmpty || !keys.isEmpty { x += 7 }
			let attr = NSAttributedString(string: detail, attributes: [.font: CursorBadgeView.detailFont, .foregroundColor: CursorBadgeView.ink])
			let sz = attr.size()
			let chipW = max(18.0, ceil(sz.width) + 10.0)
			let chipH: CGFloat = 20.0
			let chipRect = CGRect(x: x, y: pillRect.midY - chipH / 2, width: chipW, height: chipH)
			let chipPath = CGPath(roundedRect: chipRect, cornerWidth: 5, cornerHeight: 5, transform: nil)
			ctx.saveGState()
			ctx.setFillColor(CGColor(srgbRed: 0.090, green: 0.098, blue: 0.133, alpha: 0.11))
			ctx.addPath(chipPath)
			ctx.fillPath()
			ctx.restoreGState()
			attr.draw(at: CGPoint(x: chipRect.midX - sz.width / 2, y: chipRect.midY - sz.height / 2 + 0.5))
		}
	}
}

final class CursorBadge {
	private var window: NSPanel?
	private var view: CursorBadgeView?
	private var timer: Timer?
	private var generation = 0

	func owns(windowNumber: Int) -> Bool {
		return window != nil && window!.windowNumber == windowNumber
	}

	func setSharingType(_ type: NSWindow.SharingType) {
		window?.sharingType = type
	}

	func show(label: String, keys: [String] = [], detail: String? = nil, at point: CGPoint? = nil, lingerMs: Int = 1200) {
		let screens = NSScreen.screens
		guard !screens.isEmpty else { return }
		let p = point ?? CGEvent(source: nil)?.location ?? CGPoint(x: screens[0].frame.midX, y: screens[0].frame.midY)
		let mainH = screens[0].frame.height
		let appPt = NSPoint(x: p.x, y: mainH - p.y)
		let screen = screens.first { $0.frame.contains(appPt) } ?? NSScreen.main ?? screens[0]
		let sf = screen.frame
		let detailStr = detail ?? ""
		let sz = CursorBadgeView.preferredSize(label: label, keys: keys, detail: detailStr)
		let pad = CursorBadgeView.shadowPad
		let pillW = sz.width - pad * 2
		let pillH = sz.height - pad * 2

		// Default: bottom-right of cursor tip; flip cleanly near screen edges so the badge stays visible.
		var flipX = false
		var flipY = false
		var pillX = appPt.x + 14.0
		if pillX + pillW > sf.maxX - 8.0 {
			pillX = appPt.x - 14.0 - pillW
			flipX = true
		}
		var pillY = appPt.y - 18.0 - pillH
		if pillY < sf.minY + 8.0 {
			pillY = appPt.y + 14.0
			flipY = true
		}
		pillX = max(sf.minX + 6.0, min(sf.maxX - pillW - 6.0, pillX))
		pillY = max(sf.minY + 6.0, min(sf.maxY - pillH - 6.0, pillY))

		let frame = NSRect(x: round(pillX - pad), y: round(pillY - pad), width: sz.width, height: sz.height)
		let corner: CursorBadgeView.Corner = flipY ? (flipX ? .bottomRight : .bottomLeft) : (flipX ? .topRight : .topLeft)

		let win: NSPanel
		let v: CursorBadgeView
		if let existing = window, let ev = view {
			win = existing
			v = ev
		} else {
			win = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
			win.isOpaque = false
			win.backgroundColor = .clear
			win.hasShadow = false
			win.hidesOnDeactivate = false
			win.ignoresMouseEvents = true
			win.level = .screenSaver
			win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
			win.sharingType = .readOnly
			win.isReleasedWhenClosed = false
			win.setAccessibilityElement(false)
			v = CursorBadgeView(frame: NSRect(origin: .zero, size: frame.size))
			win.contentView = v
			window = win
			view = v
		}

		let changed = v.label != label || v.keys != keys || v.detail != detailStr || v.sharpCorner != corner || win.frame.size != frame.size
		v.label = label
		v.keys = keys
		v.detail = detailStr
		v.sharpCorner = corner
		win.setFrame(frame, display: changed)
		if changed {
			v.frame = NSRect(origin: .zero, size: frame.size)
			v.needsDisplay = true
			v.displayIfNeeded()
		}
		generation += 1
		win.alphaValue = 1.0
		win.orderFrontRegardless()

		timer?.invalidate()
		let gen = generation
		timer = Timer.scheduledTimer(withTimeInterval: Double(max(200, lingerMs)) / 1000.0, repeats: false) { [weak self] _ in
			guard let self = self, self.generation == gen else { return }
			self.hide(immediate: false)
		}
	}

	func hide(immediate: Bool) {
		timer?.invalidate()
		timer = nil
		guard let win = window else { return }
		generation += 1
		let gen = generation
		if immediate {
			win.alphaValue = 0
			win.orderOut(nil)
			return
		}
		NSAnimationContext.runAnimationGroup({ ctx in
			ctx.duration = 0.28
			win.animator().alphaValue = 0.0
		}, completionHandler: { [weak self] in
			guard let self = self, self.generation == gen else { return }
			win.orderOut(nil)
		})
	}
}

let cursorBadge = CursorBadge()

// ---- the demo window -----------------------------------------------------------------------------

final class Demo: NSObject {
	let window = NSWindow(contentRect: NSRect(x: 240, y: 320, width: 360, height: 190), styleMask: [.titled, .closable], backing: .buffered, defer: false)
	let field = NSTextField(frame: NSRect(x: 20, y: 130, width: 320, height: 24))
	let result = NSTextField(labelWithString: "Nothing yet")
	let loud = NSButton(checkboxWithTitle: "Loud", target: nil, action: nil)

	func open() {
		NSApp.setActivationPolicy(.accessory)
		window.title = demoName
		window.isReleasedWhenClosed = false
		field.placeholderString = "A word"
		let button = NSButton(title: "Shout", target: self, action: #selector(shout(_:)))
		button.frame = NSRect(x: 20, y: 80, width: 100, height: 32)
		loud.frame = NSRect(x: 140, y: 84, width: 120, height: 24)
		result.frame = NSRect(x: 20, y: 30, width: 320, height: 24)
		for view in [field, button, loud, result] as [NSView] { window.contentView?.addSubview(view) }
		let bar = NSMenu()
		let item = NSMenuItem(title: "Demo", action: nil, keyEquivalent: "")
		let menu = NSMenu(title: "Demo")
		let reset = NSMenuItem(title: "Reset", action: #selector(reset(_:)), keyEquivalent: "r")
		reset.target = self
		menu.addItem(reset)
		item.submenu = menu
		bar.addItem(NSMenuItem(title: "Apple", action: nil, keyEquivalent: ""))
		bar.addItem(item)
		NSApp.mainMenu = bar
		window.orderFrontRegardless()
	}

	@objc func shout(_ sender: Any?) {
		result.stringValue = field.stringValue.uppercased() + (loud.state == .on ? "!!!" : "!")
	}

	@objc func reset(_ sender: Any?) {
		field.stringValue = ""
		result.stringValue = "Nothing yet"
	}
}

// ---- commands ------------------------------------------------------------------------------------

func num(_ p: [String: Any], _ key: String) throws -> Double {
	guard let n = p[key] as? NSNumber else { throw Fail(code: "failed", message: "\(key) is missing") }
	return n.doubleValue
}

// A sequence must never bring a window back to the front after a visual check.
func checkWindow(_ p: [String: Any], _ pid: pid_t) throws {
	let w = try element(p)
	var owner: pid_t = 0
	guard AXUIElementGetPid(w, &owner) == .success, owner == pid,
		NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
		let focused = copy(appElement(pid), "AXFocusedWindow"), CFEqual(focused, w) else { throw Fail(code: "moved", message: "") }
}

func handle(_ cmd: String, _ p: [String: Any]) throws -> [String: Any] {
	switch cmd {
	case "status":
		// Asking makes macOS show its own window, which leads the owner to the right switch.
		if (p["ask"] as? String) == "accessibility" { _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) }
		if (p["ask"] as? String) == "screen" { _ = CGRequestScreenCaptureAccess() }
		var caps = ["background_open", "insert", "ax_hit"]
		if #available(macOS 14.0, *) { caps.append("stream") }
		var r: [String: Any] = ["accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(), "pid": Int(getpid()), "capabilities": caps]
		if let h = hostApp { r["host"] = info(h) }
		return r

	case "apps":
		let trusted = AXIsProcessTrusted()
		var list: [[String: Any]] = []
		var apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
		if demo != nil { apps.append(NSRunningApplication.current) }
		for a in apps {
			var d = info(a)
			if trusted || a.processIdentifier == getpid() {
				let el = AXUIElementCreateApplication(a.processIdentifier)
				AXUIElementSetMessagingTimeout(el, 1)
				d["windows"] = windowsOf(el).enumerated().map { describe($0.element, index: $0.offset + 1) }
			}
			list.append(d)
		}
		return ["apps": list, "displays": displays(), "accessibility": trusted]

	case "find":
		guard let query = p["app"] as? String, let a = lookUp(query) else { return ["running": false] }
		var d = info(a)
		d["running"] = true
		return d

	case "open":
		guard let query = p["app"] as? String, !query.isEmpty else { throw Fail(code: "failed", message: "app is missing") }
		if let a = lookUp(query) {
			var d = info(a)
			d["launched"] = false
			return d
		}
		let bg = (p["background"] as? Bool) == true
		let flag = bg ? ["-g"] : []
		var (status, err) = runTool("/usr/bin/open", flag + ["-a", query])
		if status != 0 && query.range(of: "^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$", options: .regularExpression) != nil { (status, err) = runTool("/usr/bin/open", flag + ["-b", query]) }
		if status != 0 { throw Fail(code: "not_found", message: err.trimmingCharacters(in: .whitespacesAndNewlines)) }
		for _ in 0..<150 {
			if let a = lookUp(query), a.isFinishedLaunching {
				var d = info(a)
				d["launched"] = true
				return d
			}
			wait(0.1)
		}
		throw Fail(code: "failed", message: "the app was started but did not appear")

	case "activate":
		let a = try running(p)
		let pid = a.processIdentifier
		if pid == getpid() {
			demo?.window.orderFrontRegardless()
			return ["front": true]
		}
		let wasFront = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
		if a.isHidden { a.unhide() }
		let el = appElement(pid)
		// Bringing an app forward works without the owner's grant; its windows are only reached with it.
		let trusted = AXIsProcessTrusted()
		var target: AXUIElement?
		if trusted {
			let all = windowsOf(el)
			// Windows that were all put away into the Dock: the first one comes back.
			if !all.isEmpty && all.allSatisfy({ (copy($0, "AXMinimized") as? Bool) == true }) { AXUIElementSetAttributeValue(all[0], "AXMinimized" as CFString, kCFBooleanFalse) }
			if p["ref"] != nil {
				let w = try element(p)
				var owner: pid_t = 0
				guard AXUIElementGetPid(w, &owner) == .success, owner == pid else { throw Fail(code: "gone", message: "the window is gone") }
				target = w
				if wasFront && (copy(w, "AXMain") as? Bool) == true { return ["front": true] }
				if (copy(w, "AXMinimized") as? Bool) == true { AXUIElementSetAttributeValue(w, "AXMinimized" as CFString, kCFBooleanFalse) }
				AXUIElementPerformAction(w, "AXRaise" as CFString)
				AXUIElementSetAttributeValue(w, "AXMain" as CFString, kCFBooleanTrue)
			}
		}
		// Reactivating the current app can close a transient menu between moves.
		if !wasFront {
			a.activate(options: NSApplication.ActivationOptions(rawValue: 3))
			if trusted { AXUIElementSetAttributeValue(el, "AXFrontmost" as CFString, kCFBooleanTrue) }
		}
		func inFront() -> Bool {
			guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
			guard let w = target else { return true }
			if let f = copy(el, "AXFocusedWindow"), CFEqual(f, w) { return true }
			return (copy(w, "AXMain") as? Bool) != false
		}
		for _ in 0..<30 {
			if inFront() {
				// An app that has just come forward drops the keys and clicks of its first moment.
				if !wasFront { wait(0.35) }
				return ["front": inFront()]
			}
			wait(0.05)
		}
		return ["front": false]

	case "windows":
		let a = try running(p)
		try needAccess(a.processIdentifier)
		return ["windows": windowList(a.processIdentifier)]

	case "frame":
		let el = try element(p)
		guard let f = frame(el) else { throw Fail(code: "gone", message: "this window does not exist any more") }
		return ["x": Double(f.minX), "y": Double(f.minY), "w": Double(f.width), "h": Double(f.height)]

	case "tree":
		let a = try running(p)
		let pid = a.processIdentifier
		try needAccess(pid)
		let el = appElement(pid)
		// Apps built on a browser (Electron) only describe their windows to somebody who asks for it.
		if pid != getpid() { AXUIElementSetAttributeValue(el, "AXManualAccessibility" as CFString, kCFBooleanTrue) }
		let all = windowsOf(el)
		var r: [String: Any] = ["windows": all.enumerated().map { describe($0.element, index: $0.offset + 1) }]
		var chosen: AXUIElement?
		if let n = p["window"] as? Int {
			guard n >= 1 && n <= all.count else { throw Fail(code: "not_found", message: "there is no window \(n)") }
			chosen = all[n - 1]
		} else if let w = copy(el, "AXFocusedWindow"), CFGetTypeID(w) == AXUIElementGetTypeID() {
			chosen = (w as! AXUIElement)
		} else if let w = copy(el, "AXMainWindow"), CFGetTypeID(w) == AXUIElementGetTypeID() {
			chosen = (w as! AXUIElement)
		} else {
			chosen = all.first
		}
		guard let w = chosen else { return r }
		var walk = Walk(limit: (p["max"] as? Int) ?? 2500)
		let index = (all.firstIndex(where: { CFEqual($0, w) }) ?? 0) + 1
		r["window"] = describe(w, index: index)
		if let root = node(w, depth: 0, walk: &walk) { r["root"] = root }
		r["cut"] = walk.cut
		return r

	case "menu":
		let a = try running(p)
		try needAccess(a.processIdentifier)
		var parent: AXUIElement
		if p["ref"] != nil {
			parent = try element(p)
		} else {
			guard let bar = copy(appElement(a.processIdentifier), "AXMenuBar"), CFGetTypeID(bar) == AXUIElementGetTypeID() else { return ["items": [[String: Any]]()] }
			parent = bar as! AXUIElement
		}
		var kids = (copy(parent, "AXChildren") as? [AXUIElement]) ?? []
		// An entry holds its menu, and the menu holds the entries.
		if kids.count == 1, (copy(kids[0], "AXRole") as? String) == "AXMenu" {
			parent = kids[0]
			kids = (copy(parent, "AXChildren") as? [AXUIElement]) ?? []
		}
		var items: [[String: Any]] = []
		for kid in kids {
			guard let v = many(kid, ["AXTitle", "AXEnabled", "AXMenuItemMarkChar", "AXMenuItemCmdChar", "AXMenuItemCmdModifiers", "AXChildren"]) else { continue }
			guard let title = v[0] as? String, !title.isEmpty else { continue }
			var d: [String: Any] = ["ref": refFor(kid), "title": title]
			if (v[1] as? Bool) == false { d["disabled"] = true }
			if let mark = v[2] as? String, !mark.isEmpty { d["mark"] = mark }
			if let ch = v[3] as? String, !ch.isEmpty {
				let m = (v[4] as? NSNumber)?.intValue ?? 0
				d["shortcut"] = (m & 4 != 0 ? "ctrl+" : "") + (m & 2 != 0 ? "alt+" : "") + (m & 1 != 0 ? "shift+" : "") + (m & 8 == 0 ? "cmd+" : "") + ch.lowercased()
			}
			if let sub = v[5] as? [AXUIElement], !sub.isEmpty { d["submenu"] = true }
			items.append(d)
		}
		return ["items": items]

	case "whose":
		let el = try element(p)
		var pid: pid_t = 0
		try check(AXUIElementGetPid(el, &pid), "finding the control")
		guard let v = many(el, ["AXRole", "AXSubrole", "AXTitle", "AXDescription"]), let role = v[0] as? String else { throw Fail(code: "gone", message: "this control does not exist any more") }
		var d: [String: Any] = ["pid": Int(pid), "role": role]
		if let s = v[1] as? String, !s.isEmpty { d["subrole"] = s }
		if let s = (v[2] as? String) ?? (v[3] as? String), !s.isEmpty { d["title"] = s }
		return d

	case "press":
		let el = try element(p)
		let fd = frameDict(el)
		let has = actions(el)
		for name in PRESS where has.contains(name) {
			let e = AXUIElementPerformAction(el, name as CFString)
			// A press that opens a dialog is often not answered until the dialog is closed.
			if e == .cannotComplete {
				var r: [String: Any] = ["done": true, "unsure": true]
				if let fd = fd { r["frame"] = fd }
				return r
			}
			try check(e, "pressing")
			var r: [String: Any] = ["done": true]
			if let fd = fd { r["frame"] = fd }
			return r
		}
		if settable(el, "AXSelected") {
			try check(AXUIElementSetAttributeValue(el, "AXSelected" as CFString, kCFBooleanTrue), "selecting")
			var r: [String: Any] = ["done": true, "selected": true]
			if let fd = fd { r["frame"] = fd }
			return r
		}
		// Nothing to press by name: the caller clicks in its middle instead.
		guard let f = frame(el), f.width > 0, f.height > 0 else { throw Fail(code: "failed", message: "this control cannot be pressed") }
		return ["done": false, "x": Double(f.midX), "y": Double(f.midY)]

	case "set":
		let el = try element(p)
		let fd = frameDict(el)
		guard let text = p["text"] as? String else { throw Fail(code: "failed", message: "text is missing") }
		AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
		if settable(el, "AXValue") {
			// A slider takes a number, everything else text.
			let value: AnyObject = (copy(el, "AXValue") is NSNumber && Double(text) != nil) ? NSNumber(value: Double(text)!) : text as NSString
			if AXUIElementSetAttributeValue(el, "AXValue" as CFString, value) == .success {
				var r: [String: Any] = ["done": true]
				if let fd = fd { r["frame"] = fd }
				return r
			}
		}
		// Rich text editors (e.g. Notes AXTextArea) often reject AXValue writes but accept AXSelectedText.
		if settable(el, "AXSelectedText") {
			if settable(el, "AXSelectedTextRange") {
				let len = (copy(el, "AXNumberOfCharacters") as? NSNumber)?.intValue ?? ((copy(el, "AXValue") as? String)?.utf16.count ?? 0)
				var range = CFRange(location: 0, length: max(0, len))
				if let axRange = AXValueCreate(.cfRange, &range) {
					AXUIElementSetAttributeValue(el, "AXSelectedTextRange" as CFString, axRange)
				}
			}
			if AXUIElementSetAttributeValue(el, "AXSelectedText" as CFString, text as NSString) == .success {
				var r: [String: Any] = ["done": true]
				if let fd = fd { r["frame"] = fd }
				return r
			}
		}
		guard let f = frame(el), f.width > 0, f.height > 0 else { throw Fail(code: "failed", message: "this control takes no text") }
		return ["done": false, "x": Double(f.midX), "y": Double(f.midY)]

	case "insert":
		let a = try running(p)
		let pid = a.processIdentifier
		try needAccess(pid)
		guard let text = p["text"] as? String else { throw Fail(code: "failed", message: "text is missing") }
		let target: AXUIElement?
		if p["ref"] != nil {
			let el = try element(p)
			var owner: pid_t = 0
			guard AXUIElementGetPid(el, &owner) == .success, owner == pid else { throw Fail(code: "gone", message: "this control does not exist any more") }
			target = settable(el, "AXSelectedText") ? el : nil
		} else {
			target = findFocusedEditable(pid)
		}
		guard let el = target else { return ["done": false] }
		if AXUIElementSetAttributeValue(el, "AXSelectedText" as CFString, text as NSString) != .success {
			return ["done": false]
		}
		var r: [String: Any] = ["done": true]
		if let fd = frameDict(el) { r["frame"] = fd }
		if let v = many(el, ["AXRole", "AXSubrole", "AXTitle", "AXDescription"]), let role = v[0] as? String {
			r["role"] = role
			if let s = v[1] as? String, !s.isEmpty { r["subrole"] = s }
			if let s = (v[2] as? String) ?? (v[3] as? String), !s.isEmpty { r["title"] = s }
		}
		return r

	case "ax_hit":
		let a = try running(p)
		let pid = a.processIdentifier
		try needAccess(pid)
		let w = try element(p)
		var owner: pid_t = 0
		guard AXUIElementGetPid(w, &owner) == .success, owner == pid else { throw Fail(code: "gone", message: "the window is gone") }
		let x = try num(p, "x")
		let y = try num(p, "y")
		guard let hit = axHitInWindow(w, at: CGPoint(x: x, y: y)) else { return ["done": false] }
		var r: [String: Any] = [
			"done": true,
			"role": hit.role,
			"frame": ["x": Double(hit.frame.minX), "y": Double(hit.frame.minY), "w": Double(hit.frame.width), "h": Double(hit.frame.height)],
		]
		if let s = hit.subrole { r["subrole"] = s }
		if let s = hit.title { r["title"] = s }
		if EDITABLE.contains(hit.role) {
			AXUIElementSetAttributeValue(hit.el, "AXFocused" as CFString, kCFBooleanTrue)
			r["kind"] = "focus"
			return r
		}
		let has = actions(hit.el)
		for name in PRESS where has.contains(name) {
			let e = AXUIElementPerformAction(hit.el, name as CFString)
			if e == .cannotComplete {
				r["unsure"] = true
				r["kind"] = "press"
				return r
			}
			try check(e, "pressing")
			r["kind"] = "press"
			return r
		}
		if settable(hit.el, "AXSelected") {
			try check(AXUIElementSetAttributeValue(hit.el, "AXSelected" as CFString, kCFBooleanTrue), "selecting")
			r["selected"] = true
			r["kind"] = "select"
			return r
		}
		return ["done": false]

	case "at":
		try needInput()
		let x = try num(p, "x")
		let y = try num(p, "y")
		var r: [String: Any] = [:]
		var hit: AXUIElement?
		if AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(x), Float(y), &hit) == .success, let el = hit {
			var pid: pid_t = 0
			if AXUIElementGetPid(el, &pid) == .success {
				r["pid"] = Int(pid)
				if let a = NSRunningApplication(processIdentifier: pid) {
					r["name"] = nameOf(a)
					if let b = a.bundleIdentifier { r["bundle"] = b }
				}
			}
			if let v = many(el, ["AXRole", "AXSubrole", "AXTitle", "AXDescription"]), let role = v[0] as? String {
				r["role"] = role
				if let s = v[1] as? String, !s.isEmpty { r["subrole"] = s }
				if let s = (v[2] as? String) ?? (v[3] as? String), !s.isEmpty { r["title"] = s }
			}
		}
		if let owner = windowOwner(at: CGPoint(x: x, y: y)) {
			r["wpid"] = Int(owner)
			if let a = NSRunningApplication(processIdentifier: owner) {
				r["wname"] = nameOf(a)
				if let b = a.bundleIdentifier { r["wbundle"] = b }
			}
		}
		return r

	case "input", "validate":
		guard let events = p["events"] as? [[String: Any]] else { throw Fail(code: "failed", message: "events are missing") }
		let input = try Playback(running(p).processIdentifier, keyboard: events.contains { $0["key"] != nil || $0["text"] != nil })
		try input.validate(events)
		if cmd == "validate" { return [:] }
		if p["ref"] != nil { try checkWindow(p, input.pid) }
		var frames: [[String: Any]] = []
		try input.play(events) {
			try checkWindow(p, input.pid)
			frames.append(try handle("shot", p))
			try checkWindow(p, input.pid)
		}
		return ["frames": frames]

	case "type":
		guard let text = p["text"] as? String else { throw Fail(code: "failed", message: "text is missing") }
		try Playback(running(p).processIdentifier, keyboard: true).typeText(text, delayMs: p["delayMs"] as? Int ?? 0)
		return [:]

	case "shot":
		if !CGPreflightScreenCaptureAccess() { throw Fail(code: "screen", message: "") }
		guard let dir = p["dir"] as? String else { throw Fail(code: "failed", message: "dir is missing") }
		let name = "shot-\(getpid())-\(Int(Date().timeIntervalSince1970 * 1000))"
		let raw = URL(fileURLWithPath: dir).appendingPathComponent(name + ".png")
		let small = URL(fileURLWithPath: dir).appendingPathComponent(name + (p["crop"] == nil ? ".jpg" : "-crop.png"))
		defer { try? FileManager.default.removeItem(at: raw) }
		let base = ["-x", "-t", "png"]
		var args = base
		var area: CGRect
		var r: [String: Any] = [:]
		var whole: CGRect?
		var wholeId: Int?
		var targetPid: pid_t?
		var keep: [CGRect] = []
		var front = true
		let region = { (a: CGRect) -> [String] in ["-R", "\(Int(a.minX)),\(Int(a.minY)),\(Int(a.width)),\(Int(a.height))"] }
		if p["ref"] != nil {
			let w = try element(p)
			guard let f = frame(w), f.width > 1, f.height > 1 else { throw Fail(code: "gone", message: "this window does not exist any more") }
			if (copy(w, "AXMinimized") as? Bool) == true { throw Fail(code: "minimized", message: "") }
			var pid: pid_t = 0
			guard AXUIElementGetPid(w, &pid) == .success, Int(pid) == p["pid"] as? Int else { throw Fail(code: "gone", message: "the window is gone") }
			targetPid = pid
			area = f
			r["wx"] = Double(f.minX)
			r["wy"] = Double(f.minY)
			let own = windowsOf(appElement(pid)).compactMap { frame($0) }
			// A part of the screen shows the app only while the app is in front: pine brings it there and asks again.
			let behind = Fail(code: "behind", message: "this window is behind another app")
			front = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
			if let wide = withAttached(pid: pid, window: f, own: own) {
				if !front { throw behind }
				// A menu or a sheet is open over the window. A picture of the window alone would leave it
				// out, or hold it at a place nobody can work out: so the picture is of that part of the screen.
				area = onScreens(wide.area)
				if !area.isNull { keep = wide.parts.map { CGRect(x: ($0.minX - area.minX) / area.width, y: ($0.minY - area.minY) / area.height, width: $0.width / area.width, height: $0.height / area.height) } }
				r["more"] = true
			} else if let id = windowNumber(pid: pid, at: f) {
				// The window itself, also where another one covers it.
				args += ["-o", "-l", String(id)]
				whole = f
				wholeId = id
			} else {
				if !front { throw behind }
				area = onScreens(f)
			}
			if area.isNull { throw Fail(code: "failed", message: "this window is not on a screen") }
			if whole == nil { args += region(area) }
		} else {
			let all = displays()
			let n = (p["display"] as? Int) ?? 1
			guard n >= 1 && n <= all.count else { throw Fail(code: "not_found", message: "there is no screen \(n); there \(all.count == 1 ? "is 1 screen" : "are \(all.count) screens")") }
			let d = all[n - 1]
			area = CGRect(x: d["x"] as! Int, y: d["y"] as! Int, width: d["w"] as! Int, height: d["h"] as! Int)
			args += region(area)
			r["display"] = n
			r["displays"] = all.count
		}
		var captured: CGImage?
		if #available(macOS 14.0, *) {
			var got = captureScreenCaptureKit(windowId: wholeId, expectedWindow: whole, area: area, targetPid: targetPid)
			if got.wrongWindowSize, let f = whole {
				if !front { throw Fail(code: "behind", message: "this window is behind another app") }
				area = onScreens(f)
				if area.isNull { throw Fail(code: "failed", message: "this window is not on a screen") }
				got = captureScreenCaptureKit(windowId: nil, expectedWindow: nil, area: area, targetPid: targetPid)
			}
			captured = got.image
		}
		if captured == nil {
			// Legacy fallback (macOS < 14 or multi-display spanning region): briefly mask helper overlays during screencapture.
			screenGlow.setSharingType(.none)
			cursorBadge.setSharingType(.none)
			defer {
				screenGlow.setSharingType(.readOnly)
				cursorBadge.setSharingType(.readOnly)
			}
			var (status, err) = runTool("/usr/sbin/screencapture", args + [raw.path])
			if status == 0, let f = whole, let (W, H) = pixels(raw) {
				// A picture of a window is the window, at one, two or three pixels to the point. One that
				// is not holds something else as well, and positions in it would be guesses.
				let k = (W / f.width).rounded()
				if k < 1 || abs(W - f.width * k) > 2 * k || abs(H - f.height * k) > 2 * k {
					if !front { throw Fail(code: "behind", message: "this window is behind another app") }
					area = onScreens(f)
					if area.isNull { throw Fail(code: "failed", message: "this window is not on a screen") }
					try? FileManager.default.removeItem(at: raw)
					(status, err) = runTool("/usr/sbin/screencapture", base + region(area) + [raw.path])
				}
			}
			guard status == 0, FileManager.default.fileExists(atPath: raw.path) else { throw Fail(code: "failed", message: "the picture could not be taken\(err.isEmpty ? "" : ": " + err.trimmingCharacters(in: .whitespacesAndNewlines))") }
		}
		let sample = p["sample"] as? Bool == true
		if sample { try checkWindow(p, running(p).processIdentifier) }
		let edge = (p["edge"] as? NSNumber)?.doubleValue ?? 1280
		let maxArea = (p["area"] as? NSNumber)?.doubleValue ?? 1_150_000
		let crop = p["crop"] as? [String: Any]
		let (w, h, cropped) = try captured != nil
			? shrinkImage(captured!, to: small, edge: edge, area: maxArea, keep: keep, crop: crop, sample: sample)
			: shrink(raw, to: small, edge: edge, area: maxArea, keep: keep, crop: crop, sample: sample)
		if let region = cropped { r["crop"] = region }
		if let cursor = CGEvent(source: nil)?.location { r["cursorX"] = cursor.x; r["cursorY"] = cursor.y }
		r["file"] = small.path
		r["width"] = w
		r["height"] = h
		r["x"] = Double(area.minX)
		r["y"] = Double(area.minY)
		r["w"] = Double(area.width)
		r["h"] = Double(area.height)
		return r

	case "stream_start":
		let a = try running(p)
		let pid = a.processIdentifier
		try needAccess(pid)
		guard let file = p["file"] as? String, !file.isEmpty else { throw Fail(code: "failed", message: "file is missing") }
		if #available(macOS 14.0, *) {
			guard CGPreflightScreenCaptureAccess() else { return ["streaming": false] }
			let el = appElement(pid)
			var target: AXUIElement?
			if p["ref"] != nil, let w = try? element(p) {
				var owner: pid_t = 0
				if AXUIElementGetPid(w, &owner) == .success, owner == pid { target = w }
			}
			if target == nil {
				let all = windowsOf(el)
				target = all.first(where: { (copy($0, "AXMain") as? Bool) == true && (copy($0, "AXMinimized") as? Bool) != true })
					?? all.first(where: { (copy($0, "AXMinimized") as? Bool) != true })
			}
			let f = target.flatMap { frame($0) }
			let wid = (f != nil && f!.width > 1 && f!.height > 1 ? windowNumber(pid: pid, at: f!) : nil) ?? 0
			let edge = (p["edge"] as? NSNumber)?.doubleValue ?? 960
			let fps = (p["fps"] as? NSNumber)?.intValue ?? 4
			let res = getLiveStream().start(windowId: wid, pid: pid, expected: f, file: file, edge: edge, fps: fps)
			guard res.ok else { return ["streaming": false] }
			var out: [String: Any] = [
				"streaming": true,
				"windowId": res.wid,
				"width": res.w,
				"height": res.h,
			]
			if let w = target {
				out["ref"] = refFor(w)
				out["title"] = (copy(w, "AXTitle") as? String) ?? ""
			}
			if let f = f, f.width > 1, f.height > 1 {
				out["wx"] = Double(f.minX)
				out["wy"] = Double(f.minY)
				out["ww"] = Double(f.width)
				out["wh"] = Double(f.height)
			}
			return out
		}
		return ["streaming": false]

	case "stream_stop":
		if #available(macOS 14.0, *) {
			(liveStreamBox as? LiveWindowStream)?.stop()
		}
		return ["stopped": true]

	case "glow":
		let pid = (p["pid"] as? Int).map { pid_t($0) }
		let x = (p["x"] as? NSNumber)?.doubleValue
		let y = (p["y"] as? NSNumber)?.doubleValue
		let ms = (p["ms"] as? Int) ?? 5500
		let text = p["text"] as? String
		let noticeMs = (p["noticeMs"] as? Int) ?? 2800
		screenGlow.show(pid: pid, x: x, y: y, ms: ms, text: text, noticeMs: noticeMs)
		return [:]

	case "dodge":
		if let pts = p["points"] as? [[String: Any]],
		   let data = try? JSONSerialization.data(withJSONObject: pts),
		   let json = String(data: data, encoding: .utf8) {
			DistributedNotificationCenter.default().postNotificationName(
				NSNotification.Name("com.pmndre.pine.computer.dodge"),
				object: nil,
				userInfo: ["points": json],
				deliverImmediately: true
			)
		}
		return [:]

	default:
		throw Fail(code: "failed", message: "unknown command \(cmd)")
	}
}

// ---- main ----------------------------------------------------------------------------------------

let app = NSApplication.shared
// No icon in the Dock, and never the active app.
app.setActivationPolicy(.prohibited)
if CommandLine.arguments.contains("--demo") {
	demo = Demo()
	demo!.open()
}

disconnected.enter()
Thread.detachNewThread {
	while let line = readLine(strippingNewline: true) {
		guard let data = line.data(using: .utf8), let msg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let cmd = msg["cmd"] as? String else { continue }
		let id = msg["id"] ?? NSNull()
		// One at a time, on the main thread: AppKit and the accessibility API both want it.
		DispatchQueue.main.async {
			do {
				var r = try handle(cmd, msg)
				r["id"] = id
				r["ok"] = true
				send(r)
			} catch let f as Fail {
				send(["id": id, "ok": false, "code": f.code, "error": f.message])
			} catch {
				send(["id": id, "ok": false, "code": "failed", "error": error.localizedDescription])
			}
		}
	}
	// Signal running input now. Let its defer release everything before leaving the main queue.
	disconnected.leave()
	DispatchQueue.main.async { exit(0) }
}
app.run()
