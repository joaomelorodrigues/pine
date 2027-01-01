// Native two-channel WebRTC access client (`pine-access-v2`, ADR 0014).
// Runs directly over `pine-control` (auth, heartbeat, RPC headers/small replies, event push) and
// `pine-bulk` (large API payloads, uploads, media, downloads) with zero SSH framing on WebRTC and
// zero daemon bearer token on the wire.
package pine.mobile.core

import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantLock
import java.util.zip.GZIPInputStream
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

private const val NATIVE_VERSION = 2
private const val MAX_CONTROL_FRAME = 256 * 1024
private const val INLINE_LIMIT = 48 * 1024
private const val BULK_HEADER_BYTES = 5
private const val BULK_CHUNK_MAX = 1024
private const val BULK_DATA = 0
private const val BULK_END = 1
private const val BULK_ERROR = 2
private const val BULK_INITIAL_CREDIT = 32 * 1024
private const val BULK_ACK_STEP = 16 * 1024
private const val PING_INTERVAL_MS = 5_000L
private const val PING_TIMEOUT_MS = 5_000L
private const val PING_MAX_MISSES = 3
private const val MAX_API_BYTES = 64 * 1024 * 1024

private val PAIR_DIGITS = Regex("^[0-9]{4}$")

/** Parses a 51-byte RFC 8709 `ssh-ed25519` public key blob into its 32-byte raw public key. */
internal fun parseEd25519Blob(blob: ByteArray): ByteArray? {
	if (blob.size != 51) return null
	val bb = ByteBuffer.wrap(blob).order(ByteOrder.BIG_ENDIAN)
	if (bb.int != 11) return null
	val algo = ByteArray(11)
	bb.get(algo)
	if (String(algo, Charsets.ISO_8859_1) != "ssh-ed25519") return null
	if (bb.int != 32) return null
	return ByteArray(32).also { bb.get(it) }
}

/** Verifies a 64-byte raw Ed25519 signature against a 51-byte `ssh-ed25519` public key blob. */
internal fun verifyEd25519Blob(blob: ByteArray, data: ByteArray, sig: ByteArray): Boolean {
	val raw = parseEd25519Blob(blob) ?: return false
	if (sig.size != 64) return false
	return runCatching {
		val verifier = Ed25519Signer()
		verifier.init(false, Ed25519PublicKeyParameters(raw, 0))
		verifier.update(data, 0, data.size)
		verifier.verifySignature(sig)
	}.getOrDefault(false)
}

internal fun blobKeyId(blob: ByteArray): String =
	Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(blob))

private fun clientTranscript(machineId: String, clientId: String, clientNonce: String, hostNonce: String): ByteArray =
	"pine-access-v2\nclient\n$machineId\n$clientId\n$clientNonce\n$hostNonce".toByteArray(Charsets.UTF_8)

private fun hostTranscript(machineId: String, clientId: String, hostNonce: String, clientNonce: String): ByteArray =
	"pine-access-v2\nhost\n$machineId\n$clientId\n$hostNonce\n$clientNonce".toByteArray(Charsets.UTF_8)

private fun pairTranscript(
	machineId: String,
	clientId: String,
	mode: String,
	secret: String,
	clientNonce: String,
	hostNonce: String,
): ByteArray =
	"pine-access-v2\npair\n$machineId\n$clientId\n$mode\n$secret\n$clientNonce\n$hostNonce".toByteArray(Charsets.UTF_8)

private fun hostPairTranscript(machineId: String, clientId: String, hostNonce: String, clientNonce: String): ByteArray =
	"pine-access-v2\npair-host\n$machineId\n$clientId\n$hostNonce\n$clientNonce".toByteArray(Charsets.UTF_8)

private fun readControlFrame(input: DataInputStream): JSONObject {
	val len = input.readInt()
	if (len <= 0 || len > MAX_CONTROL_FRAME) throw IOException("Invalid control frame length: $len")
	val bytes = ByteArray(len)
	input.readFully(bytes)
	return try {
		JSONObject(String(bytes, Charsets.UTF_8))
	} catch (e: Exception) {
		throw IOException("Invalid control JSON", e)
	}
}

private fun encodeControlFrame(msg: JSONObject): ByteArray {
	val payload = msg.toString().toByteArray(Charsets.UTF_8)
	if (payload.isEmpty() || payload.size > MAX_CONTROL_FRAME) {
		throw IOException("Control frame out of bounds (${payload.size} bytes)")
	}
	return ByteBuffer.allocate(4 + payload.size).order(ByteOrder.BIG_ENDIAN).putInt(payload.size).put(payload).array()
}

private fun encodeBulkFrame(streamId: Int, flags: Int, payload: ByteArray, offset: Int, length: Int): ByteArray {
	val out = ByteArray(BULK_HEADER_BYTES + length)
	ByteBuffer.wrap(out).order(ByteOrder.BIG_ENDIAN).putInt(streamId).put(flags.toByte())
	if (length > 0) System.arraycopy(payload, offset, out, BULK_HEADER_BYTES, length)
	return out
}

private fun jsonValue(value: Any?): Any? = when (value) {
	null, JSONObject.NULL -> JSONObject.NULL
	is JSONObject, is JSONArray, is String, is Number, is Boolean -> value
	else -> value.toString()
}

private data class HostHello(val hostBlob: ByteArray, val hostNonce: String, val keyId: String)

private fun parseHostHello(hello: JSONObject): HostHello? {
	if (hello.optString("t") != "hello" || hello.optInt("v", 0) != NATIVE_VERSION) return null
	val hostKeyB64 = hello.optString("key")
	val hostNonce = hello.optString("nonce")
	if (hostKeyB64.isEmpty() || hostNonce.isEmpty()) return null
	val hostBlob = runCatching { Base64.getDecoder().decode(hostKeyB64) }.getOrNull() ?: return null
	if (parseEd25519Blob(hostBlob) == null) return null
	return HostHello(hostBlob, hostNonce, blobKeyId(hostBlob))
}

private fun parseHeaders(obj: JSONObject?): Map<String, String> {
	if (obj == null) return emptyMap()
	val out = mutableMapOf<String, String>()
	for (k in obj.keys()) {
		val v = obj.opt(k)
		if (v is String) out[k.lowercase()] = v
	}
	return out
}

/** Authenticated native two-channel access session (`pine-access-v2`). */
class NativeAccessClient private constructor(
	private val pair: NativeChannelPair,
	val info: JSONObject,
	private val readMs: Int,
) : AutoCloseable {

	private sealed interface PendingRequest {
		val reqId: Int
		fun onInline(status: Int, type: String, encoding: String?, headers: Map<String, String>, body: ByteArray)
		fun onHead(streamId: Int, status: Int, type: String, encoding: String?, headers: Map<String, String>): BulkSink
		fun onError(e: Exception)
	}

	private interface BulkSink {
		fun onData(bytes: ByteArray)
		fun onEnd()
		fun onError(message: String)
	}

	private class BufferedRequest(
		override val reqId: Int,
		val future: CompletableFuture<RawReply>,
		val ackBulk: (Int, Int) -> Unit,
	) : PendingRequest {
		override fun onInline(status: Int, type: String, encoding: String?, headers: Map<String, String>, body: ByteArray) {
			future.complete(RawReply(status, type, encoding, headers, body))
		}

		override fun onHead(streamId: Int, status: Int, type: String, encoding: String?, headers: Map<String, String>): BulkSink {
			val out = ByteArrayOutputStream()
			var unacked = 0
			return object : BulkSink {
				override fun onData(bytes: ByteArray) {
					if (out.size() + bytes.size > MAX_API_BYTES) {
						future.completeExceptionally(IOException("Response exceeded $MAX_API_BYTES bytes"))
						return
					}
					out.write(bytes)
					unacked += bytes.size
					if (unacked >= BULK_ACK_STEP) {
						val n = unacked
						unacked = 0
						ackBulk(streamId, n)
					}
				}

				override fun onEnd() {
					future.complete(RawReply(status, type, encoding, headers, out.toByteArray()))
				}

				override fun onError(message: String) {
					future.completeExceptionally(IOException(message.ifEmpty { "bulk stream error" }))
				}
			}
		}

		override fun onError(e: Exception) {
			future.completeExceptionally(e)
		}
	}

	private class RawReply(
		val status: Int,
		val type: String,
		val encoding: String?,
		val headers: Map<String, String>,
		val body: ByteArray,
	)

	private class StreamingMediaRequest(
		override val reqId: Int,
		val headFuture: CompletableFuture<MediaHead>,
		val cancelReq: () -> Unit,
		val ackBulk: (Int, Int) -> Unit,
	) : PendingRequest {
		override fun onInline(status: Int, type: String, encoding: String?, headers: Map<String, String>, body: ByteArray) {
			headFuture.complete(MediaHead(status, type, headers, ByteArrayInputStream(body)))
		}

		override fun onHead(streamId: Int, status: Int, type: String, encoding: String?, headers: Map<String, String>): BulkSink {
			val queue = LinkedBlockingQueue<ByteArray>()
			val done = AtomicBoolean()
			val stream = object : InputStream() {
				private var piece: ByteArray = ByteArray(0)
				private var at = 0
				private var unacked = 0

				override fun read(): Int {
					val one = ByteArray(1)
					return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
				}

				override fun read(b: ByteArray, off: Int, len: Int): Int {
					if (len == 0) return 0
					while (at >= piece.size) {
						val next = queue.take()
						if (next === STREAM_EOF) {
							queue.add(STREAM_EOF)
							return -1
						}
						if (next === STREAM_ERR) {
							queue.add(STREAM_ERR)
							throw IOException("Media stream interrupted")
						}
						piece = next
						at = 0
					}
					val n = minOf(len, piece.size - at)
					System.arraycopy(piece, at, b, off, n)
					at += n
					unacked += n
					if (unacked >= BULK_ACK_STEP && !done.get()) {
						val ack = unacked
						unacked = 0
						ackBulk(streamId, ack)
					}
					return n
				}

				override fun close() {
					if (done.compareAndSet(false, true)) {
						queue.add(STREAM_EOF)
						cancelReq()
					}
				}
			}
			headFuture.complete(MediaHead(status, type, headers, stream))
			return object : BulkSink {
				override fun onData(bytes: ByteArray) {
					if (!done.get() && bytes.isNotEmpty()) queue.add(bytes)
				}

				override fun onEnd() {
					if (done.compareAndSet(false, true)) queue.add(STREAM_EOF)
				}

				override fun onError(message: String) {
					if (done.compareAndSet(false, true)) queue.add(STREAM_ERR)
				}
			}
		}

		override fun onError(e: Exception) {
			headFuture.completeExceptionally(e)
		}
	}

	private class MediaHead(
		val status: Int,
		val type: String,
		val headers: Map<String, String>,
		val body: InputStream,
	)

	private class EventSub(
		val handlers: EventHandlers,
		val onLastId: (Long) -> Unit,
		val onDead: () -> Unit,
	) {
		val stopped = AtomicBoolean()
	}

	private class UploadCredit {
		val lock = ReentrantLock()
		val cond = lock.newCondition()
		var credit = BULK_INITIAL_CREDIT
	}

	private val closed = AtomicBoolean()
	private val sendLock = Any()
	private val bulkStateLock = Any()
	private val pauseLock = ReentrantLock()
	private val pauseCond = pauseLock.newCondition()
	@Volatile
	private var paused = false
	@Volatile
	private var lastRxNs = System.nanoTime()
	private val nextId = AtomicInteger(1)
	private val nextUploadStream = AtomicInteger(1)
	private val pendingPings = ConcurrentHashMap<Int, CompletableFuture<Long>>()
	private val pendingReqs = ConcurrentHashMap<Int, PendingRequest>()
	private val bulkSinks = HashMap<Int, BulkSink>()
	private val earlyBulk = HashMap<Int, MutableList<Pair<Int, ByteArray>>>()
	private val bulkQueue = LinkedBlockingQueue<ByteArray>()
	private val outgoingUploads = ConcurrentHashMap<Int, UploadCredit>()
	@Volatile
	private var eventSub: EventSub? = null

	val isOpen: Boolean get() = !closed.get() && pair.isOpen

	/**
	 * Suspends background heartbeat pings while the app is paused so we do not push SCTP frames
	 * into a frozen OS background socket and trigger multi-second SCTP RTO backoff on resume.
	 */
	fun setPaused(value: Boolean) {
		pauseLock.withLock {
			paused = value
			if (!value) pauseCond.signalAll()
		}
	}

	private fun startLoops(input: DataInputStream) {
		// Never run application logic or send on another channel inside WebRTC's native onMessage
		// callback (libdatachannel locks are non-reentrant): enqueue and drain on a dedicated thread.
		pair.setBulkHandler { frame ->
			if (!closed.get()) bulkQueue.add(frame)
		}
		thread(isDaemon = true, name = "pine-native-bulk") {
			try {
				while (!closed.get()) {
					val frame = bulkQueue.take()
					if (frame === BULK_QUEUE_END) break
					handleBulkFrame(frame)
				}
			} catch (_: InterruptedException) {
				// Shutdown
			}
		}
		thread(isDaemon = true, name = "pine-native-ctrl") {
			try {
				while (!closed.get()) {
					val msg = readControlFrame(input)
					lastRxNs = System.nanoTime()
					handleControlFrame(msg)
				}
			} catch (_: Exception) {
				// EOF or closed channel ends the session cleanly.
			} finally {
				close()
			}
		}
		thread(isDaemon = true, name = "pine-native-ping") {
			var misses = 0
			val intervalNs = TimeUnit.MILLISECONDS.toNanos(PING_INTERVAL_MS)
			try {
				while (!closed.get()) {
					pauseLock.withLock {
						while (paused && !closed.get()) {
							misses = 0
							pauseCond.await()
						}
					}
					if (closed.get()) break
					if (misses == 0) {
						val elapsedNs = System.nanoTime() - lastRxNs
						val waitMs = if (elapsedNs in 0 until intervalNs) {
							maxOf(1L, TimeUnit.NANOSECONDS.toMillis(intervalNs - elapsedNs))
						} else {
							PING_INTERVAL_MS
						}
						pauseLock.withLock {
							if (!paused && !closed.get()) pauseCond.await(waitMs, TimeUnit.MILLISECONDS)
						}
					}
					if (closed.get()) break
					if (paused) {
						misses = 0
						continue
					}
					if (misses == 0 && System.nanoTime() - lastRxNs < intervalNs) continue
					val rxBefore = lastRxNs
					if (ping(PING_TIMEOUT_MS)) {
						misses = 0
					} else if (paused || lastRxNs != rxBefore) {
						// App paused or inbound traffic arrived while the ping was in flight: link is alive/resumable.
						misses = 0
					} else if (++misses >= PING_MAX_MISSES) {
						close()
						break
					}
				}
			} catch (_: InterruptedException) {
				// Shutdown
			}
		}
	}

	private fun sendControl(msg: JSONObject) {
		if (closed.get()) throw IOException("Native access connection is closed.")
		val bytes = encodeControlFrame(msg)
		synchronized(sendLock) {
			if (closed.get()) throw IOException("Native access connection is closed.")
			pair.controlOutput.write(bytes)
		}
	}

	private fun handleBulkFrame(frame: ByteArray) {
		lastRxNs = System.nanoTime()
		if (frame.size < BULK_HEADER_BYTES) return
		val bb = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
		val streamId = bb.int
		val flags = bb.get().toInt() and 0xff
		val payload = if (frame.size > BULK_HEADER_BYTES) frame.copyOfRange(BULK_HEADER_BYTES, frame.size) else ByteArray(0)
		val sink = synchronized(bulkStateLock) {
			val existing = bulkSinks[streamId]
			if (existing == null) {
				if (earlyBulk.size < 64) {
					earlyBulk.getOrPut(streamId) { mutableListOf() }.add(flags to payload)
				}
				return
			}
			if (flags == BULK_END || flags == BULK_ERROR) bulkSinks.remove(streamId)
			existing
		}
		deliverBulk(sink, flags, payload)
	}

	private fun deliverBulk(sink: BulkSink, flags: Int, payload: ByteArray) {
		when (flags) {
			BULK_DATA -> sink.onData(payload)
			BULK_END -> sink.onEnd()
			BULK_ERROR -> sink.onError(String(payload, Charsets.UTF_8))
		}
	}

	private fun handleControlFrame(msg: JSONObject) {
		when (msg.optString("t")) {
			"pong" -> {
				val now = System.currentTimeMillis()
				val id = msg.optInt("id", -1)
				pendingPings.remove(id)?.complete(now)
			}
			"bulk_ack" -> {
				val streamId = msg.optInt("stream", -1)
				val bytes = msg.optInt("bytes", 0)
				if (bytes > 0) {
					outgoingUploads[streamId]?.let { st ->
						st.lock.withLock {
							st.credit += minOf(bytes, 4 * 1024 * 1024)
							st.cond.signalAll()
						}
					}
				}
			}
			"res" -> {
				val id = msg.optInt("id", -1)
				val pending = pendingReqs.remove(id) ?: return
				val status = msg.optInt("status", 500)
				val type = msg.optString("type", "application/octet-stream")
				val encoding = msg.optString("encoding").ifEmpty { null }
				val headers = parseHeaders(msg.optJSONObject("headers"))
				val body = when {
					msg.has("text") -> msg.optString("text").toByteArray(Charsets.UTF_8)
					msg.has("b64") -> runCatching { Base64.getDecoder().decode(msg.optString("b64")) }.getOrDefault(ByteArray(0))
					else -> ByteArray(0)
				}
				pending.onInline(status, type, encoding, headers, body)
			}
			"res_head" -> {
				val id = msg.optInt("id", -1)
				val streamId = msg.optInt("stream", -1)
				val pending = pendingReqs.remove(id) ?: return
				val status = msg.optInt("status", 200)
				val type = msg.optString("type", "application/octet-stream")
				val encoding = msg.optString("encoding").ifEmpty { null }
				val headers = parseHeaders(msg.optJSONObject("headers"))
				val sink = pending.onHead(streamId, status, type, encoding, headers)
				val early = synchronized(bulkStateLock) {
					val queued = earlyBulk.remove(streamId)
					val endedEarly = queued?.any { it.first == BULK_END || it.first == BULK_ERROR } == true
					if (!endedEarly) bulkSinks[streamId] = sink
					queued
				}
				early?.forEach { (flags, payload) -> deliverBulk(sink, flags, payload) }
			}
			"ev_open" -> {
				val sub = eventSub ?: return
				if (!sub.stopped.get()) sub.handlers.connection(true)
			}
			"ev" -> {
				val sub = eventSub ?: return
				if (sub.stopped.get()) return
				if (msg.has("lastId")) {
					val lid = msg.optLong("lastId", -1L)
					if (lid >= 0L) sub.onLastId(lid)
				}
				val arr = msg.optJSONArray("events") ?: return
				val list = ArrayList<Any>(arr.length())
				for (i in 0 until arr.length()) {
					val item = arr.opt(i)
					if (item != null && item !== JSONObject.NULL) list.add(item)
				}
				if (list.isNotEmpty()) sub.handlers.batch(list)
			}
			"ev_gap" -> {
				val sub = eventSub ?: return
				if (!sub.stopped.get()) {
					sub.handlers.connection(false)
					sub.handlers.connection(true)
				}
			}
			"ev_end" -> {
				val sub = eventSub ?: return
				if (!sub.stopped.get()) {
					sub.handlers.connection(false)
					sub.onDead()
				}
			}
		}
	}

	/** Sends an immediate `ping` on `pine-control` and awaits `pong` within `timeoutMs`. */
	fun ping(timeoutMs: Long = 2_500L): Boolean {
		if (!isOpen) return false
		val id = nextId.getAndIncrement()
		val future = CompletableFuture<Long>()
		pendingPings[id] = future
		return try {
			sendControl(JSONObject().put("t", "ping").put("id", id))
			future.get(timeoutMs, TimeUnit.MILLISECONDS)
			true
		} catch (_: Exception) {
			pendingPings.remove(id)
			false
		}
	}

	/** Verifies the host AND the daemon behind it answer `GET /health` within `timeoutMs`. */
	fun probe(timeoutMs: Long = 2_500L): Boolean {
		if (!isOpen) return false
		val rxBefore = lastRxNs
		val id = nextId.getAndIncrement()
		val future = CompletableFuture<RawReply>()
		pendingReqs[id] = BufferedRequest(id, future, ::sendBulkAck)
		return try {
			sendControl(
				JSONObject()
					.put("t", "req")
					.put("id", id)
					.put("method", "GET")
					.put("url", "/health"),
			)
			val reply = future.get(timeoutMs, TimeUnit.MILLISECONDS)
			reply.status in 200..299
		} catch (_: Exception) {
			pendingReqs.remove(id)
			runCatching { sendControl(JSONObject().put("t", "cancel").put("id", id)) }
			isOpen && lastRxNs != rxBefore
		}
	}

	private fun sendBulkAck(streamId: Int, bytes: Int) {
		if (closed.get() || bytes <= 0) return
		runCatching {
			sendControl(JSONObject().put("t", "bulk_ack").put("stream", streamId).put("bytes", bytes))
		}
	}

	/** One call of the daemon control API over native `pine-control` / `pine-bulk`. */
	fun call(method: String, url: String, body: Any?): CallResult {
		if ((method != "GET" && method != "POST") || !url.startsWith("/") || url.startsWith("//") || url.any { it.isWhitespace() || it.isISOControl() }) {
			return CallResult(false, 400, JSONObject().put("error", "not a call of the control API"))
		}
		if (!isOpen) return CallResult(false, 0, JSONObject().put("error", "pine does not answer (connection closed)"))
		val id = nextId.getAndIncrement()
		val future = CompletableFuture<RawReply>()
		pendingReqs[id] = BufferedRequest(id, future, ::sendBulkAck)
		return try {
			val rawBody = body?.let { json(it).toByteArray(Charsets.UTF_8) }
			val req = JSONObject()
				.put("t", "req")
				.put("id", id)
				.put("method", method)
				.put("url", url)
				.put("gzip", true)
			if (rawBody != null && rawBody.size > INLINE_LIMIT) {
				val bodyStream = nextUploadStream.getAndIncrement()
				req.put("bodyStream", bodyStream)
				sendControl(req)
				streamUploadBody(bodyStream, rawBody)
			} else {
				if (body != null) req.put("body", jsonValue(body))
				sendControl(req)
			}
			val reply = future.get(readMs.toLong(), TimeUnit.MILLISECONDS)
			val bytes = if (reply.encoding?.lowercase()?.contains("gzip") == true && reply.body.isNotEmpty()) {
				GZIPInputStream(ByteArrayInputStream(reply.body)).use { readBounded(it) }
			} else reply.body
			val ok = reply.status in 200..299
			if (reply.type.startsWith("application/json")) {
				CallResult(ok, reply.status, parsed(bytes))
			} else {
				CallResult(ok, reply.status, JSONObject().put("mime", reply.type).put("base64", Base64.getEncoder().encodeToString(bytes)))
			}
		} catch (e: Exception) {
			pendingReqs.remove(id)
			runCatching { sendControl(JSONObject().put("t", "cancel").put("id", id)) }
			CallResult(false, 0, JSONObject().put("error", "pine does not answer (${e.message ?: e.javaClass.simpleName})"))
		}
	}

	private fun streamUploadBody(streamId: Int, raw: ByteArray) {
		val st = UploadCredit()
		outgoingUploads[streamId] = st
		try {
			var offset = 0
			while (offset < raw.size) {
				val n = minOf(BULK_CHUNK_MAX, raw.size - offset)
				st.lock.withLock {
					while (st.credit <= 0 && isOpen) {
						st.cond.await(200, TimeUnit.MILLISECONDS)
					}
					if (!isOpen) throw IOException("Native access connection closed")
					st.credit -= n
				}
				pair.sendBulkFrame(encodeBulkFrame(streamId, BULK_DATA, raw, offset, n))
				offset += n
			}
			pair.sendBulkFrame(encodeBulkFrame(streamId, BULK_END, ByteArray(0), 0, 0))
		} finally {
			outgoingUploads.remove(streamId)
		}
	}

	/** Media streaming (image, video, audio, never SVG) over `pine-bulk` with Range support. */
	fun media(method: String, path: String, search: String, range: String? = null): MediaAnswer {
		val target = path + search
		if (!isOpen || (method != "GET" && method != "HEAD") || !MEDIA.any { it.matches(path) } || (search.isNotEmpty() && !search.startsWith("?")) || target.any { it.isWhitespace() || it.isISOControl() }) {
			return plain(404, "not found")
		}
		val id = nextId.getAndIncrement()
		val headFuture = CompletableFuture<MediaHead>()
		val cancelReq = { runCatching { sendControl(JSONObject().put("t", "cancel").put("id", id)) }.let { } }
		pendingReqs[id] = StreamingMediaRequest(id, headFuture, cancelReq, ::sendBulkAck)
		return try {
			val req = JSONObject()
				.put("t", "req")
				.put("id", id)
				.put("method", method)
				.put("url", target)
				.put("kind", "media")
			val cleanRange = plainRange(range)
			if (cleanRange != null) req.put("range", cleanRange)
			sendControl(req)
			val head = headFuture.get(readMs.toLong(), TimeUnit.MILLISECONDS)
			if (head.status == 416) {
				runCatching { head.body.close() }
				val extra = buildMap {
					put("accept-ranges", "bytes")
					head.headers["content-range"]?.let { put("content-range", it) }
				}
				return plain(416, "not there", extra)
			}
			if (head.status == 415) {
				runCatching { head.body.close() }
				return plain(415, "not shown")
			}
			if (head.status !in 200..299) {
				runCatching { head.body.close() }
				return plain(404, "not found")
			}
			val lower = head.type.trim().lowercase()
			if (!SHOWN.containsMatchIn(lower) || lower.startsWith("image/svg")) {
				runCatching { head.body.close() }
				return plain(415, "not shown")
			}
			val headers = mutableMapOf(
				"content-type" to head.type,
				"cache-control" to "no-store",
				"x-content-type-options" to "nosniff",
			)
			head.headers["accept-ranges"]?.let { headers["accept-ranges"] = it }
			head.headers["content-range"]?.let { headers["content-range"] = it }
			head.headers["content-length"]?.let { headers["content-length"] = it }
			MediaAnswer(head.status, headers, head.body)
		} catch (_: Exception) {
			pendingReqs.remove(id)
			cancelReq()
			plain(404, "not found")
		}
	}

	/** Subscribes to native event push on `pine-control` starting after `after`. */
	fun follow(
		on: EventHandlers,
		after: Long? = null,
		onLastId: (Long) -> Unit = {},
		onDead: () -> Unit = {},
	): Following {
		val sub = EventSub(on, onLastId, onDead)
		eventSub = sub
		try {
			val msg = JSONObject().put("t", "sub")
			if (after != null && after >= 0L) msg.put("after", after)
			sendControl(msg)
		} catch (_: Exception) {
			if (!sub.stopped.getAndSet(true)) {
				on.connection(false)
				onDead()
			}
		}
		return object : Following {
			override fun stop() {
				if (sub.stopped.compareAndSet(false, true)) {
					if (eventSub === sub) eventSub = null
					runCatching { sendControl(JSONObject().put("t", "unsub")) }
				}
			}
		}
	}

	override fun close() {
		if (!closed.compareAndSet(false, true)) return
		pauseLock.withLock { pauseCond.signalAll() }
		val err = IOException("Native access connection closed")
		pendingPings.values.forEach { it.completeExceptionally(err) }
		pendingPings.clear()
		pendingReqs.values.forEach { it.onError(err) }
		pendingReqs.clear()
		bulkQueue.add(BULK_QUEUE_END)
		val sinks = synchronized(bulkStateLock) {
			earlyBulk.clear()
			bulkSinks.values.toList().also { bulkSinks.clear() }
		}
		sinks.forEach { it.onError("connection closed") }
		outgoingUploads.values.forEach { st ->
			st.lock.withLock { st.cond.signalAll() }
		}
		outgoingUploads.clear()
		val sub = eventSub
		eventSub = null
		if (sub != null && !sub.stopped.get()) {
			sub.handlers.connection(false)
			sub.onDead()
		}
		runCatching { pair.close() }
	}

	companion object {
		private val STREAM_EOF = ByteArray(0)
		private val STREAM_ERR = ByteArray(0)
		private val BULK_QUEUE_END = ByteArray(0)

		/**
		 * Performs the mutual Ed25519 `pine-access-v2` handshake over an open `NativeChannelPair`.
		 * Verifies the host's pinned `machineId` BEFORE offering the client's public key, and
		 * verifies the host's signature over `(machineId, clientId, hostNonce, clientNonce)` in `ready`.
		 */
		fun connect(
			pair: NativeChannelPair,
			machineId: String,
			host: String,
			label: String,
			key: DeviceKey,
			readMs: Int = 60_000,
			handshakeMs: Long = 8_000L,
			cancel: ConnectCancel? = null,
		): NativeAccessClient {
			val words = PairedWords(label)
			val expectedFp = pairedFingerprint(machineId)!!
			if (cancel?.isCancelled == true) {
				pair.close()
				throw RemoteError("ssh", words.cut, passing = true)
			}
			val input = DataInputStream(pair.controlInput)
			val future = CompletableFuture<NativeAccessClient>()
			cancel?.onCancel {
				if (!future.isDone) {
					future.completeExceptionally(RemoteError("ssh", words.cut, passing = true))
					pair.close()
				}
			}
			val worker = thread(isDaemon = true, name = "pine-native-auth") {
				try {
					val hello = parseHostHello(readControlFrame(input))
						?: throw RemoteError("ssh", words.cut, passing = true)
					val hostBlob = hello.hostBlob
					val hostNonce = hello.hostNonce
					if (hello.keyId != machineId) {
						val seenFp = pairedFingerprint(hello.keyId) ?: "SHA256:${hello.keyId}"
						throw HostKeyError(words.changed(expectedFp, seenFp), host, 0, seenFp, changed = true)
					}

					val clientNonceBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
					val clientNonce = Base64.getUrlEncoder().withoutPadding().encodeToString(clientNonceBytes)
					val clientBlob = key.publicKeyBlob
					val clientId = key.deviceId
					val sig = key.signEd25519(clientTranscript(machineId, clientId, clientNonce, hostNonce))
					val auth = JSONObject()
						.put("t", "auth")
						.put("key", Base64.getEncoder().encodeToString(clientBlob))
						.put("nonce", clientNonce)
						.put("sig", Base64.getUrlEncoder().withoutPadding().encodeToString(sig))
					pair.controlOutput.write(encodeControlFrame(auth))

					val reply = readControlFrame(input)
					when (reply.optString("t")) {
						"auth_err" -> {
							val msg = reply.optString("error")
							if (msg.contains("daemon", ignoreCase = true)) {
								throw RemoteError("failed", "The pine on $label did not start: $msg", passing = true)
							}
							throw RemoteError("ssh", words.notKnown, passing = false)
						}
						"ready" -> {
							val hostSigB64Url = reply.optString("sig")
							val hostSig = runCatching { Base64.getUrlDecoder().decode(hostSigB64Url) }.getOrNull()
								?: throw RemoteError("ssh", words.cut, passing = true)
							val expectedTranscript = hostTranscript(machineId, clientId, hostNonce, clientNonce)
							if (!verifyEd25519Blob(hostBlob, expectedTranscript, hostSig)) {
								throw HostKeyError(words.changed(expectedFp, expectedFp), host, 0, expectedFp, changed = true)
							}
							val info = reply.optJSONObject("info") ?: JSONObject()
							val client = NativeAccessClient(pair, info, readMs)
							client.startLoops(input)
							future.complete(client)
						}
						else -> throw RemoteError("ssh", words.cut, passing = true)
					}
				} catch (e: EOFException) {
					future.completeExceptionally(RemoteError("ssh", words.cut, passing = true))
				} catch (e: IOException) {
					future.completeExceptionally(RemoteError("ssh", words.cut, passing = true))
				} catch (e: Exception) {
					future.completeExceptionally(e)
				}
			}
			return try {
				future.get(handshakeMs, TimeUnit.MILLISECONDS)
			} catch (e: java.util.concurrent.ExecutionException) {
				pair.close()
				throw (e.cause as? Exception ?: RemoteError("ssh", words.cut, passing = true))
			} catch (_: Exception) {
				pair.close()
				worker.interrupt()
				throw RemoteError("ssh", words.cut, passing = true)
			}
		}
	}
}

/** Outcome of one native `pine-access-v2` pairing exchange over `pine-control`. */
internal sealed interface NativePairResult {
	data class Allowed(val name: String) : NativePairResult
	data object Refused : NativePairResult
	data object Expired : NativePairResult
	data object NotLetIn : NativePairResult
	data object Impostor : NativePairResult
	data object WrongService : NativePairResult
	data class Closed(val beforeHello: Boolean) : NativePairResult
}

/**
 * Runs one native `pine-access-v2` pairing exchange (`hello` -> `pair` -> `pair_code` -> `pair_end`)
 * over `pine-control`. Verifies the host key against `machineId` BEFORE sending `pair`, verifies
 * the host signature on `pair_code`, checks `expectedService` for nearby pairing (ADR 0005), and
 * clears the handshake timeout once `pair_code` arrives so waiting for the owner's answer is
 * bounded only by `waitMs`.
 */
internal fun pairNative(
	pair: NativeChannelPair,
	machineId: String,
	mode: String,
	secret: String,
	name: String,
	key: DeviceKey,
	expectedService: String? = null,
	handshakeMs: Long = 10_000L,
	waitMs: Long = PAIR_WAIT_MS,
	onCode: (code: String, computer: String?) -> Unit = { _, _ -> },
): NativePairResult {
	// Channel already closed before reading `hello` (never sent `pair`): caller may retry once.
	if (!pair.isOpen) {
		runCatching { pair.close() }
		return NativePairResult.Closed(beforeHello = true)
	}
	val timerLock = Any()
	var timer: java.util.Timer? = null
	fun armTimer(ms: Long) = synchronized(timerLock) {
		timer?.cancel()
		if (ms <= 0L) {
			timer = null
			return@synchronized
		}
		val t = java.util.Timer("pine-pair-timeout", true)
		timer = t
		t.schedule(object : java.util.TimerTask() {
			override fun run() {
				runCatching { pair.close() }
			}
		}, ms)
	}
	fun cancelTimer() = synchronized(timerLock) {
		timer?.cancel()
		timer = null
	}

	var sawHello = false
	var sawCode = false
	try {
		val input = DataInputStream(pair.controlInput)
		armTimer(handshakeMs)

		val helloFrame = readControlFrame(input)
		sawHello = true
		val hello = parseHostHello(helloFrame) ?: return NativePairResult.Impostor
		if (hello.keyId != machineId) return NativePairResult.Impostor
		val hostBlob = hello.hostBlob
		val hostNonce = hello.hostNonce

		val clientNonceBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
		val clientNonce = Base64.getUrlEncoder().withoutPadding().encodeToString(clientNonceBytes)
		val clientBlob = key.publicKeyBlob
		val clientId = key.deviceId
		val sig = key.signEd25519(pairTranscript(machineId, clientId, mode, secret, clientNonce, hostNonce))
		val pairMsg = JSONObject()
			.put("t", "pair")
			.put("mode", mode)
			.put("secret", secret)
			.put("key", Base64.getEncoder().encodeToString(clientBlob))
			.put("nonce", clientNonce)
			.put("name", cleanName(name))
			.put("sig", Base64.getUrlEncoder().withoutPadding().encodeToString(sig))
		pair.controlOutput.write(encodeControlFrame(pairMsg))

		while (true) {
			val msg = readControlFrame(input)
			when (msg.optString("t")) {
				"pair_code" -> {
					if (sawCode) return NativePairResult.Impostor
					val code = msg.opt("code") as? String
					val hostSigB64Url = msg.opt("sig") as? String
					if (code == null || !PAIR_DIGITS.matches(code) || hostSigB64Url.isNullOrEmpty()) {
						return NativePairResult.Impostor
					}
					val hostSig = runCatching { Base64.getUrlDecoder().decode(hostSigB64Url) }.getOrNull()
						?: return NativePairResult.Impostor
					val expectedHostTranscript = hostPairTranscript(machineId, clientId, hostNonce, clientNonce)
					if (!verifyEd25519Blob(hostBlob, expectedHostTranscript, hostSig)) {
						return NativePairResult.Impostor
					}
					if (mode == "nearby" || expectedService != null) {
						val announced = (msg.opt("service") as? String)?.let { httpsOrigin(it)?.first }
						if (expectedService == null || announced != expectedService) return NativePairResult.WrongService
					}
					// Handshake complete: wait for the owner's answer without firing the handshake timeout.
					armTimer(waitMs)
					sawCode = true
					val computer = (msg.opt("computer") as? String)?.let(::cleanName)?.ifEmpty { null }
					onCode(code, computer)
				}
				"pair_end" -> {
					val ok = msg.opt("ok") as? Boolean
					if (ok == true) {
						// Never accept `ok: true` without a host-signed `pair_code` proving host key ownership.
						if (!sawCode) return NativePairResult.Impostor
						val computerName = cleanName(msg.opt("name") as? String ?: "").ifEmpty { YOUR_COMPUTER }
						return NativePairResult.Allowed(computerName)
					}
					return when (msg.optString("reason")) {
						"refused" -> NativePairResult.Refused
						"not_let_in" -> NativePairResult.NotLetIn
						else -> NativePairResult.Expired
					}
				}
			}
		}
	} catch (_: EOFException) {
		return if (sawCode) NativePairResult.Expired else NativePairResult.Closed(beforeHello = !sawHello)
	} catch (_: IOException) {
		return if (sawCode) NativePairResult.Expired else NativePairResult.Closed(beforeHello = !sawHello)
	} finally {
		cancelTimer()
		runCatching { pair.close() }
	}
}
