// The way to a paired computer: two WebRTC data channels (`pine-control` + `pine-bulk`), through
// the computer's meeting service, as the web client opens them (web/src/peer.ts). The phone joins
// the meeting under the computer's machine id, makes the offer and the two channels, and the two
// exchange the offer, the answer and their candidates as the service's signal messages; once both
// channels are open the meeting is left. The channels then carry `pine-access-v2` (NativeAccess.kt),
// end to end, checked against the machine id's Ed25519 host key. The WebRTC library below is handed
// in (WebRtc.kt): Google's libwebrtc in the Android app, libdatachannel in the tests.
package pine.mobile.core

import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.URI
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.concurrent.thread

/** Native access control channel (auth, pairing, heartbeat, RPC headers/small responses, events). */
const val CONTROL_LABEL = "pine-control"
/** Native access bulk channel (large API payloads, uploads, media, downloads). */
const val BULK_LABEL = "pine-bulk"

/** Writes are cut to this: the size every data channel carries without trouble. */
const val PIECE = 16 * 1024

/** A writer waits while more than this waits in the channel, and goes on once it fell to `LOW`. */
const val HIGH = 128 * 1024
const val LOW = 32 * 1024

/** Cooperative cancellation token for in-flight connection attempts (pause, network switch, host switch, retry). */
class ConnectCancel {
	private val lock = Any()
	@Volatile
	var isCancelled: Boolean = false
		private set
	private val hooks = mutableListOf<() -> Unit>()

	fun onCancel(fn: () -> Unit) {
		val fireNow = synchronized(lock) {
			if (isCancelled) true else {
				hooks.add(fn)
				false
			}
		}
		if (fireNow) runCatching { fn() }
	}

	fun cancel() {
		val list = synchronized(lock) {
			if (isCancelled) return
			isCancelled = true
			hooks.toList().also { hooks.clear() }
		}
		list.forEach { runCatching { it() } }
	}
}

/**
 * Why the way to a paired computer could not be opened: the meeting service could not be reached
 * ("unreachable"), no computer waits under its id ("absent"), no connection was made in time or the
 * meeting ended first ("no-path"), or the service is over its limits ("limits"). The words are
 * `PairedWords.peer`'s.
 */
class PeerClosed(val reason: String) : Exception(reason)

/** "your computer": a paired computer that gave no name. */
const val YOUR_COMPUTER = "your computer"

/**
 * What the owner is told about a paired computer, in the web client's words (`peerTrouble`,
 * `notKnown` and the paired host-key sentence of web/src/host.ts) with "this phone" for "this
 * browser", word for word as the iOS core says them (PairedWords in PeerRemote.swift). `label` is
 * the name the computer gave when it was paired, or "your computer".
 */
class PairedWords(val label: String) {
	private val atStart = if (label == YOUR_COMPUTER) "Your computer" else label

	/** The way to the computer could not be opened. */
	fun peer(reason: String): String = when (reason) {
		"absent" -> "$atStart does not answer: it is off, asleep, or Pine is closed. This phone keeps trying, and connects when $label is back."
		"no-path" -> "Could not connect to $label from this network right now. Check your connection; this phone keeps trying meanwhile."
		"limits" -> "The connection service is over its limits for now. Try again later; this phone keeps trying meanwhile."
		else -> "Could not connect to $label. The connection service could not be reached. Check the network, then try again."
	}

	/** The computer presented a host key that is not its machine id. */
	fun changed(was: String, seen: String) = "The host key of $label changed: it was $was, it is now $seen. Someone may stand between this phone and $label. Forget it here, then open Pine on $label and add this device again."

	/** The computer did not take the phone's key: it was removed there. */
	val notKnown: String get() = "This phone is no longer known to $label. Open Pine on $label and add this device again."

	/** The channel closed before authentication finished. */
	val cut: String get() = "Could not connect to $label. The connection to the computer closed before authentication finished."
}

/** The servers that help a connection, as the service's configuration names them (`GET /meet/config`); anything that is not a STUN or TURN address is left out. */
fun iceOf(config: JSONObject?): List<URI> {
	val ice = config?.optJSONArray("ice") ?: return emptyList()
	val url = Regex("^(stun|stuns|turn|turns):\\S+$")
	return (0 until ice.length()).flatMap { i ->
		val urls = ice.optJSONObject(i)?.opt("urls")
		val list = when (urls) {
			is String -> listOf(urls)
			is JSONArray -> (0 until urls.length()).map { urls.opt(it) as? String ?: "" }
			else -> emptyList()
		}
		if (list.isEmpty() || !list.all { url.matches(it) }) emptyList() else list.mapNotNull { runCatching { URI(it) }.getOrNull() }
	}
}

private const val OVERLAY_TYPE_PREF = 50L
private const val OVERLAY_DELAY_MS = 2_500L
private val HOST_CANDIDATE = Regex("^((?:a=)?candidate:\\S+\\s+\\d+\\s+\\S+\\s+)(\\d+)(\\s+(\\S+)\\s+\\d+\\s+typ\\s+host(?:\\s|$).*)$", RegexOption.IGNORE_CASE)
private val SDP_CANDIDATE_LINE = Regex("^a=candidate:[^\\r\\n]+", setOf(RegexOption.MULTILINE, RegexOption.IGNORE_CASE))
private val IPV4_ADDR = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.\\d{1,3}\\.\\d{1,3}$")

/**
 * Tailscale/CGNAT overlay addresses (`100.64.0.0/10` and `fd7a:115c:a1e0::/48`) are virtual VPN
 * interfaces advertised by ICE as `typ host`, outranking direct WAN `typ srflx` candidates and
 * causing ICE to prune working direct Wi-Fi/WAN pairs.
 */
internal fun isOverlayAddress(address: String): Boolean {
	val a = address.lowercase().removePrefix("::ffff:")
	val v4 = IPV4_ADDR.matchEntire(a)
	if (v4 != null) {
		val x = v4.groupValues[1].toIntOrNull() ?: return false
		val y = v4.groupValues[2].toIntOrNull() ?: return false
		return x == 100 && y in 64..127
	}
	return a.startsWith("fd7a:115c:a1e0:")
}

internal fun isOverlayHostCandidate(candidate: String): Boolean {
	val m = HOST_CANDIDATE.matchEntire(candidate) ?: return false
	return isOverlayAddress(m.groupValues[4])
}

/** Lower the RFC 8445 priority of an overlay `typ host` ICE candidate below `srflx` (100) and above `relay` (0). */
internal fun deprioritizeOverlayCandidate(candidate: String): String {
	val m = HOST_CANDIDATE.matchEntire(candidate) ?: return candidate
	val priority = m.groupValues[2].toLongOrNull() ?: return candidate
	if (priority < 0 || priority > 0xFFFFFFFFL) return candidate
	if (!isOverlayAddress(m.groupValues[4])) return candidate
	if ((priority ushr 24) <= OVERLAY_TYPE_PREF) return candidate
	val lowered = (OVERLAY_TYPE_PREF shl 24) or (priority and 0x00FFFFFFL)
	return "${m.groupValues[1]}$lowered${m.groupValues[3]}"
}

/** Apply `deprioritizeOverlayCandidate` to any `a=candidate:` lines embedded in an SDP payload. */
internal fun deprioritizeOverlaySdp(sdp: String): String =
	SDP_CANDIDATE_LINE.replace(sdp) { deprioritizeOverlayCandidate(it.value) }

/** The meeting's close codes (web/relay/src/meet.ts `CLOSE`) that say why a meeting ended. */
private fun whyClosed(code: Int): PeerClosed = PeerClosed(
	when (code) {
		4404 -> "absent"
		4429 -> "limits"
		// 4408 (the session ran out of time), or the computer or the service ended it: no way this time.
		else -> "no-path"
	},
)

/**
 * Where a meeting service answers: an https origin, and nothing else, the loopback included. Null
 * for anything else: the phone connects to nothing else. (The tests reach the access host's helper,
 * which answers on http on the loopback, through `route` of `Remote`, which only a test hands in.)
 */
fun meetingService(service: String): String? = httpsOrigin(service)?.first?.takeIf { it == service }

/**
 * Two open native WebRTC channels (`pine-control` byte stream + `pine-bulk` framed channel).
 * Control messages arrive in `controlInput` in order; bulk messages are delivered via `onBulkMessage`
 * (buffering any frames that arrived before a handler was registered).
 */
class NativeChannelPair internal constructor(
	private val channel: NativePeerChannel,
) : AutoCloseable {
	private val controlLock = Object()
	private val bulkLock = Object()
	private val controlArrived = LinkedBlockingQueue<ByteArray>()
	private val bulkPending = mutableListOf<ByteArray>()
	@Volatile
	private var bulkHandler: ((ByteArray) -> Unit)? = null
	@Volatile
	private var ended = false
	private var closing = false

	internal val controlOpened = CompletableFuture<Unit>()
	internal val bulkOpened = CompletableFuture<Unit>()
	internal val bothOpened: CompletableFuture<Unit> = CompletableFuture.allOf(controlOpened, bulkOpened).thenApply { }

	internal fun onControlOpen() {
		controlOpened.complete(Unit)
	}

	internal fun onBulkOpen() {
		bulkOpened.complete(Unit)
	}

	internal fun onControlMessage(bytes: ByteArray) {
		if (!ended) controlArrived.add(bytes)
	}

	internal fun onBulkMessage(bytes: ByteArray) {
		if (ended) return
		val h = synchronized(bulkLock) {
			val fn = bulkHandler
			if (fn == null) {
				bulkPending.add(bytes)
				null
			} else fn
		}
		h?.invoke(bytes)
	}

	fun setBulkHandler(fn: (ByteArray) -> Unit) {
		val queued = synchronized(bulkLock) {
			bulkHandler = fn
			bulkPending.toList().also { bulkPending.clear() }
		}
		queued.forEach { if (!ended) fn(it) }
	}

	internal fun onControlDrained() {
		synchronized(controlLock) { controlLock.notifyAll() }
	}

	internal fun onBulkDrained() {
		synchronized(bulkLock) { bulkLock.notifyAll() }
	}

	internal fun answer(sdp: String) = channel.answer(sdp)
	internal fun candidate(candidate: String, mid: String) = channel.candidate(candidate, mid)

	val isOpen: Boolean get() = !ended

	/** How many bytes wait in `pine-control` to be sent. */
	internal fun controlBuffered(): Long = if (ended) 0 else runCatching { channel.controlBuffered() }.getOrDefault(0)

	internal fun markEnded() {
		if (ended) return
		ended = true
		controlArrived.add(END)
		synchronized(controlLock) { controlLock.notifyAll() }
		synchronized(bulkLock) {
			bulkPending.clear()
			bulkLock.notifyAll()
		}
	}

	val controlInput: InputStream = object : InputStream() {
		private var piece: ByteArray = ByteArray(0)
		private var at = 0

		override fun read(): Int {
			val one = ByteArray(1)
			return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
		}

		override fun read(b: ByteArray, off: Int, len: Int): Int {
			if (len == 0) return 0
			while (at >= piece.size) {
				val next = controlArrived.take()
				if (next === END) {
					controlArrived.add(END)
					return -1
				}
				piece = next
				at = 0
			}
			val n = minOf(len, piece.size - at)
			System.arraycopy(piece, at, b, off, n)
			at += n
			return n
		}

		override fun close() = this@NativeChannelPair.close()
	}

	val controlOutput: OutputStream = object : OutputStream() {
		override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)

		override fun write(b: ByteArray, off: Int, len: Int) = synchronized(this) {
			var at = off
			while (at < off + len) {
				synchronized(controlLock) {
					while (!ended && runCatching { channel.controlBuffered() }.getOrDefault(0L) > HIGH) controlLock.wait(50)
				}
				if (ended) throw IOException("The connection to the computer is closed.")
				val n = minOf(PIECE, off + len - at)
				try {
					channel.sendControl(b, at, n)
				} catch (e: Exception) {
					markEnded()
					throw IOException("The connection to the computer is closed.", e)
				}
				at += n
			}
		}

		override fun close() = this@NativeChannelPair.close()
	}

	/** Sends one framed binary packet (`<= PIECE` bytes) on `pine-bulk` with bounded SCTP pacing. */
	fun sendBulkFrame(frame: ByteArray) = synchronized(bulkLock) {
		while (!ended && runCatching { channel.bulkBuffered() }.getOrDefault(0L) > HIGH) bulkLock.wait(50)
		if (ended) throw IOException("The connection to the computer is closed.")
		try {
			channel.sendBulk(frame, 0, frame.size)
		} catch (e: Exception) {
			markEnded()
			throw IOException("The connection to the computer is closed.", e)
		}
	}

	override fun close() {
		markEnded()
		synchronized(controlLock) {
			if (closing) return
			closing = true
		}
		thread(isDaemon = true, name = "pine-native-peer-close") { runCatching { channel.close() } }
	}

	private companion object {
		val END = ByteArray(0)
	}
}

/**
 * Opens the native two-channel (`pine-control` + `pine-bulk`) WebRTC peer to a paired computer.
 * Throws `PeerClosed` when there is no way to it, or when both channels do not open within `openMs`.
 */
internal fun openNativePeer(
	base: String,
	id: String,
	http: OkHttpClient,
	webrtc: WebRtc,
	openMs: Long = 20_000,
	cancel: ConnectCancel? = null,
): NativeChannelPair {
	if (cancel?.isCancelled == true) throw PeerClosed("no-path")
	val configTimeoutMs = minOf(5_000L, openMs)
	val iceFuture = CompletableFuture<List<URI>>()
	val configCall = http.newBuilder().callTimeout(configTimeoutMs, TimeUnit.MILLISECONDS).build()
		.newCall(Request.Builder().url("$base/meet/config").build())
	configCall.enqueue(object : Callback {
		override fun onFailure(call: Call, e: IOException) {
			iceFuture.complete(emptyList())
		}

		override fun onResponse(call: Call, response: Response) {
			val servers = runCatching {
				response.use { r -> if (r.isSuccessful) iceOf(JSONObject(r.body.string())) else emptyList() }
			}.getOrDefault(emptyList())
			iceFuture.complete(servers)
		}
	})

	val result = CompletableFuture<NativeChannelPair>()
	val lock = Any()
	var pair: NativeChannelPair? = null
	var relay: RelayPeerChannel? = null
	var canRelay = false
	var relaying = false
	var answered = false
	val pending = mutableListOf<Pair<String, String>>()
	var overlayDeadline = 0L
	val deferredRemote = mutableListOf<Pair<String, String>>()
	val deferredLocal = mutableListOf<Pair<String, String>>()
	var overlayTimer: java.util.Timer? = null
	var fallbackTimer: java.util.Timer? = null

	fun startRelay(webSocket: WebSocket) {
		val (prevPair, created) = synchronized(lock) {
			if (result.isDone || !canRelay || relaying) return
			relaying = true
			fallbackTimer?.cancel()
			fallbackTimer = null
			overlayTimer?.cancel()
			overlayTimer = null
			deferredLocal.clear()
			deferredRemote.clear()
			pending.clear()
			val prev = pair
			pair = null
			val r = RelayPeerChannel(
				ws = webSocket,
				expectedMachineId = id,
				onReady = { built ->
					if (!result.complete(built)) built.close()
				},
				onFail = { err ->
					result.completeExceptionally(if (err is PeerClosed) err else PeerClosed("no-path"))
				},
			)
			relay = r
			prev to r
		}
		prevPair?.close()
		if (!webSocket.send(JSONObject().put("t", "relay").toString())) {
			created.onSocketClosed()
		}
	}

	fun scheduleOverlayFlush(webSocket: WebSocket) {
		if (overlayTimer != null || result.isDone || relaying) return
		val wait = maxOf(0L, overlayDeadline - System.currentTimeMillis())
		val t = java.util.Timer("pine-overlay-ice", true)
		overlayTimer = t
		t.schedule(object : java.util.TimerTask() {
			override fun run() {
				try {
					val (peer, locals, remotes) = synchronized(lock) {
						overlayTimer = null
						if (result.isDone || relaying) return
						val l = deferredLocal.toList().also { deferredLocal.clear() }
						val r = if (answered) deferredRemote.toList().also { deferredRemote.clear() } else {
							pending.addAll(deferredRemote)
							deferredRemote.clear()
							emptyList()
						}
						Triple(pair, l, r)
					}
					locals.forEach { (c, mid) ->
						runCatching { webSocket.send(JSONObject().put("t", "signal").put("d", JSONObject().put("ice", JSONObject().put("candidate", c).put("sdpMid", mid).put("sdpMLineIndex", 0))).toString()) }
					}
					if (peer != null) remotes.forEach { (c, mid) -> runCatching { peer.candidate(c, mid) } }
				} finally {
					t.cancel()
				}
			}
		}, wait)
	}

	val join = base.replaceFirst(Regex("^http"), "ws") + "/meet/join?id=$id"
	val socket = http.newWebSocket(Request.Builder().url(join).build(), object : WebSocketListener() {
		override fun onMessage(webSocket: WebSocket, text: String) {
			val message = runCatching { JSONObject(text) }.getOrNull() ?: return
			val type = message.optString("t")
			if (type == "relay_ready") {
				val activeRelay = synchronized(lock) { if (relaying) relay else null }
				activeRelay?.onRelayReady()
				return
			}
			val signal = { d: JSONObject ->
				if (!synchronized(lock) { relaying }) {
					webSocket.send(JSONObject().put("t", "signal").put("d", d).toString())
				}
			}
			try {
				if (type == "ready") {
					val relayOk = message.optBoolean("relay", false)
					val ice = runCatching { iceFuture.get(configTimeoutMs, TimeUnit.MILLISECONDS) }.getOrDefault(emptyList())
					synchronized(lock) {
						if (pair != null || relaying || result.isDone) return
						canRelay = relayOk
						if (relayOk) {
							val wait = minOf(RELAY_FALLBACK_MS, maxOf(1_000L, openMs / 2))
							val ft = java.util.Timer("pine-relay-fallback", true)
							fallbackTimer = ft
							ft.schedule(object : java.util.TimerTask() {
								override fun run() {
									try {
										startRelay(webSocket)
									} finally {
										ft.cancel()
									}
								}
							}, wait)
						}
						overlayDeadline = System.currentTimeMillis() + OVERLAY_DELAY_MS
						lateinit var built: NativeChannelPair
						val events = object : NativePeerEvents {
							override fun description(type: String, sdp: String) {
								signal(JSONObject().put("sdp", JSONObject().put("type", type).put("sdp", deprioritizeOverlaySdp(sdp))))
							}

							override fun candidate(candidate: String, mid: String) {
								val raw = candidate.removePrefix("a=")
								val clean = deprioritizeOverlayCandidate(raw)
								if (isOverlayHostCandidate(raw) && System.currentTimeMillis() < overlayDeadline) {
									synchronized(lock) {
										if (!result.isDone && !relaying) {
											deferredLocal.add(clean to mid)
											scheduleOverlayFlush(webSocket)
										}
									}
									return
								}
								signal(JSONObject().put("ice", JSONObject().put("candidate", clean).put("sdpMid", mid).put("sdpMLineIndex", 0)))
							}

							override fun controlOpen() = built.onControlOpen()
							override fun bulkOpen() = built.onBulkOpen()
							override fun controlMessage(bytes: ByteArray) = built.onControlMessage(bytes)
							override fun bulkMessage(bytes: ByteArray) = built.onBulkMessage(bytes)
							override fun controlDrained() = built.onControlDrained()
							override fun bulkDrained() = built.onBulkDrained()

							override fun ended() {
								val fallback = synchronized(lock) { !result.isDone && canRelay && !relaying }
								if (fallback) {
									startRelay(webSocket)
								} else {
									val activeRelay = synchronized(lock) { relaying }
									if (!activeRelay && !result.isDone) result.completeExceptionally(PeerClosed("no-path"))
								}
								built.markEnded()
							}
						}
						val ch = webrtc.offerNative(ice, events)
						built = NativeChannelPair(ch)
						pair = built
						built.bothOpened.thenRun {
							val won = synchronized(lock) {
								if (relaying) return@synchronized false
								fallbackTimer?.cancel()
								fallbackTimer = null
								overlayTimer?.cancel()
								overlayTimer = null
								true
							}
							if (won && result.complete(built)) webSocket.close(1000, "Native channels open.")
							else if (!won) built.close()
						}
					}
					return
				}
				if (type != "signal") return
				val d = message.optJSONObject("d") ?: return
				synchronized(lock) {
					if (relaying) return
					val peer = pair ?: return
					val sdp = d.optJSONObject("sdp")
					val ice = d.optJSONObject("ice")
					if (sdp != null && sdp.optString("type") == "answer" && sdp.opt("sdp") is String) {
						if (answered) return
						overlayDeadline = System.currentTimeMillis() + OVERLAY_DELAY_MS
						peer.answer(deprioritizeOverlaySdp(sdp.getString("sdp")))
						answered = true
						pending.forEach { (c, mid) -> peer.candidate(c, mid) }
						pending.clear()
					} else if (ice != null && ice.optString("candidate").isNotEmpty()) {
						val raw = ice.getString("candidate")
						val candidate = deprioritizeOverlayCandidate(raw) to (ice.opt("sdpMid") as? String ?: "0")
						if (isOverlayHostCandidate(raw) && System.currentTimeMillis() < overlayDeadline) {
							deferredRemote.add(candidate)
							scheduleOverlayFlush(webSocket)
						} else if (answered) {
							peer.candidate(candidate.first, candidate.second)
						} else {
							pending.add(candidate)
						}
					}
				}
			} catch (e: Exception) {
				// Malformed signal ignored; openMs deadline bounds the attempt.
			}
		}

		override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
			val activeRelay = synchronized(lock) { if (relaying) relay else null }
			activeRelay?.onBinary(bytes.toByteArray())
		}

		override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
			val activeRelay = synchronized(lock) { if (relaying) relay else null }
			if (activeRelay != null) {
				activeRelay.onSocketClosed()
			} else {
				webSocket.close(1000, null)
				result.completeExceptionally(whyClosed(code))
			}
		}

		override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
			val activeRelay = synchronized(lock) { if (relaying) relay else null }
			activeRelay?.onSocketClosed()
		}

		override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
			val activeRelay = synchronized(lock) { if (relaying) relay else null }
			if (activeRelay != null) {
				activeRelay.onSocketClosed()
			} else {
				result.completeExceptionally(if (synchronized(lock) { pair == null && !relaying }) PeerClosed("unreachable") else PeerClosed("no-path"))
			}
		}
	})

	cancel?.onCancel {
		result.completeExceptionally(PeerClosed("no-path"))
		socket.cancel()
		synchronized(lock) {
			pair?.close()
			relay?.close()
		}
	}

	try {
		return result.get(openMs, TimeUnit.MILLISECONDS)
	} catch (e: Exception) {
		result.completeExceptionally(PeerClosed("no-path"))
		socket.cancel()
		synchronized(lock) {
			pair?.close()
			relay?.close()
		}
		throw when (e) {
			is ExecutionException -> e.cause as? Exception ?: PeerClosed("no-path")
			is TimeoutException -> PeerClosed("no-path")
			else -> PeerClosed("no-path")
		}
	} finally {
		synchronized(lock) {
			fallbackTimer?.cancel()
			fallbackTimer = null
			overlayTimer?.cancel()
			overlayTimer = null
		}
		configCall.cancel()
	}
}