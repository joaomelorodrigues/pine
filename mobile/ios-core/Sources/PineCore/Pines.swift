// The native plugin without iOS: the machines the owner added, the one in use, its connection and
// what the page is told about it, as Pines.kt on Android. It is what desktop/electron/main.ts does
// for the desktop page (`startService`, `use`, `pine:hosts-add`, `pine:hosts-forget`, `follow`),
// with one thing more: a host key the phone does not know yet is put to the owner in the page, and
// trusted on their yes.
import Foundation

/** Where the plugin keeps what is not secret (the app's UserDefaults): text by name, nil to remove. */
public protocol Shelf: Sendable {
	func get(_ name: String) -> String?
	func set(_ name: String, _ value: String?)
}

/** What the page is told: the desktop's `pine:service`, `pine:events` and `pine:connection`. Called from tasks of the core, never from the main thread. */
public protocol Page: Sendable {
	func service(_ state: [String: Any])
	func events(_ batch: [Any])
	func connection(_ up: Bool)
}

/** How many machines the list holds at most, as on the desktop. */
public let MAX_HOSTS = 20

/**
 * The pines of the owner's machines, one shown at a time: the whole of what the Capacitor plugin
 * asks of the core (ticket 06). Each machine used is held (`HeldRemote`) until it is forgotten or
 * the app ends, so that switching back is quick and an agent at work on one goes on; only the one
 * in use speaks to the page.
 *
 * The plugin's methods map one to one: `state`, `ready`, `retry`, `call`, `use`, `addHost`,
 * `forgetHost`, `prefs`, `publicKey`, `trust` (trustHostKey), `forgetKey` (forgetHostKey), `check`
 * on the app's return to the front, and `media` for the `pine-media:` scheme handler. What the
 * page is told comes through `Page`. The methods that throw throw a `RemoteError` whose `message`
 * is for the owner (or a `SecretStoreError` from the Keychain); the async ones are called from a
 * `Task` of the plugin. Everything here may be called from any thread.
 */
public final class Pines: @unchecked Sendable {
	private let remote: Remote
	private let known: KnownHosts
	private let shelf: Shelf
	private let page: Page
	private let retryEvery: Duration
	private let batch: Duration
	// Reentrant, as Kotlin's `synchronized`: the page is told under it, and a page that asks for the state as it is told stays safe.
	private let lock = NSRecursiveLock()
	private var held: [String: HeldRemote] = [:]
	/** Host keys seen and not known yet, by machine: what the owner's yes may trust. */
	private var unknown: [String: HostKeyRefusal] = [:]
	private var current: [String: Any] = ["status": "starting"]
	/** Which connection is the latest asked for: an older one that ends late changes nothing. */
	private var round = 0
	private var shown: String?
	private var begun = false
	private var closed = false
	/** Whether each held machine's event stream is up, by machine: what the page is told when it is shown again. */
	private var streams: [String: Bool] = [:]
	private var up = false
	/** The pairing under way, if any: only one at a time. */
	private var pairingNow: Pairing?
	/** Paired computers whose last trouble only the owner can fix: neither tried again nor checked on return. */
	private var finals: Set<String> = []
	/** Whether the app is in the background: passing troubles wait for `check()` on return instead of flashing the gate. */
	private var paused = false
	/** The host whose `ensure()` is currently connecting, so overlapping `check()` calls do not clobber it. */
	private var connecting: String?
	/** Cancellation handle for the currently in-flight dial, so pause/network-change/host-switch preempt it immediately. */
	private var activeCancel: ConnectCancel?
	/** A dead/stale session currently being replaced so new calls wait for the replacement instead of firing into a doomed socket. */
	private var replacing: RemoteService?
	/** Callers waiting for an in-flight quiet reconnect to settle. */
	private var readyWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]

	private func takeWaitersLocked() -> [CheckedContinuation<Void, Never>] {
		let list = Array(readyWaiters.values)
		readyWaiters.removeAll()
		return list
	}

	private func wakeWaiters(_ list: [CheckedContinuation<Void, Never>]) {
		for w in list { w.resume() }
	}

	private func cancelInFlightLocked() -> (ConnectCancel?, [CheckedContinuation<Void, Never>]) {
		let prev = activeCancel
		activeCancel = nil
		connecting = nil
		replacing = nil
		return (prev, takeWaitersLocked())
	}

	public init(remote: Remote, shelf: Shelf, page: Page, retry: Duration = .seconds(1), batch: Duration = .milliseconds(24)) {
		self.remote = remote
		self.known = remote.known
		self.shelf = shelf
		self.page = page
		self.retryEvery = retry
		self.batch = batch
	}

	/** Whether the event stream of the machine in use is up. */
	public var connected: Bool { lock.withLock { up } }

	/** The machines, as the owner added them. */
	public var hosts: [String] {
		guard let text = shelf.get(Self.HOSTS), let list = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [Any] else { return [] }
		return list.compactMap { $0 as? String }
	}

	/** The machine in use: one of the list, or none. */
	public var inUse: String? { shelf.get(Self.USE).flatMap { hosts.contains($0) ? $0 : nil } }

	/** The page's own preferences, as the page gave them (JSON text): the core reads nothing in them. */
	public var prefs: String? {
		get { shelf.get(Self.PREFS) }
		set { shelf.set(Self.PREFS, newValue) }
	}

	/** This phone's public key, as a line for ~/.ssh/authorized_keys. */
	public func publicKey() throws -> String { try remote.key.publicKey() }

	/** The state as the page was last told it (or the stored machine / unpaired error before `ready()`). */
	public func state() -> [String: Any] {
		lock.withLock {
			if !begun && pairingNow == nil { return inUse.map(Self.starting) ?? nobody() }
			return current
		}
	}

	/** The page has started: it is told the state, and on the first time the machine in use is connected to. */
	public func ready() {
		lock.withLock {
			guard !closed else { return }
			let first = !begun
			begun = true
			if first && pairingNow == nil { start(inUse) } else { page.service(state()) }
		}
	}

	/** Add a machine: host, user@host or user@host:port, with a user, since a phone has no user name of its own. */
	@discardableResult
	public func addHost(_ value: String) throws -> [String] {
		guard let named = try sshHost(value) else { throw RemoteError("ssh", "Write the machine as you would after ssh: user@host, or user@host:port.") }
		if named.user == nil { throw RemoteError("ssh", "Name the user too: user@\(named.given). A phone has no user name of its own to sign in with.") }
		return try lock.withLock {
			let list = hosts
			if list.contains(named.given) { return list }
			if list.count >= MAX_HOSTS { throw RemoteError("ssh", "There are \(MAX_HOSTS) machines in the list already: forget one first.") }
			let next = list + [named.given]
			shelf.set(Self.HOSTS, Self.text(next))
			return next
		}
	}

	/**
	 * Add a computer the phone was paired with by its link, as `paired:<machine id>`, with the
	 * meeting service it is reached through and the name it gave (cleaned; none kept when empty).
	 * Paired again, it keeps its place and takes the new service and name.
	 */
	@discardableResult
	public func addPaired(id: String, service: String, name: String?) throws -> [String] {
		if pairedFingerprint(id) == nil { throw RemoteError("ssh", "That is not a computer's machine id: pair it again from the Pine app.") }
		if httpsOrigin(service)?.origin != service { throw RemoteError("ssh", "The meeting service of a paired computer is an https address: pair it again from the Pine app.") }
		let host = PAIRED + id
		return try lock.withLock {
			let list = hosts
			if !list.contains(host) && list.count >= MAX_HOSTS { throw RemoteError("ssh", "There are \(MAX_HOSTS) machines in the list already: forget one first.") }
			var entry = ["service": service]
			let cleaned = cleanName(name ?? "")
			if !cleaned.isEmpty { entry["name"] = cleaned }
			var entries = pairedEntries()
			entries[host] = entry
			shelf.set(Self.PAIRED_ENTRIES, Self.text(entries))
			let next = list.contains(host) ? list : list + [host]
			shelf.set(Self.HOSTS, Self.text(next))
			return next
		}
	}

	/** What is kept beside a paired computer of the list; nil for any other machine. */
	public func paired(_ host: String) -> PairedComputer? {
		hosts.contains(host) ? paired(host, entries: pairedEntries()) : nil
	}

	private func paired(_ host: String, entries: [String: Any]) -> PairedComputer? {
		guard let entry = entries[host] as? [String: Any], case let .paired(id)? = try? listed(host),
			let service = entry["service"] as? String, httpsOrigin(service)?.origin == service else { return nil }
		let name = (entry["name"] as? String).flatMap { $0.isEmpty ? nil : $0 }
		return PairedComputer(id: id, service: service, name: name)
	}

	/** The names the owner sees for machines, by machine: those paired computers gave (`Prefs.names` of the page). */
	public var names: [String: String] {
		let entries = pairedEntries()
		var out: [String: String] = [:]
		for host in hosts { if let name = paired(host, entries: entries)?.name { out[host] = name } }
		return out
	}

	private func pairedEntries() -> [String: Any] {
		guard let text = shelf.get(Self.PAIRED_ENTRIES), let entries = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return [:] }
		return entries
	}

	/**
	 * Take a machine out of the list and let go of its connection (a pine it started there stops).
	 * The one in use is refused while it is reached or being reached; one that could not be reached
	 * may go (its host key changed, say), and then no machine is in use.
	 */
	@discardableResult
	public func forgetHost(_ host: String) throws -> [String] {
		let (stop, wasInUse) = try lock.withLock { () throws -> (HeldRemote?, Bool) in
			let wasInUse = host == inUse
			if wasInUse && current["status"] as? String != "error" { throw RemoteError("ssh", "The app uses this machine now. Use another one first.") }
			if wasInUse { shelf.set(Self.USE, nil) }
			shelf.set(Self.HOSTS, Self.text(hosts.filter { $0 != host }))
			// Only the phone's entry: the computer keeps this phone until Remove in the Pine app.
			var entries = pairedEntries()
			if entries.removeValue(forKey: host) != nil { shelf.set(Self.PAIRED_ENTRIES, Self.text(entries)) }
			unknown[host] = nil
			streams[host] = nil
			finals.remove(host)
			return (held.removeValue(forKey: host), wasInUse)
		}
		if let stop { Task.detached { await stop.stop() } }
		if wasInUse { start(nil) }
		return hosts
	}

	/** Use the pine of a machine of the list: it is kept as the one in use, and connected to. */
	public func use(_ host: String) throws {
		guard hosts.contains(host) else { throw RemoteError("ssh", "That machine is not in the list: add it first.") }
		shelf.set(Self.USE, host)
		start(host)
	}

	/** Connect again to the machine in use. */
	public func retry() {
		let info = lock.withLock { () -> (String, Int, Bool, ConnectCancel?, [CheckedContinuation<Void, Never>])? in
			guard let host = inUse else { return nil }
			let status = current["status"] as? String
			let inPlace = (status == "ready" || (status == "error" && (current["passing"] as? Bool) == true)) && shown == host
			guard inPlace else { return (host, 0, false, nil, []) }
			pairingNow?.cancel()
			pairingNow = nil
			let (prevCancel, woke) = cancelInFlightLocked()
			round += 1
			let next = round
			if status == "ready" {
				streams[host] = false
				let wasUp = up
				up = false
				if wasUp { page.connection(false) }
			}
			return (host, next, true, prevCancel, woke)
		}
		guard let (host, mine, inPlace, prevCancel, woke) = info else { return start(nil) }
		wakeWaiters(woke)
		prevCancel?.cancel()
		if !inPlace { return start(host) }
		Task.detached {
			await self.connect(host, mine, tries: 0, quiet: true)
		}
	}

	/**
	 * The owner's yes to the host key a connection stopped at: only the one the machine showed, never
	 * a key that changed. The machine in use is then connected to again.
	 */
	public func trust(host: String, fingerprint: String) throws {
		try lock.withLock {
			guard let seen = unknown[host] else { throw RemoteError("ssh", "No host key of \(host) waits for your yes: try again to connect.") }
			if seen.fingerprint != fingerprint { throw RemoteError("ssh", "That is not the key \(host) showed: try again to connect.") }
			try known.confirm(host: seen.host, port: seen.port, fingerprint: seen.fingerprint)
			unknown[host] = nil
		}
		if host == inUse { start(host) }
	}

	/** Forget the host key stored for a machine: the next connection shows its key again. */
	public func forgetKey(_ host: String) throws {
		// A paired computer's key is its machine id: there is nothing to forget but the machine.
		guard case let .ssh(named)? = try? listed(host) else { return }
		try known.forget(host: named.host, port: named.port)
		lock.withLock { unknown[host] = nil }
	}

	/** One call of the control API to the pine in use (503 before there is one). */
	public func call(method: String, url: String, body: Any? = nil) async -> CallResult {
		if let d = await awaitDaemon(within: Self.RECONNECT_CALL_WAIT) { return await d.call(method: method, url: url, body: body) }
		return await callDaemon(nil, method: method, url: url, body: body)
	}

	/** A picture, video or sound of the pine in use, under `mediaFromDaemon`'s rules; `range` is the page's `Range` header. */
	public func media(method: String, path: String, search: String, range: String? = nil) async -> MediaAnswer {
		if let d = daemon() { return await d.media(method: method, path: path, search: search, range: range) }
		return await mediaFromDaemon(nil, method: method, path: path, search: search, range: range)
	}

	private func daemon() -> RemoteService? {
		lock.withLock {
			guard current["status"] as? String == "ready", let shown else { return nil }
			guard let s = held[shown]?.service else { return nil }
			return s === replacing ? nil : s
		}
	}

	/**
	 * Returns the live session for the shown machine; when a quiet reconnect is already in flight
	 * (session dead or being replaced while the page stays in `"ready"`), waits up to `limit` for
	 * the replacement so user actions do not race teardown.
	 */
	private func awaitDaemon(within limit: Duration) async -> RemoteService? {
		let deadline = ContinuousClock.now + limit
		while true {
			let step = lock.withLock { () -> (done: Bool, service: RemoteService?) in
				guard !closed, current["status"] as? String == "ready", let shown else { return (true, nil) }
				let s = held[shown]?.service
				if let s, s !== replacing, s.isOpen { return (true, s) }
				let reconnecting = !paused && (connecting == shown || replacing != nil)
				if !reconnecting { return (true, s === replacing ? nil : s) }
				return (false, nil)
			}
			if step.done { return step.service }
			let remaining = ContinuousClock.now.duration(to: deadline)
			if remaining <= .zero { return nil }
			let id = UUID()
			let timer = Task.detached { [weak self] in
				try? await Task.sleep(for: remaining)
				guard let self else { return }
				let cont = self.lock.withLock { self.readyWaiters.removeValue(forKey: id) }
				cont?.resume()
			}
			await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
				let resumeNow = lock.withLock { () -> Bool in
					guard !closed, current["status"] as? String == "ready", let shown else { return true }
					let s = held[shown]?.service
					if let s, s !== replacing, s.isOpen { return true }
					if paused || (connecting != shown && replacing == nil) { return true }
					readyWaiters[id] = cont
					return false
				}
				if resumeNow { cont.resume() }
			}
			timer.cancel()
		}
	}

	/** The app went to the background: suspend native heartbeats, cancel any stale in-flight dial, and hold passing troubles until `check()` on return. */
	public func pause() {
		let (prev, waiters, natives) = lock.withLock { () -> (ConnectCancel?, [CheckedContinuation<Void, Never>], [NativeAccessClient]) in
			paused = true
			let (c, w) = cancelInFlightLocked()
			return (c, w, held.values.compactMap { $0.service?.native })
		}
		wakeWaiters(waiters)
		for n in natives { n.setPaused(true) }
		prev?.cancel()
	}

	/**
	 * The app came back to the front (or the OS switched active network): the pine in use is asked
	 * whether it still answers, and connected to again when it does not. On `networkChanged`, any
	 * in-flight dial on the old network is cancelled immediately so reconnection does not stall,
	 * while an already-open session is still probed first so transient VPN/interface updates never
	 * tear down a working link.
	 */
	public func check(networkChanged: Bool = false) async {
		let (natives, waiters, found) = lock.withLock { () -> ([NativeAccessClient], [CheckedContinuation<Void, Never>], (String, Int, RemoteService?, Bool, Bool, ConnectCancel?)?) in
			guard !closed, !Task.isCancelled else { return ([], [], nil) }
			paused = false
			let natives = held.values.compactMap { $0.service?.native }
			guard let host = shown else { return (natives, [], nil) }
			let status = current["status"] as? String
			let kind = current["kind"] as? String ?? ""
			let wasReady = status == "ready"
			let wasPassing = status == "error" && (current["passing"] as? Bool) == true && host == inUse
			let again = status == "error" && host == inUse && ["ssh", "failed"].contains(kind) && current["fingerprint"] == nil && !finals.contains(host)
			if !wasReady && !again { return (natives, [], nil) }
			let prevCancel: ConnectCancel?
			var woke: [CheckedContinuation<Void, Never>] = []
			if networkChanged {
				(prevCancel, woke) = cancelInFlightLocked()
			} else if connecting == host {
				return (natives, [], nil)
			} else {
				prevCancel = nil
			}
			return (natives, woke, (host, round, wasReady ? held[host]?.service : nil, wasReady, wasPassing, prevCancel))
		}
		wakeWaiters(waiters)
		for n in natives { n.setPaused(false) }
		guard let (host, mine, service, wasReady, wasPassing, prevCancel) = found else { return }
		prevCancel?.cancel()
		if let service, service.isOpen, await service.probe(within: Self.RESUME_PROBE) { return }
		let nextInfo = lock.withLock { () -> (Int, ConnectCancel?, [CheckedContinuation<Void, Never>])? in
			if mine != round || closed || paused || Task.isCancelled { return nil }
			if !networkChanged && connecting == host { return nil }
			let (staleCancel, woke) = cancelInFlightLocked()
			round += 1
			let again = round
			replacing = service
			if wasReady {
				streams[host] = false
				let wasUp = up
				up = false
				if wasUp { page.connection(false) }
			} else if !wasPassing {
				show(again, Self.starting(host), host)
			}
			return (again, staleCancel, woke)
		}
		guard let (next, staleCancel, woke) = nextInfo else { return }
		wakeWaiters(woke)
		staleCancel?.cancel()
		// Once announced, the reconnect belongs to the session. Cancelling a focus check must not strand it in "starting".
		await Task.detached { await self.connect(host, next, quiet: wasReady || wasPassing, stale: service) }.value
	}

	/**
	 * For a request of the watch, which may come before the page has started or while the app is in the
	 * back: connects where that is needed and waits for it, at most `within`. Nil once the pine in use
	 * answers, else what is wrong, in words for the owner.
	 */
	public func reach(within: Duration) async -> String? {
		if !lock.withLock({ begun }) { ready() }
		let end = ContinuousClock.now + within
		var checked = false
		while true {
			// Asked, not read from the state: that stays "ready" while a lost link is made again quietly.
			if let service = daemon(), service.isOpen, await answers(service) { return nil }
			let (status, passing, message) = lock.withLock { (current["status"] as? String, current["passing"] as? Bool ?? false, current["message"] as? String) }
			if status == "error", checked || inUse == nil, !passing {
				if hosts.isEmpty { return "Open Pine on your iPhone and pair it with your computer." }
				if inUse == nil { return "Open Pine on your iPhone and choose a computer." }
				return message ?? "Your computer cannot be reached."
			}
			if ContinuousClock.now > end { return "Your computer cannot be reached. Check that it is on and that Pine runs there." }
			if status != "starting" {
				await check()
				checked = true
			}
			try? await Task.sleep(for: .milliseconds(200))
		}
	}

	private func start(_ host: String?) {
		let (mine, open, prevCancel, waiters) = lock.withLock { () -> (Int, Pairing?, ConnectCancel?, [CheckedContinuation<Void, Never>]) in
			round += 1
			let (cancelled, woke) = cancelInFlightLocked()
			defer { pairingNow = nil }
			return (round, pairingNow, cancelled, woke)
		}
		wakeWaiters(waiters)
		prevCancel?.cancel()
		// Whatever is started now ends a pairing under way, which keeps nothing.
		open?.cancel()
		guard let host else { return show(mine, nobody(), nil) }
		show(mine, Self.starting(host), host)
		Task.detached { await self.connect(host, mine) }
	}

	/** `tries`: attempts in a row that failed for a trouble that may pass, before this one. `quiet`: stay in conversations across passing troubles while reconnecting. `stale`: skips re-probing a session already proven dead. */
	private func connect(_ host: String, _ mine: Int, tries: Int = 0, quiet: Bool = false, stale: RemoteService? = nil) async {
		let cancel = ConnectCancel()
		let h = lock.withLock { () -> HeldRemote? in
			if closed || mine != round { return nil }
			connecting = host
			activeCancel = cancel
			if let h = held[host] { return h }
			let h = HeldRemote(
				remote: remote,
				host: host,
				on: Follow(self, host),
				retry: retryEvery,
				batch: batch,
				paired: { [weak self] in self?.paired(host) },
				onDead: { [weak self] dead in self?.onSessionDead(host, dead) }
			)
			held[host] = h
			return h
		}
		guard let h else { return }
		defer {
			let woke = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
				if activeCancel === cancel {
					activeCancel = nil
					connecting = nil
					if replacing === stale { replacing = nil }
					return takeWaitersLocked()
				}
				return []
			}
			wakeWaiters(woke)
		}
		do {
			let s = try await h.ensure(stale: stale, cancel: cancel, fast: tries == 0)
			lock.withLock {
				guard !closed, round == mine else { return }
				if paused { s.native?.setPaused(true) }
				if replacing === stale { replacing = nil }
				finals.remove(host)
				show(mine, Self.ready(s), host)
			}
		} catch {
			if cancel.isCancelled { return }
			fault(host, mine, error, tries: tries, quiet: quiet)
		}
	}

	/**
	 * The page is told what went wrong. A paired computer is tried again after a trouble that may
	 * pass (it sleeps, the network, the meeting service's limits), with a wait that doubles from
	 * `retry` up to thirty times it, until it is reached, the owner does something else, or a trouble
	 * only the owner can fix comes (the computer no longer knows the phone, another key): that one
	 * is final. When reconnecting quietly from a ready page, the first `QUIET_TRIES` passing failures
	 * keep the page in its conversations instead of flashing the gate (as web/src/host.ts does); while
	 * paused in the background, passing troubles wait for `check()` on return. A user@host machine
	 * waits for the owner or the app's return to the front, as before.
	 */
	private func fault(_ host: String, _ mine: Int, _ e: Error, tries: Int, quiet: Bool) {
		let paired = host.hasPrefix(PAIRED)
		let passing = (e as? RemoteError)?.passing == true
		let finalSecurity = (e as? RemoteError)?.hostKey != nil || !passing
		let retry = lock.withLock {
			guard !closed, round == mine else { return false }
			if paired {
				if passing { finals.remove(host) } else { finals.insert(host) }
			}
			if paused && current["status"] as? String == "ready" && !finalSecurity { return false }
			let keepQuiet = quiet && passing && current["status"] as? String == "ready" && tries + 1 < Self.QUIET_TRIES
			if !keepQuiet { show(mine, failure(host, e), host) }
			return passing
		}
		guard retry else { return }
		let wait = min(retryEvery * (1 << min(tries, 5)), retryEvery * 30)
		Task.detached { [weak self] in
			try? await Task.sleep(for: wait)
			guard let self, self.lock.withLock({ mine == self.round && !self.closed && !self.paused && self.shown == host }) else { return }
			await self.connect(host, mine, tries: tries + 1, quiet: quiet)
		}
	}

	/**
	 * Pairs with the computer a pairing link names (either form `pairLink` reads: an https service
	 * only), as the phone called `name` ("Pine on iPhone 17 Pro"). Only one pairing at a time. The
	 * page is told, in the web client's words (web/src/host.ts `pairWith`): `starting` with
	 * `pairing: {name}`, then `pairing: {code, name}` once the computer shows the four digits; on the
	 * owner's yes the computer is kept as `paired:<machine id>` with the link's service and the name
	 * it gave, made the machine in use, and connected to (`starting` with its `host`, then `ready`);
	 * otherwise `error` without a `host`, and nothing kept. Throws for a link it cannot read.
	 */
	public func pair(_ value: String, name: String) throws {
		guard let link = pairLink(value) else { throw RemoteError("ssh", "That is not a pairing link this phone can read. Open Pine on your computer and add this device again.") }
		try begin(id: link.id, service: link.service, name: name, nearby: false) { phone, on in self.remote.pair(link, name: phone, on: on) }
	}

	/**
	 * Pairs with a computer found on the network (`nearbyComputer`), without a code: as `pair`, as
	 * user `nearby.<nonce>`. `id` is the machine id it announced, `service` its meeting service, an
	 * https origin as `nearbyComputer` writes it, `nonce` the nonce of its announcement; anything
	 * else, or a pairing under way, is refused here. On a yes the service kept is the one the computer
	 * named on the pairing channel, which the pairing checked to be the announced one
	 * (`PairWords.nearbyService`).
	 * The page is told the computer's name with the four digits (`pairing.computer`), and a request
	 * the computer did not let in as an error in `PairWords.notLetIn`.
	 */
	public func pairNearby(id: String, service: String, nonce: String, name: String) throws {
		guard pairedFingerprint(id) != nil, httpsOrigin(service)?.origin == service, nearbyNonce(nonce) else { throw RemoteError("ssh", PairWords.notNearby) }
		let computer = NearbyComputer(id: id, service: service, nonce: nonce)
		try begin(id: id, service: service, name: name, nearby: true) { phone, on in self.remote.pairNearby(computer, name: phone, on: on) }
	}

	/** Starts a pairing with the computer `id` reached through `service`; `start` begins it at the remote. */
	private func begin(id: String, service: String, name: String, nearby: Bool, _ start: (String, @escaping @Sendable (PairingState) -> Void) -> Pairing) throws {
		let phone = cleanName(name).isEmpty ? deviceName(nil) : cleanName(name)
		let host = PAIRED + id
		let (mine, pairing) = try lock.withLock { () throws -> (Int, Pairing) in
			if closed { throw RemoteError("failed", "The app is closing.") }
			if pairingNow != nil { throw RemoteError("ssh", "A pairing is open already: cancel it first.") }
			round += 1
			let mine = round
			let pairing = start(phone) { [weak self] state in
				guard case let .pairing(code, computer) = state else { return }
				var shown = ["code": code, "name": phone]
				if let computer { shown["computer"] = computer }
				self?.show(mine, ["status": "starting", "pairing": shown], nil)
			}
			pairingNow = pairing
			show(mine, ["status": "starting", "pairing": ["name": phone]], nil)
			return (mine, pairing)
		}
		Task.detached { [weak self] in
			let end = await pairing.result()
			guard let self else { return }
			self.lock.withLock {
				guard self.pairingNow === pairing else { return }
				self.pairingNow = nil
				guard mine == self.round, let end else { return }
				let fail = { (message: String) in self.show(mine, ["status": "error", "kind": "ssh", "message": message], nil) }
				guard case let .allowed(computer) = end else { return fail(PairWords.of(end, nearby: nearby) ?? PairWords.expired) }
				do {
					try self.addPaired(id: id, service: service, name: computer == YOUR_COMPUTER ? nil : computer)
					self.finals.remove(host)
					try self.use(host)
				} catch {
					fail("There are \(MAX_HOSTS) machines already: forget one first, then add this device again at your computer.")
				}
			}
		}
	}

	/**
	 * Ends the pairing under way, if any: nothing is kept, and the page is told the machine in use
	 * again (or that there is none), as before the pairing.
	 */
	public func cancelPairing() {
		guard lock.withLock({ pairingNow != nil }) else { return }
		start(inUse)
	}

	/**
	 * The page is told `next`, when it is still what the latest connection is about, and whether the
	 * shown machine's events flow when that changed: a held machine's stream may have been up all along.
	 */
	private func show(_ mine: Int, _ next: [String: Any], _ host: String?) {
		let woke = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
			if mine != round || closed { return [] }
			let switched = shown != host
			let was = up
			up = next["status"] as? String == "ready" && host.flatMap { streams[$0] } == true
			shown = host
			current = next
			let list = takeWaitersLocked()
			// Told under the lock, so that the page hears the states in the order they were decided.
			page.service(next)
			if switched || up != was { page.connection(up) }
			return list
		}
		wakeWaiters(woke)
	}

	/** A held machine's events reach the page only while it is the one shown. */
	fileprivate func batch(_ host: String, _ events: [Any]) {
		lock.withLock { if !closed && shown == host { page.events(events) } }
	}

	fileprivate func stream(_ host: String, _ isUp: Bool) {
		lock.withLock {
			if closed || held[host] == nil { return }
			streams[host] = isUp
			if shown != host { return }
			up = isUp
			page.connection(isUp)
		}
	}

	/** A held session died while open: route foreground reconnect through the single cancellable connect actor. */
	private func onSessionDead(_ host: String, _ dead: RemoteService) {
		let action = lock.withLock { () -> (HeldRemote?, (Int, Bool)?) in
			guard !closed, let h = held[host], h.service === dead else { return (nil, nil) }
			if paused || shown != host {
				return (h, nil)
			}
			if connecting == host { return (nil, nil) }
			let wasReady = current["status"] as? String == "ready"
			round += 1
			let mine = round
			replacing = dead
			if wasReady {
				streams[host] = false
				let wasUp = up
				up = false
				if wasUp { page.connection(false) }
			}
			return (nil, (mine, wasReady))
		}
		if let dropHeld = action.0 {
			Task.detached { await dropHeld.drop(dead) }
			return
		}
		guard let (mine, wasReady) = action.1 else { return }
		Task.detached { [weak self] in
			await self?.connect(host, mine, tries: 0, quiet: wasReady, stale: dead)
		}
	}

	private func failure(_ host: String, _ e: Error) -> [String: Any] {
		var out: [String: Any] = ["status": "error", "host": host]
		switch e {
		case let e as RemoteError:
			if let key = e.hostKey, host.hasPrefix(PAIRED) {
				// A paired computer's key is its machine id: another one is refused for good, in the core's words.
				out["kind"] = "ssh"
				out["fingerprint"] = key.fingerprint
				out["changed"] = true
				out["message"] = e.message
			} else if let key = e.hostKey {
				if !key.changed { unknown[host] = key }
				out["kind"] = "ssh"
				out["fingerprint"] = key.fingerprint
				out["changed"] = key.changed
				out["message"] = key.changed
					? "The host key of \(host) changed: it is now \(key.fingerprint), not the one this phone confirmed. Not connecting, since another machine may stand in for it. If that machine was reinstalled, forget it in the list of machines, add it again and confirm its new key."
					: "This phone does not know \(host) yet. Its host key's fingerprint is \(key.fingerprint). If that is what the machine shows (ssh-keygen -lf on its /etc/ssh/ssh_host_*_key.pub), press Trust this key to connect."
			} else {
				out["kind"] = e.kind
				out["message"] = e.message
				if e.passing { out["passing"] = true }
			}
		default:
			out["kind"] = "failed"
			out["message"] = String(describing: e)
		}
		return out
	}

	private func nobody() -> [String: Any] {
		[
			"status": "error",
			"kind": "ssh",
			"message": hosts.isEmpty
				? "Pair this phone with your computer: in the Pine app there, go to Settings > Pair, press Pair > Phone or browser, and scan the code on this phone. Or add a machine as you would write it after ssh (user@host, or user@host:port), with this phone's key in ~/.ssh/authorized_keys there."
				: "Choose the machine whose pine this phone is to use.",
		]
	}

	/** Lets go of every machine: a pine the app started there stops. */
	public func close() async {
		let (all, pairing, prevCancel, waiters) = lock.withLock { () -> ([HeldRemote], Pairing?, ConnectCancel?, [CheckedContinuation<Void, Never>]) in
			closed = true
			up = false
			shown = nil
			let (cancelled, woke) = cancelInFlightLocked()
			defer {
				held.removeAll()
				pairingNow = nil
			}
			return (Array(held.values), pairingNow, cancelled, woke)
		}
		wakeWaiters(waiters)
		prevCancel?.cancel()
		pairing?.cancel()
		for h in all { await h.stop() }
	}

	private static let HOSTS = "hosts"
	private static let USE = "use"
	private static let PREFS = "prefs"
	/** What is kept beside each paired computer of the list, by machine: `{service, name}`, the same key as on Android. */
	private static let PAIRED_ENTRIES = "paired"
	/** Failed attempts to connect again before a ready page is told what is wrong (as web/src/host.ts's QUIET_TRIES). */
	private static let QUIET_TRIES = 3
	/** Resume/network-change liveness probe budget. */
	private static let RESUME_PROBE: Duration = .milliseconds(2500)
	/** How long a control-API call waits for an in-flight quiet reconnect before failing. */
	private static let RECONNECT_CALL_WAIT: Duration = .seconds(6)

	private static func text(_ value: Any) -> String {
		String(decoding: try! JSONSerialization.data(withJSONObject: value, options: [.withoutEscapingSlashes]), as: UTF8.self)
	}

	private static func starting(_ host: String) -> [String: Any] { ["status": "starting", "host": host] }

	private static func ready(_ s: RemoteService) -> [String: Any] {
		var out: [String: Any] = ["status": "ready", "mode": "on \(s.label)", "started": s.started, "home": "\(s.label):\(s.home)", "from": s.paired ? "paired \(s.label)" : "ssh \(s.host)","host": s.host, "label": s.label]
		if let v = s.version { out["version"] = v }
		return out
	}
}

/** A held machine's events, handed to the Pines that holds it. */
private final class Follow: EventHandlers, @unchecked Sendable {
	private weak var pines: Pines?
	private let host: String

	init(_ pines: Pines, _ host: String) {
		self.pines = pines
		self.host = host
	}

	func batch(_ events: [Any]) { pines?.batch(host, events) }
	func connection(_ up: Bool) { pines?.stream(host, up) }
}
