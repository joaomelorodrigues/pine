// End-to-end encrypted WebSocket relay fallback (`pine-relay-v1`) for Android / JVM.
// Wire-compatible byte-for-byte with `src/access/relay-tunnel.ts` (Node daemon),
// `web/src/relay-tunnel.ts` (WebCrypto), and `RelayTunnel.swift` (iOS CryptoKit):
//   - Handshake:
//       Client -> Host (33 B):  [0x01][clientEphPub(32)]
//       Host -> Client (148 B): [0x01][hostEphPub(32)][hostEd25519Blob(51)][hostSig(64)]
//       Verify SHA-256(hostEd25519Blob) == expectedMachineId and Ed25519 signature over
//       "pine-relay-v1\n<machineId>\n" || clientEphPub || hostEphPub before deriving keys.
//   - Key derivation:
//       shared = X25519(clientEphPriv, hostEphPub) (reject all-zero)
//       salt   = SHA-256(transcript)
//       km     = HKDF-SHA256(ikm: shared, salt, info: "pine-relay-v1 keys", len: 88)
//       c2sKey = km[0..31], s2cKey = km[32..63], c2sIv = km[64..75], s2cIv = km[76..87]
//   - Records (one binary WebSocket frame per record):
//       [u8 channel (0=control, 1=bulk)][u64be seq][ciphertext][16B AES-256-GCM tag]
//       nonce = ivBase XOR [0, 0, 0, 0, u64be(seq)], AAD = frame[0..8]
package pine.mobile.core

import okhttp3.WebSocket
import okio.ByteString.Companion.toByteString
import org.bouncycastle.crypto.agreement.X25519Agreement
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal const val RELAY_VERSION: Byte = 1
internal const val RELAY_SERVER_HELLO_BYTES = 1 + 32 + 51 + 64
internal const val RELAY_CH_CONTROL: Byte = 0
internal const val RELAY_CH_BULK: Byte = 1
internal const val RELAY_HEADER_BYTES = 9
internal const val RELAY_TAG_BYTES = 16
internal const val RELAY_MAX_PLAINTEXT = 64 * 1024
internal const val RELAY_MAX_RECORD_BYTES = RELAY_HEADER_BYTES + RELAY_MAX_PLAINTEXT + RELAY_TAG_BYTES
internal const val RELAY_FALLBACK_MS = 4_500L
private val RELAY_HKDF_INFO = "pine-relay-v1 keys".toByteArray(Charsets.UTF_8)

internal fun relayHandshakeTranscript(machineId: String, clientEphPub: ByteArray, hostEphPub: ByteArray): ByteArray {
	val prefix = "pine-relay-v1\n$machineId\n".toByteArray(Charsets.UTF_8)
	val out = ByteArray(prefix.size + 32 + 32)
	System.arraycopy(prefix, 0, out, 0, prefix.size)
	System.arraycopy(clientEphPub, 0, out, prefix.size, 32)
	System.arraycopy(hostEphPub, 0, out, prefix.size + 32, 32)
	return out
}

internal fun relayHeader(channel: Byte, seq: Long): ByteArray =
	ByteBuffer.allocate(RELAY_HEADER_BYTES).order(ByteOrder.BIG_ENDIAN).put(channel).putLong(seq).array()

internal fun relayNonce(ivBase: ByteArray, seq: Long): ByteArray {
	val nonce = ivBase.copyOf(12)
	val seqBytes = ByteBuffer.allocate(8).order(ByteOrder.BIG_ENDIAN).putLong(seq).array()
	for (i in 0 until 8) nonce[4 + i] = (nonce[4 + i].toInt() xor seqBytes[i].toInt()).toByte()
	return nonce
}

internal fun encryptRelayRecord(key: ByteArray, ivBase: ByteArray, channel: Byte, seq: Long, plaintext: ByteArray, offset: Int, length: Int): ByteArray {
	require(length in 0..RELAY_MAX_PLAINTEXT) { "relay plaintext out of range: $length" }
	val header = relayHeader(channel, seq)
	val nonce = relayNonce(ivBase, seq)
	val cipher = Cipher.getInstance("AES/GCM/NoPadding")
	cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
	cipher.updateAAD(header)
	val sealed = cipher.doFinal(plaintext, offset, length)
	val out = ByteArray(RELAY_HEADER_BYTES + sealed.size)
	System.arraycopy(header, 0, out, 0, RELAY_HEADER_BYTES)
	System.arraycopy(sealed, 0, out, RELAY_HEADER_BYTES, sealed.size)
	return out
}

internal fun decryptRelayRecord(key: ByteArray, ivBase: ByteArray, expectedSeq: Long, frame: ByteArray): Pair<Byte, ByteArray> {
	if (frame.size < RELAY_HEADER_BYTES + RELAY_TAG_BYTES || frame.size > RELAY_MAX_RECORD_BYTES) {
		throw IOException("Invalid relay record size: ${frame.size}")
	}
	val channel = frame[0]
	if (channel != RELAY_CH_CONTROL && channel != RELAY_CH_BULK) {
		throw IOException("Invalid relay channel: $channel")
	}
	val seq = ByteBuffer.wrap(frame, 1, 8).order(ByteOrder.BIG_ENDIAN).long
	if (seq != expectedSeq) {
		throw IOException("Relay sequence mismatch: expected $expectedSeq, got $seq")
	}
	val header = frame.copyOfRange(0, RELAY_HEADER_BYTES)
	val nonce = relayNonce(ivBase, seq)
	val cipher = Cipher.getInstance("AES/GCM/NoPadding")
	cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
	cipher.updateAAD(header)
	val plain = cipher.doFinal(frame, RELAY_HEADER_BYTES, frame.size - RELAY_HEADER_BYTES)
	return channel to plain
}

/**
 * Implements `NativePeerChannel` over an OkHttp WebSocket carrying `pine-relay-v1` E2E-encrypted
 * frames. Constructed once the client switches `/meet/join` into relay mode; owns the socket once
 * `onReady` completes.
 */
internal class RelayPeerChannel(
	private val ws: WebSocket,
	private val expectedMachineId: String,
	private val onReady: (NativeChannelPair) -> Unit,
	private val onFail: (Exception) -> Unit,
) : NativePeerChannel {
	private val rng = SecureRandom()
	private val ephPriv = X25519PrivateKeyParameters(rng)
	private val clientEphPub = ByteArray(32).also { ephPriv.generatePublicKey().encode(it, 0) }
	private val sendLock = Any()
	private val closed = AtomicBoolean(false)

	@Volatile
	private var handshaked = false
	private var sendKey = ByteArray(0)
	private var recvKey = ByteArray(0)
	private var sendIv = ByteArray(0)
	private var recvIv = ByteArray(0)
	private var sendSeq = 0L
	private var recvSeq = 0L

	@Volatile
	private var pair: NativeChannelPair? = null

	/** Called when the meeting service sends `{"t":"relay_ready"}`: transmits `CLIENT_HELLO`. */
	fun onRelayReady() {
		if (closed.get() || handshaked) return
		val hello = ByteArray(1 + 32)
		hello[0] = RELAY_VERSION
		System.arraycopy(clientEphPub, 0, hello, 1, 32)
		if (!ws.send(hello.toByteString())) {
			fail(PeerClosed("no-path"))
		}
	}

	/** Called on OkHttp's serial reader thread for each incoming binary WebSocket frame. */
	fun onBinary(frame: ByteArray) {
		if (closed.get()) return
		if (!handshaked) {
			completeHandshake(frame)
			return
		}
		try {
			val (channel, plain) = decryptRelayRecord(recvKey, recvIv, recvSeq++, frame)
			val target = pair ?: return
			if (channel == RELAY_CH_CONTROL) target.onControlMessage(plain)
			else target.onBulkMessage(plain)
		} catch (e: Exception) {
			close()
		}
	}

	fun onSocketClosed() {
		if (!handshaked) {
			fail(PeerClosed("no-path"))
		} else {
			close()
		}
	}

	private fun completeHandshake(serverHello: ByteArray) {
		try {
			if (serverHello.size != RELAY_SERVER_HELLO_BYTES || serverHello[0] != RELAY_VERSION) {
				throw PeerClosed("no-path")
			}
			val hostEphPub = serverHello.copyOfRange(1, 33)
			val hostBlob = serverHello.copyOfRange(33, 84)
			val hostSig = serverHello.copyOfRange(84, 148)

			if (blobKeyId(hostBlob) != expectedMachineId) {
				throw PeerClosed("no-path")
			}
			val transcript = relayHandshakeTranscript(expectedMachineId, clientEphPub, hostEphPub)
			if (!verifyEd25519Blob(hostBlob, transcript, hostSig)) {
				throw PeerClosed("no-path")
			}

			val shared = ByteArray(32)
			val agreement = X25519Agreement()
			agreement.init(ephPriv)
			agreement.calculateAgreement(X25519PublicKeyParameters(hostEphPub, 0), shared, 0)
			if (shared.all { it == 0.toByte() }) {
				throw PeerClosed("no-path")
			}

			val salt = MessageDigest.getInstance("SHA-256").digest(transcript)
			val km = PushEnvelope.hkdfSha256(ikm = shared, salt = salt, info = RELAY_HKDF_INFO, length = 88)
			sendKey = km.copyOfRange(0, 32)
			recvKey = km.copyOfRange(32, 64)
			sendIv = km.copyOfRange(64, 76)
			recvIv = km.copyOfRange(76, 88)
			handshaked = true

			val built = NativeChannelPair(this)
			pair = built
			built.onControlOpen()
			built.onBulkOpen()
			onReady(built)
		} catch (e: Exception) {
			fail(e)
		}
	}

	private fun fail(e: Exception) {
		if (closed.compareAndSet(false, true)) {
			runCatching { ws.close(1008, "Relay handshake failed.") }
			pair?.markEnded()
			onFail(e)
		}
	}

	override fun answer(sdp: String) {}
	override fun candidate(candidate: String, mid: String) {}

	private fun sendEncrypted(channel: Byte, bytes: ByteArray, offset: Int, length: Int) {
		synchronized(sendLock) {
			if (closed.get() || !handshaked) throw IOException("Relay channel is closed.")
			val record = encryptRelayRecord(sendKey, sendIv, channel, sendSeq++, bytes, offset, length)
			if (!ws.send(record.toByteString())) {
				close()
				throw IOException("Relay socket write failed.")
			}
		}
	}

	override fun sendControl(bytes: ByteArray, offset: Int, length: Int) = sendEncrypted(RELAY_CH_CONTROL, bytes, offset, length)
	override fun sendBulk(bytes: ByteArray, offset: Int, length: Int) = sendEncrypted(RELAY_CH_BULK, bytes, offset, length)
	override fun controlBuffered(): Long = if (closed.get()) 0L else ws.queueSize()
	override fun bulkBuffered(): Long = if (closed.get()) 0L else ws.queueSize()

	override fun close() {
		if (!closed.compareAndSet(false, true)) return
		pair?.markEnded()
		runCatching { ws.close(1000, null) }
	}
}
