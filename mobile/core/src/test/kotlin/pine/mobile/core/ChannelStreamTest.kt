package pine.mobile.core

import tel.schich.libdatachannel.DataChannel
import tel.schich.libdatachannel.DataChannelCallback
import tel.schich.libdatachannel.LibDataChannelArchDetect
import tel.schich.libdatachannel.PeerConnection
import tel.schich.libdatachannel.PeerConnectionConfiguration
import tel.schich.libdatachannel.SessionDescriptionType
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

// The native two-channel pair (`NativeChannelPair`), between two peers of this computer with the
// signals handed across by hand: the phone's side is `NativeChannelPair`, the other bare channels
// that record what they are sent, as the computer's would.
class ChannelStreamTest {
	private val other: PeerConnection
	private val pair: NativeChannelPair
	private val farControl: DataChannel
	private val pieces = Collections.synchronizedList(mutableListOf<Int>())
	private val heard = ByteArrayOutputStream()
	/** Held shut, the other side takes nothing in, so that the phone's side has to wait. */
	private var gate = CountDownLatch(0)

	init {
		LibDataChannelArchDetect.initialize()
		other = PeerConnection.createPeer(PeerConnectionConfiguration.DEFAULT)
		// The phone's side through the core's interface (WebRtc.kt), as the app's library is used.
		val phone = CompletableFuture<NativePeerChannel>()
		// Handed across in order on a thread of their own: never waited for inside the library's callbacks.
		val toPhone = Executors.newSingleThreadExecutor()
		other.onLocalDescription.register { _, sdp, _ -> toPhone.execute { phone.get(10, TimeUnit.SECONDS).answer(sdp) } }
		other.onLocalCandidate.register { _, c, mid -> toPhone.execute { phone.get(10, TimeUnit.SECONDS).candidate(c.removePrefix("a="), mid) } }
		val arrivedControl = CompletableFuture<DataChannel>()
		other.onDataChannel.register { _, dc ->
			if (dc.label() == CONTROL_LABEL) {
				dc.onMessage.register(DataChannelCallback.Message.handleBinary { _, buffer ->
					gate.await(10, TimeUnit.SECONDS)
					pieces.add(buffer.remaining())
					val bytes = ByteArray(buffer.remaining()).also { buffer.get(it) }
					synchronized(heard) { heard.write(bytes) }
				})
				// What the computer says first (hello frame bytes), sent as soon as its side is there.
				dc.onOpen.register { it.sendMessage(direct("pine-access-hello\n".toByteArray())) }
				arrivedControl.complete(dc)
			}
		}
		lateinit var built: NativeChannelPair
		val events = object : NativePeerEvents {
			override fun description(type: String, sdp: String) {
				other.setRemoteDescription(sdp, SessionDescriptionType.OFFER)
			}

			override fun candidate(candidate: String, mid: String) {
				other.addRemoteCandidate(candidate, mid)
			}

			override fun controlOpen() = built.onControlOpen()
			override fun bulkOpen() = built.onBulkOpen()
			override fun controlMessage(bytes: ByteArray) = built.onControlMessage(bytes)
			override fun bulkMessage(bytes: ByteArray) = built.onBulkMessage(bytes)
			override fun controlDrained() = built.onControlDrained()
			override fun bulkDrained() = built.onBulkDrained()
			override fun ended() = built.markEnded()
		}
		val ch = LibDataChannelRtc.offerNative(emptyList(), events)
		built = NativeChannelPair(ch)
		phone.complete(ch)
		pair = built
		pair.bothOpened.get(10, TimeUnit.SECONDS)
		farControl = arrivedControl.get(10, TimeUnit.SECONDS)
	}

	@AfterTest
	fun end() {
		gate.countDown()
		pair.close()
		runCatching { other.close() }
	}

	private fun direct(bytes: ByteArray): ByteBuffer = ByteBuffer.allocateDirect(bytes.size).put(bytes).flip()

	@Test
	fun `bytes the computer sends before anybody reads are kept`() {
		Thread.sleep(300)
		val line = ByteArray(18)
		var at = 0
		while (at < line.size) at += pair.controlInput.read(line, at, line.size - at).also { assertTrue(it > 0) }
		assertEquals("pine-access-hello\n", String(line))
	}

	@Test
	fun `a large write goes out whole and in order, in pieces of 16 KiB, waiting while a megabyte is buffered`() {
		gate = CountDownLatch(1)
		val sent = ByteArray(6 * 1024 * 1024).also { SecureRandom().nextBytes(it) }
		var most = 0L
		val writer = thread {
			pair.controlOutput.write(sent)
		}
		val watcher = thread {
			while (writer.isAlive) {
				most = maxOf(most, pair.controlBuffered())
				Thread.sleep(1)
			}
		}
		writer.join(1_500)
		assertTrue(writer.isAlive, "the writer waits while the other side takes nothing")
		assertTrue(pair.controlBuffered() <= HIGH + PIECE, "at most a megabyte and a piece waits: ${pair.controlBuffered()}")
		gate.countDown()
		writer.join(30_000)
		watcher.join()
		assertTrue(most <= HIGH + PIECE, "at most a megabyte and a piece waited: $most")
		within(10_000, "everything arrived") { synchronized(heard) { heard.size() } == sent.size }
		assertContentEquals(sent, synchronized(heard) { heard.toByteArray() })
		assertEquals(PIECE, pieces.max())
	}

	@Test
	fun `megabytes the computer sends arrive whole and in order`() {
		val sent = ByteArray(6 * 1024 * 1024).also { SecureRandom().nextBytes(it) }
		thread {
			var at = 0
			while (at < sent.size) {
				while (farControl.bufferedAmount() > HIGH) Thread.sleep(1)
				val n = minOf(PIECE, sent.size - at)
				farControl.sendMessage(direct(sent.copyOfRange(at, at + n)))
				at += n
			}
		}
		val got = ByteArrayOutputStream()
		val banner = "pine-access-hello\n".length
		val buffer = ByteArray(64 * 1024)
		while (got.size() < banner + sent.size) {
			val n = pair.controlInput.read(buffer)
			assertTrue(n > 0, "the stream ended after ${got.size()} bytes")
			got.write(buffer, 0, n)
		}
		assertContentEquals(sent, got.toByteArray().copyOfRange(banner, got.size()))
	}

	@Test
	fun `a channel that closes ends the stream for its reader and its writer`() {
		val read = thread {
			val buffer = ByteArray(64)
			// The banner, then the end.
			while (pair.controlInput.read(buffer) >= 0) {
				// drain until EOF
			}
		}
		farControl.close()
		read.join(5_000)
		assertTrue(!read.isAlive, "the reader got the end")
		assertTrue(!pair.isOpen)
		assertTrue(runCatching { pair.controlOutput.write(ByteArray(10)) }.isFailure)
	}
}
