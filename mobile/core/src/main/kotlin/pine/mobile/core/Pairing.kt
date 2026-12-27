// Pairing the phone with a computer by its link, as the web client pairs a browser (web/src/pairing.ts
// `askToPair`, web/src/host.ts `pairWith`) and the Pine app's access host takes it
// (src/access/pairing.ts + src/access/native.ts): the two native WebRTC data channels of Peer.kt
// (`pine-control` + `pine-bulk`), a `pine-access-v2` native pairing exchange (`hello` -> `pair` ->
// `pair_code` -> `pair_end`) where the host key is verified against the link's machine id before
// the phone offers its key, and the host signs `pair_code` with its Ed25519 key. Only a yes keeps
// anything, and that is Pines' to keep. A computer found on the network (Nearby.kt) is asked the
// same way with `mode = "nearby"` and the nonce of its announcement, which the computer lets in
// only while it keeps itself visible there. Its `pair_code` names its meeting service too: a
// codeless pairing goes no further when that is not the service it announced (ADR 0005), since that
// is the one the phone keeps.
//
// The surface, the same in the Swift core (Pairing.swift):
//   - `Remote.pair(link, name, on)` starts a pairing from a link (`pairLink`) as the phone called
//     `name` (`deviceName`) and returns a `Pairing`; `Remote.pairNearby(computer, name, on)` the
//     same without a code, for a computer found on the network (`NearbyComputer`);
//   - `Pairing.cancel()` ends it: its channels are closed, nothing more is told;
//   - `Pairing.result(ms)` waits for its end (null when it was cancelled);
//   - `on` is told `PairingState.Pairing(code, computer)` once the computer shows the four digits,
//     then exactly one of `Allowed(name)`, `Refused`, `Expired` or `Failed(message)`.
// `Pines.pair(link, name)`, `Pines.pairNearby(id, service, nonce, name)` and `Pines.cancelPairing()` are the
// same for the page, in its states (`{status: "starting", pairing: {name, code?, computer?}}`), and
// keep the computer on a yes.
package pine.mobile.core

import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** How long a pairing waits for the owner's answer at most: the computer ends it after two minutes itself. */
const val PAIR_WAIT_MS = 5 * 60_000L

/** What a pairing reports, in order: `Pairing` once the four digits are known, then one end. */
sealed interface PairingState {
	/**
	 * The computer shows the owner these four digits beside the phone's name; `computer` is the name
	 * it gave with them (cleaned; null when it gave none), which a phone that found it by its machine
	 * id alone has no other way to show.
	 */
	data class Pairing(val code: String, val computer: String? = null) : PairingState

	/** The owner allowed the phone; `name` is the computer's, cleaned, or "your computer". */
	data class Allowed(val name: String) : PairingState

	/** The owner refused the phone. */
	data object Refused : PairingState

	/** No answer in time, a code that is wrong or was used, or a session that closed without an answer. */
	data object Expired : PairingState

	/** The computer could not be reached to pair with, or another one answered: `message` says what to do. */
	data class Failed(val message: String) : PairingState
}

/** The words of a pairing that did not go through: the web client's, "this browser" said "this phone", as the iOS core says them. */
object PairWords {
	const val REFUSED = "Your computer refused this phone: nothing was kept. To pair it after all, open Pine on your computer and add this device again."
	const val EXPIRED = "This pairing link has expired or was used already. Open Pine on your computer and add this device again."
	const val IMPOSTOR = "The computer that answered is not the one this pairing link names: nothing was trusted. Open Pine on your computer and add this device again."
	const val CUT = "Could not reach your computer to pair with it. The connection to the computer closed before pairing finished."
	const val NOT_A_LINK = "That is not a pairing link this phone can read. Open Pine on your computer and add this device again."
	const val BUSY = "A pairing is open already: cancel it first."
	/** A codeless request the computer did not let in: not visible, busy with another request, or pausing after a refusal. */
	const val NOT_LET_IN = "Your computer did not take the request: it may be busy with another one, or no longer visible on this network. Try again in a moment, or pair with the code from Pine > Add a device."
	/** A codeless request that got no answer in time, or whose session closed without one. */
	const val NEARBY_EXPIRED = "Your computer did not answer in time: nothing was kept. Try again, or pair with the code from Pine > Add a device."
	/** A computer found on the network whose host key is not the machine id it announced. */
	const val NEARBY_IMPOSTOR = "The computer that answered is not the one found on this network: nothing was trusted. Pair with the code from Pine > Add a device instead."
	/** A computer found on the network whose pairing names another meeting service than its announcement. */
	const val NEARBY_SERVICE = "The computer found on this network names another meeting service than its announcement: nothing was kept. Pair with the code from Pine > Add a device instead."
	/** What was found on the network is not a computer this phone can pair with. */
	const val NOT_NEARBY = "That is not a computer this phone can pair with. Look again, or pair with the code from Pine > Add a device."
	/** After the owner's yes, when the list has no room for the computer. */
	const val FULL = "There are $MAX_HOSTS machines already: forget one first, then add this device again at your computer."

	/**
	 * While pairing, only a channel that closed before `hello` arrived is tried again, once: the
	 * link is for one use and two minutes, so none of these troubles is.
	 */
	fun trouble(reason: String): String = when (reason) {
		"absent" -> "Your computer does not answer: it is off, asleep, or Pine is closed. Open Pine on your computer and add this device again."
		"no-path" -> "Your computer is there, but no direct connection could be made from this network. Try another network (another Wi-Fi, or your phone's data), then add this device again at your computer."
		"limits" -> "The meeting service is over its limits for now. Try again later: add this device again at your computer."
		else -> "Could not reach your computer to pair with it. The meeting service could not be reached. Check the network, then add this device again at your computer."
	}

	/** What the page is told for an end that is not a yes; null for a yes. `nearby`: a codeless pairing, which had no link. */
	fun of(end: PairingState, nearby: Boolean = false): String? = when (end) {
		is PairingState.Pairing, is PairingState.Allowed -> null
		PairingState.Refused -> REFUSED
		PairingState.Expired -> if (nearby) NEARBY_EXPIRED else EXPIRED
		is PairingState.Failed -> end.message
	}
}

/**
 * Whom a pairing asks and how: the computer's machine id, the native pairing mode (`"code"` for a
 * link, `"nearby"` for a computer found on the network), its secret (pairing code or Bonjour
 * nonce), and the meeting service it was found with.
 */
internal data class PairAs(val id: String, val mode: String, val secret: String, val service: String) {
	val nearby: Boolean get() = mode == "nearby"
}

internal val PairLink.asked: PairAs get() = PairAs(id, "code", code, service)
internal val NearbyComputer.asked: PairAs get() = PairAs(id, "nearby", nonce, service)

/** One pairing under way: `cancel()` ends it, `result()` waits for its end (null when it was cancelled). */
class Pairing internal constructor() {
	private val lock = Any()
	private var cancelled = false
	private val held = mutableListOf<AutoCloseable>()
	private val done = CompletableFuture<PairingState?>()

	/** Ends the pairing: its channels are closed, and nothing more is told. */
	fun cancel() {
		val closing = synchronized(lock) {
			cancelled = true
			held.toList().also { held.clear() }
		}
		closing.forEach { runCatching { it.close() } }
		done.complete(null)
	}

	/** The end it came to, within `ms`; null when it was cancelled (or has not ended by then). */
	fun result(ms: Long = PAIR_WAIT_MS + 30_000): PairingState? = runCatching { done.get(ms, TimeUnit.MILLISECONDS) }.getOrNull()

	internal val isCancelled: Boolean get() = synchronized(lock) { cancelled }

	/** Keeps what `cancel()` closes; false when it was cancelled meanwhile (it is closed at once then). */
	internal fun hold(thing: AutoCloseable): Boolean {
		synchronized(lock) {
			if (!cancelled) {
				held.add(thing)
				return true
			}
		}
		runCatching { thing.close() }
		return false
	}

	internal fun finish(end: PairingState) {
		val closing = synchronized(lock) { held.toList().also { held.clear() } }
		closing.forEach { runCatching { it.close() } }
		done.complete(if (isCancelled) null else end)
	}
}

/**
 * Starts a native pairing on a thread of its own: `open` opens the `pine-control` / `pine-bulk`
 * channels to the computer. `on` hears nothing once the pairing was cancelled.
 */
internal fun startPairing(link: PairLink, name: String, on: (PairingState) -> Unit, key: DeviceKey, open: () -> NativeChannelPair): Pairing =
	startPairing(link.asked, name, on, key, open)

internal fun startPairing(link: PairAs, name: String, on: (PairingState) -> Unit, key: DeviceKey, open: () -> NativeChannelPair): Pairing {
	val pairing = Pairing()
	val tell = { state: PairingState -> if (!pairing.isCancelled) on(state) }
	thread(isDaemon = true, name = "pine-pairing") {
		val end = try {
			pairingEnd(link, name, pairing, key, open, tell)
		} catch (e: Exception) {
			if (pairing.isCancelled) PairingState.Expired else PairingState.Failed(PairWords.CUT)
		}
		try {
			tell(end)
		} finally {
			pairing.finish(end)
		}
	}
	return pairing
}

private fun pairingEnd(link: PairAs, name: String, pairing: Pairing, key: DeviceKey, open: () -> NativeChannelPair, tell: (PairingState) -> Unit): PairingState {
	if (pairedFingerprint(link.id) == null) return PairingState.Failed(if (link.nearby) PairWords.NEARBY_IMPOSTOR else PairWords.IMPOSTOR)
	// A channel that closed before `hello` arrived never sent `pair` (the computer can let go of a
	// channel that is slow to reach it): one more is tried, as the web client and the iOS core do.
	val first = attempt(link, name, pairing, key, open, tell)
	if (first != null) return first
	if (pairing.isCancelled) return PairingState.Expired
	return attempt(link, name, pairing, key, open, tell) ?: PairingState.Failed(PairWords.CUT)
}

/** One native channel pair and one pairing exchange over it; null when it closed before `hello` arrived. */
private fun attempt(link: PairAs, name: String, pairing: Pairing, key: DeviceKey, open: () -> NativeChannelPair, tell: (PairingState) -> Unit): PairingState? {
	val pair = try {
		open()
	} catch (e: PeerClosed) {
		return PairingState.Failed(PairWords.trouble(e.reason))
	} catch (e: RemoteError) {
		return PairingState.Failed(e.message ?: PairWords.CUT)
	}
	if (!pairing.hold(pair)) return PairingState.Expired
	return when (val result = pairNative(
		pair = pair,
		machineId = link.id,
		mode = link.mode,
		secret = link.secret,
		name = name,
		key = key,
		expectedService = if (link.nearby) link.service else null,
		onCode = { code, computer -> tell(PairingState.Pairing(code, computer)) },
	)) {
		is NativePairResult.Allowed -> PairingState.Allowed(result.name)
		NativePairResult.Refused -> PairingState.Refused
		NativePairResult.Expired -> PairingState.Expired
		NativePairResult.NotLetIn -> PairingState.Failed(PairWords.NOT_LET_IN)
		NativePairResult.Impostor -> PairingState.Failed(if (link.nearby) PairWords.NEARBY_IMPOSTOR else PairWords.IMPOSTOR)
		NativePairResult.WrongService -> PairingState.Failed(PairWords.NEARBY_SERVICE)
		is NativePairResult.Closed -> if (result.beforeHello) null else PairingState.Failed(PairWords.CUT)
	}
}
