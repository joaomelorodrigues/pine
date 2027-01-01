// macOS native helper for Pine's bundled "simulator" MCP server (mcp/simulator.ts).
// Built lazily on first use with `swiftc` (or loaded from prebuilt/ in packed macOS apps).
//
// Uses Apple's CoreSimulator + SimulatorKit frameworks dynamically (via dlopen/dlsym) so it
// works across Xcode 26 (Developer/Library/PrivateFrameworks) and Xcode 27+ (SharedFrameworks)
// without hardcoded install paths:
//   - Direct live IOSurface framebuffer capture (~10 ms/frame, pure CoreGraphics/ImageIO, zero Metal)
//     with automatic fallback to `xcrun simctl io screenshot` when a surface isn't ready yet.
//   - Direct IndigoHID touch, live drag/pan (`pointer` down/move/up), swipe, keyboard, and hardware
//     button injection without hijacking the host cursor or needing permissions.
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import IOSurface
import ObjectiveC
import UniformTypeIdentifiers

// ---- JSON line I/O ------------------------------------------------------------------------------

func send(_ obj: [String: Any]) {
	if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
		let line = String(data: data, encoding: .utf8)
	{
		FileHandle.standardOutput.write(Data((line + "\n").utf8))
	}
}

func fail(_ id: Int?, _ msg: String) {
	var out: [String: Any] = ["ok": false, "error": msg]
	if let id { out["id"] = id }
	send(out)
}

func ok(_ id: Int?, _ extra: [String: Any] = [:]) {
	var out = extra
	out["ok"] = true
	if let id { out["id"] = id }
	send(out)
}

// ---- Dynamic CoreSimulator & SimulatorKit bridge ------------------------------------------------

typealias FnButton = @convention(c) (UInt32, UInt32, UInt32) -> UnsafeMutableRawPointer?
typealias FnKeyArbitrary = @convention(c) (UInt32, UInt32) -> UnsafeMutableRawPointer?
typealias FnMouseEvent = @convention(c) (
	UnsafePointer<CGPoint>,
	UnsafePointer<CGPoint>?,
	UInt32,
	UInt64,
	UInt64,
	CGSize
) -> UnsafeMutableRawPointer?

// Selector helpers for private Objective-C methods without header imports.
typealias IMPSharedContext = @convention(c) (AnyObject, Selector, NSString, AutoreleasingUnsafeMutablePointer<NSError?>?) -> AnyObject?
typealias IMPDefaultDeviceSet = @convention(c) (AnyObject, Selector, AutoreleasingUnsafeMutablePointer<NSError?>?) -> AnyObject?
typealias IMPDevicesByUDID = @convention(c) (AnyObject, Selector) -> NSDictionary?
typealias IMPObj = @convention(c) (AnyObject, Selector) -> AnyObject?
typealias IMPAlloc = @convention(c) (AnyObject, Selector) -> AnyObject?
typealias IMPInitHID = @convention(c) (AnyObject, Selector, AnyObject, AutoreleasingUnsafeMutablePointer<NSError?>?) -> AnyObject?
typealias IMPSendHID = @convention(c) (AnyObject, Selector, UnsafeMutableRawPointer, Bool, DispatchQueue?, (@convention(block) (NSError?) -> Void)?) -> Void
typealias IMPSize = @convention(c) (AnyObject, Selector) -> CGSize
typealias IMPFloat = @convention(c) (AnyObject, Selector) -> Float

final class SimBridge {
	let devDir: String
	private var coreSimHandle: UnsafeMutableRawPointer?
	private var simKitHandle: UnsafeMutableRawPointer?
	private var fnButton: FnButton?
	private var fnKey: FnKeyArbitrary?
	private var fnMouse: FnMouseEvent?
	private var hidClients: [String: AnyObject] = [:]
	private var displayDescriptors: [String: AnyObject] = [:]
	private var chromeCache: [String: [String: Any]] = [:]
	private let sendQueue = DispatchQueue(label: "pine.sim.hid")
	private let rgbSpace = CGColorSpaceCreateDeviceRGB()
	var hidReady = false
	var hidError: String?

	init() {
		self.devDir = SimBridge.resolveDeveloperDir()
		self.loadFrameworks()
	}

	private static func resolveDeveloperDir() -> String {
		if let env = ProcessInfo.processInfo.environment["DEVELOPER_DIR"], !env.isEmpty,
			FileManager.default.fileExists(atPath: env)
		{
			return env
		}
		let proc = Process()
		proc.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
		proc.arguments = ["-p"]
		let pipe = Pipe()
		proc.standardOutput = pipe
		proc.standardError = FileHandle.nullDevice
		if (try? proc.run()) != nil {
			proc.waitUntilExit()
			let data = pipe.fileHandleForReading.readDataToEndOfFile()
			if let path = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
				!path.isEmpty, FileManager.default.fileExists(atPath: path)
			{
				return path
			}
		}
		return "/Applications/Xcode.app/Contents/Developer"
	}

	private func loadFrameworks() {
		let xcodeContents = URL(fileURLWithPath: devDir).deletingLastPathComponent().path
		let corePaths = [
			"/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
			"\(devDir)/Library/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
		]
		for p in corePaths where FileManager.default.fileExists(atPath: p) {
			if let h = dlopen(p, RTLD_NOW | RTLD_GLOBAL) {
				coreSimHandle = h
				break
			}
		}
		let kitPaths = [
			"\(xcodeContents)/SharedFrameworks/SimulatorKit.framework/SimulatorKit",
			"\(devDir)/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit",
		]
		for p in kitPaths where FileManager.default.fileExists(atPath: p) {
			if let h = dlopen(p, RTLD_NOW | RTLD_GLOBAL) {
				simKitHandle = h
				break
			}
		}
		guard coreSimHandle != nil else {
			hidError = "CoreSimulator.framework not found (install Xcode and iOS Simulator runtime)."
			return
		}
		guard let kit = simKitHandle else {
			hidError = "SimulatorKit.framework not found under \(xcodeContents)."
			return
		}
		if let sym = dlsym(kit, "IndigoHIDMessageForButton") {
			fnButton = unsafeBitCast(sym, to: FnButton.self)
		}
		if let sym = dlsym(kit, "IndigoHIDMessageForKeyboardArbitrary") {
			fnKey = unsafeBitCast(sym, to: FnKeyArbitrary.self)
		}
		if let sym = dlsym(kit, "IndigoHIDMessageForMouseNSEvent") {
			fnMouse = unsafeBitCast(sym, to: FnMouseEvent.self)
		}
		hidReady = fnButton != nil && fnKey != nil && fnMouse != nil
		if !hidReady {
			hidError = "SimulatorKit IndigoHID symbols unavailable in this Xcode version."
		}
	}

	private func findSimDevice(udid: String) throws -> AnyObject {
		guard let ctxCls: AnyClass = NSClassFromString("SimServiceContext") else {
			throw NSError(domain: "PineSim", code: 1, userInfo: [NSLocalizedDescriptionKey: "SimServiceContext unavailable"])
		}
		let sharedSel = NSSelectorFromString("sharedServiceContextForDeveloperDir:error:")
		guard let meta = object_getClass(ctxCls), let m = class_getInstanceMethod(meta, sharedSel) else {
			throw NSError(domain: "PineSim", code: 2, userInfo: [NSLocalizedDescriptionKey: "sharedServiceContextForDeveloperDir:error: missing"])
		}
		let fn = unsafeBitCast(method_getImplementation(m), to: IMPSharedContext.self)
		var err: NSError?
		guard let ctx = fn(ctxCls, sharedSel, devDir as NSString, &err) else {
			throw err ?? NSError(domain: "PineSim", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to open SimServiceContext"])
		}

		let setSel = NSSelectorFromString("defaultDeviceSetWithError:")
		guard let mSet = class_getInstanceMethod(object_getClass(ctx), setSel) else {
			throw NSError(domain: "PineSim", code: 4, userInfo: [NSLocalizedDescriptionKey: "defaultDeviceSetWithError: missing"])
		}
		let fnSet = unsafeBitCast(method_getImplementation(mSet), to: IMPDefaultDeviceSet.self)
		err = nil
		guard let devSet = fnSet(ctx, setSel, &err) else {
			throw err ?? NSError(domain: "PineSim", code: 5, userInfo: [NSLocalizedDescriptionKey: "Failed to load SimDeviceSet"])
		}

		let mapSel = NSSelectorFromString("devicesByUDID")
		guard let mMap = class_getInstanceMethod(object_getClass(devSet), mapSel) else {
			throw NSError(domain: "PineSim", code: 6, userInfo: [NSLocalizedDescriptionKey: "devicesByUDID missing"])
		}
		let fnMap = unsafeBitCast(method_getImplementation(mMap), to: IMPDevicesByUDID.self)
		guard let dict = fnMap(devSet, mapSel), let uuid = NSUUID(uuidString: udid), let device = dict[uuid] as AnyObject? else {
			throw NSError(domain: "PineSim", code: 7, userInfo: [NSLocalizedDescriptionKey: "Simulator \(udid) not found"])
		}
		return device
	}

	private func hidClient(udid: String) throws -> AnyObject {
		if let existing = hidClients[udid] { return existing }
		let device = try findSimDevice(udid: udid)
		let clientCls: AnyClass? = NSClassFromString("_TtC12SimulatorKit24SimDeviceLegacyHIDClient")
			?? NSClassFromString("SimDeviceLegacyHIDClient")
		guard let cls = clientCls else {
			throw NSError(domain: "PineSim", code: 8, userInfo: [NSLocalizedDescriptionKey: "SimDeviceLegacyHIDClient class unavailable"])
		}
		let allocSel = NSSelectorFromString("alloc")
		guard let meta = object_getClass(cls), let mAlloc = class_getInstanceMethod(meta, allocSel) else {
			throw NSError(domain: "PineSim", code: 8, userInfo: [NSLocalizedDescriptionKey: "alloc selector missing"])
		}
		let fnAlloc = unsafeBitCast(method_getImplementation(mAlloc), to: IMPAlloc.self)
		guard let allocObj = fnAlloc(cls, allocSel) else {
			throw NSError(domain: "PineSim", code: 8, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate SimDeviceLegacyHIDClient"])
		}
		let initSel = NSSelectorFromString("initWithDevice:error:")
		guard let mInit = class_getInstanceMethod(cls, initSel) else {
			throw NSError(domain: "PineSim", code: 9, userInfo: [NSLocalizedDescriptionKey: "initWithDevice:error: missing"])
		}
		let fnInit = unsafeBitCast(method_getImplementation(mInit), to: IMPInitHID.self)
		var err: NSError?
		guard let client = fnInit(allocObj, initSel, device, &err) else {
			throw err ?? NSError(domain: "PineSim", code: 10, userInfo: [NSLocalizedDescriptionKey: "Could not attach HID client to \(udid) (is it booted?)"])
		}
		hidClients[udid] = client
		return client
	}

	private func sendHID(udid: String, msg: UnsafeMutableRawPointer) throws {
		let client = try hidClient(udid: udid)
		let sel = NSSelectorFromString("sendWithMessage:freeWhenDone:completionQueue:completion:")
		guard let m = class_getInstanceMethod(object_getClass(client), sel) else {
			free(msg)
			throw NSError(domain: "PineSim", code: 11, userInfo: [NSLocalizedDescriptionKey: "sendWithMessage selector missing"])
		}
		let fn = unsafeBitCast(method_getImplementation(m), to: IMPSendHID.self)
		let sema = DispatchSemaphore(value: 0)
		var sendErr: NSError?
		fn(client, sel, msg, true, sendQueue) { err in
			sendErr = err
			sema.signal()
		}
		let res = sema.wait(timeout: .now() + .seconds(5))
		if res == .timedOut {
			hidClients.removeValue(forKey: udid)
			throw NSError(domain: "PineSim", code: 12, userInfo: [NSLocalizedDescriptionKey: "HID send timed out"])
		}
		if let sendErr {
			hidClients.removeValue(forKey: udid)
			throw sendErr
		}
	}

	// ---- Direct IOSurface Framebuffer lookup (~10 ms/frame, pure CoreGraphics) -------------------

	private func framebufferSurface(udid: String) -> IOSurfaceRef? {
		let fbSel = NSSelectorFromString("framebufferSurface")
		if let cached = displayDescriptors[udid],
			let raw = cached.perform(fbSel)?.takeUnretainedValue()
		{
			let surf = unsafeBitCast(raw, to: IOSurfaceRef.self)
			if IOSurfaceGetWidth(surf) > 0 && IOSurfaceGetHeight(surf) > 0 { return surf }
			displayDescriptors.removeValue(forKey: udid)
		}
		guard let device = try? findSimDevice(udid: udid) else { return nil }
		let ioSel = NSSelectorFromString("io")
		guard let mIO = class_getInstanceMethod(object_getClass(device), ioSel),
			let io = unsafeBitCast(method_getImplementation(mIO), to: IMPObj.self)(device, ioSel)
		else { return nil }
		let portsSel = NSSelectorFromString("ioPorts")
		guard let mPorts = class_getInstanceMethod(object_getClass(io), portsSel),
			let ports = unsafeBitCast(method_getImplementation(mPorts), to: IMPObj.self)(io, portsSel) as? [AnyObject]
		else { return nil }

		let descSel = NSSelectorFromString("descriptor")
		for p in ports {
			guard p.responds(to: descSel),
				let desc = p.perform(descSel)?.takeUnretainedValue(),
				desc.responds(to: fbSel),
				let raw = desc.perform(fbSel)?.takeUnretainedValue()
			else { continue }
			let surf = unsafeBitCast(raw, to: IOSurfaceRef.self)
			if IOSurfaceGetWidth(surf) > 0 && IOSurfaceGetHeight(surf) > 0 {
				displayDescriptors[udid] = desc
				return surf
			}
		}
		return nil
	}

	private func captureIOSurface(udid: String, maxEdge: Int, quality: Double) -> [String: Any]? {
		guard let surf = framebufferSurface(udid: udid) else { return nil }
		let w = IOSurfaceGetWidth(surf)
		let h = IOSurfaceGetHeight(surf)
		let bpr = IOSurfaceGetBytesPerRow(surf)
		guard w > 0, h > 0, bpr > 0 else { return nil }

		IOSurfaceLock(surf, .readOnly, nil)
		let base = IOSurfaceGetBaseAddress(surf)
		let srcInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
		let srcImg: CGImage?
		if let cgCtx = CGContext(data: base, width: w, height: h, bitsPerComponent: 8, bytesPerRow: bpr, space: rgbSpace, bitmapInfo: srcInfo.rawValue) {
			srcImg = cgCtx.makeImage()
		} else {
			srcImg = nil
		}
		IOSurfaceUnlock(surf, .readOnly, nil)
		guard let img = srcImg else { return nil }

		let targetMax = max(240, min(maxEdge, 2400))
		let scale = min(1.0, Double(targetMax) / Double(max(w, h)))
		let tw = max(1, Int((Double(w) * scale).rounded()))
		let th = max(1, Int((Double(h) * scale).rounded()))

		let outImg: CGImage
		if tw == w && th == h {
			outImg = img
		} else {
			let dstInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
			guard let outCtx = CGContext(data: nil, width: tw, height: th, bitsPerComponent: 8, bytesPerRow: 0, space: rgbSpace, bitmapInfo: dstInfo.rawValue) else {
				return nil
			}
			outCtx.interpolationQuality = .medium
			outCtx.draw(img, in: CGRect(x: 0, y: 0, width: tw, height: th))
			guard let scaled = outCtx.makeImage() else { return nil }
			outImg = scaled
		}

		let mutable = NSMutableData()
		guard let dest = CGImageDestinationCreateWithData(mutable, UTType.jpeg.identifier as CFString, 1, nil) else {
			return nil
		}
		let encOpts: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.3), 0.95)]
		CGImageDestinationAddImage(dest, outImg, encOpts as CFDictionary)
		guard CGImageDestinationFinalize(dest) else { return nil }
		return [
			"width": outImg.width,
			"height": outImg.height,
			"mime": "image/jpeg",
			"base64": (mutable as Data).base64EncodedString(),
		]
	}

	// ---- Touch / Pointer / Drag / Button / Keyboard Actions --------------------------------------

	// SimulatorKit `IndigoHIDMessageForMouseNSEvent`:
	//   - target = 0x32 (50): primary integrated iOS/iPadOS touch digitizer.
	//   - edge = 5 (> 4, IndigoHIDEdge.none): sets base touch flag 0x40000 for normal on-screen
	//     taps & drags (0 clears 0x40000 so touches are dropped; 1..4 are top/bottom/left/right edge).
	private func edgeFor(_ x: Double, _ y: Double, _ explicitEdge: UInt64?) -> UInt64 {
		if let e = explicitEdge, e >= 1 && e <= 5 { return e }
		return 5
	}

	func pointer(udid: String, phase: String, x: Double, y: Double, edge: UInt64? = nil) throws {
		guard let fnMouse else { throw NSError(domain: "PineSim", code: 20, userInfo: [NSLocalizedDescriptionKey: hidError ?? "IndigoHID touch unavailable"]) }
		var pt = CGPoint(x: min(max(x, 0), 1), y: min(max(y, 0), 1))
		let screen = CGSize(width: 1.0, height: 1.0)
		let target: UInt32 = 0x32
		let hidEdge = edgeFor(pt.x, pt.y, edge)
		// NSEvent.EventType: leftMouseDown = 1, leftMouseUp = 2, leftMouseDragged = 6
		let eventType: UInt64
		switch phase {
		case "down": eventType = 1
		case "move": eventType = 6
		case "up": eventType = 2
		default:
			throw NSError(domain: "PineSim", code: 23, userInfo: [NSLocalizedDescriptionKey: "Invalid pointer phase: \(phase)"])
		}
		// IndigoHIDMessageForMouseNSEvent intentionally returns nil if two drag moves arrive <16 ms apart.
		guard let msg = fnMouse(&pt, nil, target, eventType, hidEdge, screen) else {
			if phase == "move" { return }
			throw NSError(domain: "PineSim", code: 21, userInfo: [NSLocalizedDescriptionKey: "Failed to build touch \(phase) message"])
		}
		try sendHID(udid: udid, msg: msg)
	}

	func tap(udid: String, x: Double, y: Double, durationMs: Int) throws {
		try pointer(udid: udid, phase: "down", x: x, y: y)
		usleep(UInt32(max(25, min(durationMs, 10_000))) * 1000)
		try pointer(udid: udid, phase: "up", x: x, y: y)
	}

	func swipe(udid: String, x1: Double, y1: Double, x2: Double, y2: Double, durationMs: Int) throws {
		let clampedMs = max(60, min(durationMs, 5000))
		let steps = max(3, min(60, clampedMs / 20))
		let stepUs = UInt32((clampedMs * 1000) / steps)

		try pointer(udid: udid, phase: "down", x: x1, y: y1)
		for i in 1...steps {
			usleep(max(18_000, stepUs))
			let t = Double(i) / Double(steps)
			try pointer(udid: udid, phase: "move", x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t)
		}
		usleep(20_000)
		try pointer(udid: udid, phase: "up", x: x2, y: y2)
	}

	func button(udid: String, name: String) throws {
		guard let fnButton else { throw NSError(domain: "PineSim", code: 30, userInfo: [NSLocalizedDescriptionKey: hidError ?? "IndigoHID button unavailable"]) }
		// IndigoButtonSource: Home=0, Lock=1, VolumeUp=2, VolumeDown=3, Siri=5
		let source: UInt32
		switch name {
		case "home": source = 0
		case "lock", "power": source = 1
		case "volume_up": source = 2
		case "volume_down": source = 3
		case "siri": source = 5
		default:
			throw NSError(domain: "PineSim", code: 31, userInfo: [NSLocalizedDescriptionKey: "Unsupported iOS button: \(name)"])
		}
		let target: UInt32 = 0x32
		guard let downMsg = fnButton(source, 1, target) else {
			throw NSError(domain: "PineSim", code: 32, userInfo: [NSLocalizedDescriptionKey: "Failed to build button down message"])
		}
		try sendHID(udid: udid, msg: downMsg)
		usleep(60_000)
		guard let upMsg = fnButton(source, 2, target) else {
			throw NSError(domain: "PineSim", code: 33, userInfo: [NSLocalizedDescriptionKey: "Failed to build button up message"])
		}
		try sendHID(udid: udid, msg: upMsg)
	}

	private func sendKeyCode(udid: String, usage: UInt32, shift: Bool) throws {
		guard let fnKey else { throw NSError(domain: "PineSim", code: 40, userInfo: [NSLocalizedDescriptionKey: hidError ?? "IndigoHID keyboard unavailable"]) }
		let shiftUsage: UInt32 = 0xE1 // Left Shift
		if shift, let m = fnKey(shiftUsage, 1) {
			try sendHID(udid: udid, msg: m)
			usleep(8_000)
		}
		if let down = fnKey(usage, 1) {
			try sendHID(udid: udid, msg: down)
			usleep(12_000)
		}
		if let up = fnKey(usage, 2) {
			try sendHID(udid: udid, msg: up)
			usleep(8_000)
		}
		if shift, let m = fnKey(shiftUsage, 2) {
			try sendHID(udid: udid, msg: m)
			usleep(8_000)
		}
	}

	func pressKey(udid: String, key: String) throws {
		let lower = key.lowercased()
		let special: [String: UInt32] = [
			"enter": 0x28, "return": 0x28,
			"escape": 0x29, "esc": 0x29,
			"backspace": 0x2A, "delete": 0x2A,
			"tab": 0x2B,
			"space": 0x2C,
			"arrowright": 0x4F, "right": 0x4F,
			"arrowleft": 0x50, "left": 0x50,
			"arrowdown": 0x51, "down": 0x51,
			"arrowup": 0x52, "up": 0x52,
		]
		if let code = special[lower] {
			try sendKeyCode(udid: udid, usage: code, shift: false)
			return
		}
		if key.count == 1, let mapped = usbHidForChar(key.first!) {
			try sendKeyCode(udid: udid, usage: mapped.0, shift: mapped.1)
			return
		}
		throw NSError(domain: "PineSim", code: 41, userInfo: [NSLocalizedDescriptionKey: "Unknown key: \(key)"])
	}

	func typeText(udid: String, text: String) throws {
		for ch in text {
			if let mapped = usbHidForChar(ch) {
				try sendKeyCode(udid: udid, usage: mapped.0, shift: mapped.1)
			}
		}
	}

	func screenshot(udid: String, maxEdge: Int, quality: Double) throws -> [String: Any] {
		// Fast path: direct IOSurface capture (~10 ms/frame, no subprocess, no Metal).
		if let direct = captureIOSurface(udid: udid, maxEdge: maxEdge, quality: quality) {
			return direct
		}

		// Fallback: xcrun simctl io screenshot to a temporary file.
		let tmpUrl = FileManager.default.temporaryDirectory.appendingPathComponent("pine-sim-\(UUID().uuidString).jpg")
		defer { try? FileManager.default.removeItem(at: tmpUrl) }
		let proc = Process()
		proc.executableURL = URL(fileURLWithPath: "/usr/bin/xcrun")
		proc.arguments = ["simctl", "io", udid, "screenshot", "--type=jpeg", tmpUrl.path]
		let errPipe = Pipe()
		proc.standardOutput = FileHandle.nullDevice
		proc.standardError = errPipe
		try proc.run()
		let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
		proc.waitUntilExit()
		let rawData = (try? Data(contentsOf: tmpUrl)) ?? Data()
		guard proc.terminationStatus == 0, !rawData.isEmpty else {
			let msg = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "simctl screenshot failed"
			throw NSError(domain: "PineSim", code: 50, userInfo: [NSLocalizedDescriptionKey: msg])
		}

		guard let src = CGImageSourceCreateWithData(rawData as CFData, nil) else {
			throw NSError(domain: "PineSim", code: 51, userInfo: [NSLocalizedDescriptionKey: "Invalid screenshot image data"])
		}
		let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
		let origW = (props?[kCGImagePropertyPixelWidth] as? Int) ?? 0
		let origH = (props?[kCGImagePropertyPixelHeight] as? Int) ?? 0

		let targetMax = max(240, min(maxEdge, 2400))
		if max(origW, origH) <= targetMax && quality >= 0.85 {
			return ["width": origW, "height": origH, "mime": "image/jpeg", "base64": rawData.base64EncodedString()]
		}

		let thumbOpts: [CFString: Any] = [
			kCGImageSourceCreateThumbnailFromImageAlways: true,
			kCGImageSourceThumbnailMaxPixelSize: targetMax,
			kCGImageSourceCreateThumbnailWithTransform: true,
		]
		guard let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) else {
			return ["width": origW, "height": origH, "mime": "image/jpeg", "base64": rawData.base64EncodedString()]
		}
		let mutable = NSMutableData()
		guard let dest = CGImageDestinationCreateWithData(mutable, UTType.jpeg.identifier as CFString, 1, nil) else {
			return ["width": origW, "height": origH, "mime": "image/jpeg", "base64": rawData.base64EncodedString()]
		}
		let encOpts: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.3), 0.95)]
		CGImageDestinationAddImage(dest, cgImg, encOpts as CFDictionary)
		guard CGImageDestinationFinalize(dest) else {
			return ["width": origW, "height": origH, "mime": "image/jpeg", "base64": rawData.base64EncodedString()]
		}
		return [
			"width": cgImg.width,
			"height": cgImg.height,
			"mime": "image/jpeg",
			"base64": (mutable as Data).base64EncodedString(),
		]
	}

	// ---- Native Apple .devicechrome bezel compositing --------------------------------------------

	private func findChromeBundle(identifier: String) -> (resDir: String, json: [String: Any])? {
		let roots = [
			"/Library/Developer/DeviceKit/Chrome",
			"\(devDir)/Platforms/iPhoneOS.platform/Library/Developer/DeviceKit/Chrome",
		]
		let fm = FileManager.default
		let stem = identifier.split(separator: ".").last.map(String.init)

		func loadBundle(_ path: String) -> (String, [String: Any])? {
			let resDir = "\(path)/Contents/Resources"
			let jsonPath = "\(resDir)/chrome.json"
			guard let data = fm.contents(atPath: jsonPath),
				let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
				(parsed["identifier"] as? String) == identifier
			else { return nil }
			return (resDir, parsed)
		}

		for root in roots {
			if let stem {
				let direct = "\(root)/\(stem).devicechrome"
				if let found = loadBundle(direct) { return found }
			}
			guard let entries = try? fm.contentsOfDirectory(atPath: root) else { continue }
			for name in entries where name.hasSuffix(".devicechrome") {
				if let found = loadBundle("\(root)/\(name)") { return found }
			}
		}
		return nil
	}

	/// Composite Apple's installed `.devicechrome` 9-slice vector PDFs + physical side buttons
	/// into a transparent PNG, returning normalized screen cutout + clickable hardware button bounds.
	func chrome(udid: String) -> [String: Any] {
		if let cached = chromeCache[udid] { return cached }
		guard let device = try? findSimDevice(udid: udid) else { return ["chrome": NSNull()] }
		let dtSel = NSSelectorFromString("deviceType")
		guard device.responds(to: dtSel),
			let dt = device.perform(dtSel)?.takeUnretainedValue()
		else { return ["chrome": NSNull()] }

		let chromeSel = NSSelectorFromString("chromeIdentifier")
		guard dt.responds(to: chromeSel),
			let chromeId = dt.perform(chromeSel)?.takeUnretainedValue() as? String,
			!chromeId.isEmpty,
			let bundle = findChromeBundle(identifier: chromeId)
		else { return ["chrome": NSNull()] }

		let sizeSel = NSSelectorFromString("mainScreenSize")
		let scaleSel = NSSelectorFromString("mainScreenScale")
		guard let dtCls = object_getClass(dt),
			let mSize = class_getInstanceMethod(dtCls, sizeSel)
		else { return ["chrome": NSNull()] }
		let rawSize = unsafeBitCast(method_getImplementation(mSize), to: IMPSize.self)(dt, sizeSel)
		var screenScale: Double = 2.0
		if let mScale = class_getInstanceMethod(dtCls, scaleSel) {
			let sc = Double(unsafeBitCast(method_getImplementation(mScale), to: IMPFloat.self)(dt, scaleSel))
			if sc > 0 && sc <= 8 { screenScale = sc }
		}
		let screenW = Double(rawSize.width) / screenScale
		let screenH = Double(rawSize.height) / screenScale
		guard screenW >= 60, screenH >= 60 else { return ["chrome": NSNull()] }

		guard let images = bundle.json["images"] as? [String: Any],
			let sizing = images["sizing"] as? [String: Any]
		else { return ["chrome": NSNull()] }

		let leftW = dbl(sizing["leftWidth"], 0)
		let rightW = dbl(sizing["rightWidth"], 0)
		let topH = dbl(sizing["topHeight"], 0)
		let bottomH = dbl(sizing["bottomHeight"], 0)
		let devPad = images["devicePadding"] as? [String: Any] ?? [:]
		let padTop = dbl(devPad["top"], 0)
		let padLeft = dbl(devPad["left"], 0)
		let padBottom = dbl(devPad["bottom"], 0)
		let padRight = dbl(devPad["right"], 0)

		let bodyX = padLeft
		let bodyY = padTop
		let bodyW = leftW + screenW + rightW
		let bodyH = topH + screenH + bottomH
		let totalW = padLeft + bodyW + padRight
		let totalH = padTop + bodyH + padBottom
		guard totalW > 0, totalH > 0 else { return ["chrome": NSNull()] }

		// Cap rendered chrome long edge to ~1800 px (2x crisp on phones, ~1.2x on 13" iPads).
		let renderScale = min(2.0, max(1.0, 1800.0 / max(totalW, totalH)))
		let pixW = max(1, Int((totalW * renderScale).rounded()))
		let pixH = max(1, Int((totalH * renderScale).rounded()))
		let sx = Double(pixW) / totalW
		let sy = Double(pixH) / totalH

		let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
		guard let ctx = CGContext(data: nil, width: pixW, height: pixH, bitsPerComponent: 8, bytesPerRow: 0, space: rgbSpace, bitmapInfo: bitmapInfo.rawValue) else {
			return ["chrome": NSNull()]
		}
		ctx.interpolationQuality = .high

		let resDir = bundle.resDir
		var pdfCache: [String: CGPDFPage] = [:]
		func pdfPage(_ name: String?) -> CGPDFPage? {
			guard let name, !name.isEmpty else { return nil }
			if let hit = pdfCache[name] { return hit }
			let url = URL(fileURLWithPath: "\(resDir)/\(name).pdf")
			guard let doc = CGPDFDocument(url as CFURL), let page = doc.page(at: 1) else { return nil }
			pdfCache[name] = page
			return page
		}

		func drawPdf(_ name: String?, x: Double, yTop: Double, w: Double, h: Double) {
			guard w > 0, h > 0, let page = pdfPage(name) else { return }
			let media = page.getBoxRect(.mediaBox)
			guard media.width > 0, media.height > 0 else { return }
			let destX = x * sx
			let destY = Double(pixH) - (yTop + h) * sy
			let destW = w * sx
			let destH = h * sy
			ctx.saveGState()
			ctx.clip(to: CGRect(x: destX, y: destY, width: destW, height: destH))
			ctx.translateBy(x: destX, y: destY)
			ctx.scaleBy(x: destW / Double(media.width), y: destH / Double(media.height))
			ctx.translateBy(x: -Double(media.origin.x), y: -Double(media.origin.y))
			ctx.drawPDFPage(page)
			ctx.restoreGState()
		}

		let rawInputs = bundle.json["inputs"] as? [[String: Any]] ?? []
		struct PlacedBtn {
			let name: String
			let label: String
			let image: String
			let onTop: Bool
			let x: Double
			let y: Double
			let w: Double
			let h: Double
		}
		var placed: [PlacedBtn] = []
		var hasHomeBtn = false
		for inp in rawInputs {
			guard let name = inp["name"] as? String,
				let imgName = inp["image"] as? String,
				let anchor = inp["anchor"] as? String,
				let page = pdfPage(imgName)
			else { continue }
			if name == "home" { hasHomeBtn = true }
			let box = page.getBoxRect(.mediaBox)
			let bw = Double(box.width)
			let bh = Double(box.height)
			guard bw > 0, bh > 0 else { continue }
			let align = (inp["align"] as? String) ?? "leading"
			let onTop = (inp["onTop"] as? Bool) ?? false
			let normal = (inp["offsets"] as? [String: Any])?["normal"] as? [String: Any] ?? [:]
			let offX = dbl(normal["x"], 0)
			let offY = dbl(normal["y"], 0)

			var bx = bodyX
			var by = bodyY
			switch anchor {
			case "left":
				bx = onTop ? (bodyX + offX) : (bodyX - offX)
				if align == "trailing" { by = bodyY + bodyH + offY - bh }
				else if align == "center" { by = bodyY + (bodyH - bh) / 2.0 + offY }
				else { by = bodyY + offY }
			case "right":
				bx = onTop ? (bodyX + bodyW + offX - bw) : (bodyX + bodyW - bw - offX)
				if align == "trailing" { by = bodyY + bodyH + offY - bh }
				else if align == "center" { by = bodyY + (bodyH - bh) / 2.0 + offY }
				else { by = bodyY + offY }
			case "top":
				by = onTop ? (bodyY + offY) : (bodyY - offY)
				if align == "trailing" { bx = bodyX + bodyW + offX - bw }
				else if align == "center" { bx = bodyX + (bodyW - bw) / 2.0 + offX }
				else { bx = bodyX + offX }
			case "bottom":
				by = onTop ? (bodyY + bodyH + offY) : (bodyY + bodyH - bh - offY)
				if align == "trailing" { bx = bodyX + bodyW + offX - bw }
				else if align == "center" { bx = bodyX + (bodyW - bw) / 2.0 + offX }
				else { bx = bodyX + offX }
			default:
				continue
			}
			let label = (inp["accessibilityTitle"] as? String) ?? name
			placed.append(PlacedBtn(name: name, label: label, image: imgName, onTop: onTop, x: bx, y: by, w: bw, h: bh))
		}

		// 1. Protruding side/top buttons rendered behind the chassis (outside the body clip).
		for b in placed where !b.onTop {
			drawPdf(b.image, x: b.x, yTop: b.y, w: b.w, h: b.h)
		}

		let outer = (bundle.json["paths"] as? [String: Any])?["simpleOutsideBorder"] as? [String: Any] ?? [:]
		let outerInsets = outer["insets"] as? [String: Any] ?? [:]
		let outerRx = dbl(outer["cornerRadiusX"], 0)
		let outerRy = dbl(outer["cornerRadiusY"], 0)

		// Clip the chassis (backing + 9-slice bezel) to simpleOutsideBorder so PDF bleed outside corners is removed cleanly.
		ctx.saveGState()
		let clipX = (bodyX + dbl(outerInsets["left"], 0)) * sx
		let clipTop = bodyY + dbl(outerInsets["top"], 0)
		let clipW = max(1, (bodyW - dbl(outerInsets["left"], 0) - dbl(outerInsets["right"], 0)) * sx)
		let clipH = max(1, (bodyH - dbl(outerInsets["top"], 0) - dbl(outerInsets["bottom"], 0)) * sy)
		let clipY = Double(pixH) - (clipTop * sy + clipH)
		let clipRect = CGRect(x: clipX, y: clipY, width: clipW, height: clipH)
		if outerRx > 0 && outerRy > 0 {
			let crx = min(outerRx * sx, clipRect.width / 2)
			let cry = min(outerRy * sy, clipRect.height / 2)
			ctx.addPath(CGPath(roundedRect: clipRect, cornerWidth: crx, cornerHeight: cry, transform: nil))
			ctx.clip()
		} else {
			ctx.clip(to: clipRect)
		}

		// 2. Solid black screen backing so subpixel scaling never shows a hairline gap behind the canvas.
		let scrX = bodyX + leftW
		let scrY = bodyY + topH
		ctx.saveGState()
		ctx.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
		ctx.fill(CGRect(x: scrX * sx, y: Double(pixH) - (scrY + screenH) * sy, width: screenW * sx, height: screenH * sy))
		ctx.restoreGState()

		// 3. 9-slice bezel PDFs: stretched edges first, then corners cleanly over them.
		let tlName = images["topLeft"] as? String
		let trName = images["topRight"] as? String
		let blName = images["bottomLeft"] as? String
		let brName = images["bottomRight"] as? String
		let topName = images["top"] as? String
		let bottomName = images["bottom"] as? String
		let leftName = images["left"] as? String
		let rightName = images["right"] as? String

		let tlBox = pdfPage(tlName)?.getBoxRect(.mediaBox) ?? .zero
		let trBox = pdfPage(trName)?.getBoxRect(.mediaBox) ?? .zero
		let blBox = pdfPage(blName)?.getBoxRect(.mediaBox) ?? .zero
		let brBox = pdfPage(brName)?.getBoxRect(.mediaBox) ?? .zero

		let tlW = Double(tlBox.width), tlH = Double(tlBox.height)
		let trW = Double(trBox.width), trH = Double(trBox.height)
		let blW = Double(blBox.width), blH = Double(blBox.height)
		let brW = Double(brBox.width), brH = Double(brBox.height)

		let topStripH = Double(pdfPage(topName)?.getBoxRect(.mediaBox).height ?? CGFloat(topH))
		let bottomStripH = Double(pdfPage(bottomName)?.getBoxRect(.mediaBox).height ?? CGFloat(bottomH))
		let leftStripW = Double(pdfPage(leftName)?.getBoxRect(.mediaBox).width ?? CGFloat(leftW))
		let rightStripW = Double(pdfPage(rightName)?.getBoxRect(.mediaBox).width ?? CGFloat(rightW))

		drawPdf(topName, x: bodyX + tlW, yTop: bodyY, w: max(0, bodyW - tlW - trW), h: topStripH)
		drawPdf(bottomName, x: bodyX + blW, yTop: bodyY + bodyH - bottomStripH, w: max(0, bodyW - blW - brW), h: bottomStripH)
		drawPdf(leftName, x: bodyX, yTop: bodyY + tlH, w: leftStripW, h: max(0, bodyH - tlH - blH))
		drawPdf(rightName, x: bodyX + bodyW - rightStripW, yTop: bodyY + trH, w: rightStripW, h: max(0, bodyH - trH - brH))

		drawPdf(tlName, x: bodyX, yTop: bodyY, w: tlW, h: tlH)
		drawPdf(trName, x: bodyX + bodyW - trW, yTop: bodyY, w: trW, h: trH)
		drawPdf(blName, x: bodyX, yTop: bodyY + bodyH - blH, w: blW, h: blH)
		drawPdf(brName, x: bodyX + bodyW - brW, yTop: bodyY + bodyH - brH, w: brW, h: brH)
		ctx.restoreGState()

		// 4. Front-mounted controls (e.g. Home button on SE / classic iPad).
		for b in placed where b.onTop {
			drawPdf(b.image, x: b.x, yTop: b.y, w: b.w, h: b.h)
		}

		guard let cgImg = ctx.makeImage() else { return ["chrome": NSNull()] }
		let mutable = NSMutableData()
		guard let dest = CGImageDestinationCreateWithData(mutable, UTType.png.identifier as CFString, 1, nil) else {
			return ["chrome": NSNull()]
		}
		CGImageDestinationAddImage(dest, cgImg, nil)
		guard CGImageDestinationFinalize(dest) else { return ["chrome": NSNull()] }

		// Concentric screen corner radius: modern edge-to-edge screens inherit outerRadius - bezel;
		// classic Home-button devices have square corners (0).
		let maxSideBezel = max(leftW, rightW)
		let maxVertBezel = max(topH, bottomH)
		let roundedScreen = !hasHomeBtn && outerRx > maxSideBezel && outerRy > maxVertBezel
		let innerRx = roundedScreen ? max(0, outerRx - maxSideBezel) : 0
		let innerRy = roundedScreen ? max(0, outerRy - maxVertBezel) : 0

		// Expose clickable hitboxes for hardware buttons supported by IndigoHID.
		var outButtons: [[String: Any]] = []
		for b in placed {
			let action: String
			switch b.name {
			case "power": action = "lock"
			case "volume-up": action = "volume_up"
			case "volume-down": action = "volume_down"
			case "home": action = "home"
			default: continue
			}
			let x0 = min(max(b.x / totalW, 0), 1)
			let y0 = min(max(b.y / totalH, 0), 1)
			let x1 = min(max((b.x + b.w) / totalW, 0), 1)
			let y1 = min(max((b.y + b.h) / totalH, 0), 1)
			if x1 > x0 && y1 > y0 {
				outButtons.append([
					"id": b.name,
					"label": b.label,
					"action": action,
					"x": x0,
					"y": y0,
					"width": x1 - x0,
					"height": y1 - y0,
				])
			}
		}

		let meta: [String: Any] = [
			"id": "\(udid):\(chromeId)",
			"width": pixW,
			"height": pixH,
			"screen": [
				"x": scrX / totalW,
				"y": scrY / totalH,
				"width": screenW / totalW,
				"height": screenH / totalH,
				"radiusX": min(0.5, innerRx / screenW),
				"radiusY": min(0.5, innerRy / screenH),
			],
			"buttons": outButtons,
		]
		let out: [String: Any] = [
			"chrome": meta,
			"base64": (mutable as Data).base64EncodedString(),
		]
		chromeCache[udid] = out
		return out
	}

	func dropDevice(udid: String) {
		hidClients.removeValue(forKey: udid)
		displayDescriptors.removeValue(forKey: udid)
		chromeCache.removeValue(forKey: udid)
	}
}

// US ANSI USB HID Usage Page 0x07 mapping for printable ASCII + newline/tab.
func usbHidForChar(_ ch: Character) -> (UInt32, Bool)? {
	switch ch {
	case "a"..."z": return (0x04 + UInt32(ch.asciiValue! - 97), false)
	case "A"..."Z": return (0x04 + UInt32(ch.asciiValue! - 65), true)
	case "1": return (0x1E, false)
	case "2": return (0x1F, false)
	case "3": return (0x20, false)
	case "4": return (0x21, false)
	case "5": return (0x22, false)
	case "6": return (0x23, false)
	case "7": return (0x24, false)
	case "8": return (0x25, false)
	case "9": return (0x26, false)
	case "0": return (0x27, false)
	case "!": return (0x1E, true)
	case "@": return (0x1F, true)
	case "#": return (0x20, true)
	case "$": return (0x21, true)
	case "%": return (0x22, true)
	case "^": return (0x23, true)
	case "&": return (0x24, true)
	case "*": return (0x25, true)
	case "(": return (0x26, true)
	case ")": return (0x27, true)
	case "\n", "\r": return (0x28, false)
	case "\t": return (0x2B, false)
	case " ": return (0x2C, false)
	case "-": return (0x2D, false)
	case "_": return (0x2D, true)
	case "=": return (0x2E, false)
	case "+": return (0x2E, true)
	case "[": return (0x2F, false)
	case "{": return (0x2F, true)
	case "]": return (0x30, false)
	case "}": return (0x30, true)
	case "\\": return (0x31, false)
	case "|": return (0x31, true)
	case ";": return (0x33, false)
	case ":": return (0x33, true)
	case "'": return (0x34, false)
	case "\"": return (0x34, true)
	case "`": return (0x35, false)
	case "~": return (0x35, true)
	case ",": return (0x36, false)
	case "<": return (0x36, true)
	case ".": return (0x37, false)
	case ">": return (0x37, true)
	case "/": return (0x38, false)
	case "?": return (0x38, true)
	default: return nil
	}
}

// ---- Main stdin loop ----------------------------------------------------------------------------

func dbl(_ v: Any?, _ fallback: Double) -> Double {
	if let n = v as? NSNumber { return n.doubleValue }
	return fallback
}

func intVal(_ v: Any?, _ fallback: Int) -> Int {
	if let n = v as? NSNumber { return n.intValue }
	return fallback
}

let bridge = SimBridge()

while let line = readLine(strippingNewline: true) {
	if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
	guard let data = line.data(using: .utf8),
		let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
		let cmd = req["cmd"] as? String
	else {
		fail(nil, "Invalid JSON request")
		continue
	}
	let id = (req["id"] as? NSNumber)?.intValue
	let udid = (req["udid"] as? String) ?? ""

	do {
		switch cmd {
		case "ping":
			ok(id, ["hidReady": bridge.hidReady, "devDir": bridge.devDir, "hidError": bridge.hidError ?? NSNull()])
		case "pointer":
			let phase = (req["phase"] as? String) ?? ""
			try bridge.pointer(udid: udid, phase: phase, x: dbl(req["x"], 0.5), y: dbl(req["y"], 0.5))
			ok(id)
		case "tap":
			try bridge.tap(udid: udid, x: dbl(req["x"], 0.5), y: dbl(req["y"], 0.5), durationMs: intVal(req["durationMs"], 50))
			ok(id)
		case "swipe":
			try bridge.swipe(
				udid: udid,
				x1: dbl(req["x1"], 0.5),
				y1: dbl(req["y1"], 0.5),
				x2: dbl(req["x2"], 0.5),
				y2: dbl(req["y2"], 0.5),
				durationMs: intVal(req["durationMs"], 300)
			)
			ok(id)
		case "button":
			let btn = (req["button"] as? String) ?? ""
			try bridge.button(udid: udid, name: btn)
			ok(id)
		case "key":
			let key = (req["key"] as? String) ?? ""
			try bridge.pressKey(udid: udid, key: key)
			ok(id)
		case "text":
			let text = (req["text"] as? String) ?? ""
			try bridge.typeText(udid: udid, text: text)
			ok(id)
		case "screenshot":
			let shot = try bridge.screenshot(udid: udid, maxEdge: intVal(req["maxEdge"], 900), quality: dbl(req["quality"], 0.72))
			ok(id, shot)
		case "chrome":
			ok(id, bridge.chrome(udid: udid))
		case "drop":
			bridge.dropDevice(udid: udid)
			ok(id)
		default:
			fail(id, "Unknown command: \(cmd)")
		}
	} catch {
		fail(id, error.localizedDescription)
	}
}
