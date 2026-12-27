package pine.mobile.core

import tel.schich.libdatachannel.DataChannelCallback
import tel.schich.libdatachannel.LibDataChannelArchDetect
import tel.schich.libdatachannel.PeerConnection
import tel.schich.libdatachannel.PeerConnectionConfiguration
import tel.schich.libdatachannel.PeerState
import tel.schich.libdatachannel.SessionDescriptionType
import java.net.URI
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The core's WebRTC (WebRtc.kt) on libdatachannel, through tel.schich's binding, for the tests on
 * the JVM: the library the Pine app's access host runs on, so that the meeting, the native access
 * channels (`pine-control` + `pine-bulk`), pairing and reconnection are proven against the real
 * access host without a device. The app carries libwebrtc instead (mobile/android, LibWebRtc.kt),
 * proven on the emulator.
 */
object LibDataChannelRtc : WebRtc {
	init {
		// On the JVM the native library is picked by the system and processor.
		LibDataChannelArchDetect.initialize()
	}

	override fun offerNative(ice: List<URI>, events: NativePeerEvents): NativePeerChannel {
		val pc = PeerConnection.createPeer(PeerConnectionConfiguration.DEFAULT.withIceServers(ice))
		val ended = AtomicBoolean()
		val end = { if (ended.compareAndSet(false, true)) events.ended() }
		pc.onLocalDescription.register { _, sdp, type -> events.description(type.name.lowercase(), sdp) }
		pc.onLocalCandidate.register { _, candidate, mid -> events.candidate(candidate.removePrefix("a="), mid) }
		pc.onStateChange.register { _, state ->
			if (state == PeerState.RTC_FAILED || state == PeerState.RTC_CLOSED) end()
		}
		val controlDc = pc.createDataChannel(CONTROL_LABEL)
		val bulkDc = pc.createDataChannel(BULK_LABEL)
		controlDc.bufferedAmountLowThreshold(LOW)
		bulkDc.bufferedAmountLowThreshold(LOW)
		controlDc.onOpen.register { events.controlOpen() }
		bulkDc.onOpen.register { events.bulkOpen() }
		controlDc.onMessage.register(DataChannelCallback.Message.handleBinary { _, buffer -> events.controlMessage(ByteArray(buffer.remaining()).also { buffer.get(it) }) })
		bulkDc.onMessage.register(DataChannelCallback.Message.handleBinary { _, buffer -> events.bulkMessage(ByteArray(buffer.remaining()).also { buffer.get(it) }) })
		controlDc.onBufferedAmountLow.register { events.controlDrained() }
		bulkDc.onBufferedAmountLow.register { events.bulkDrained() }
		controlDc.onClosed.register { end() }
		controlDc.onError.register { _, _ -> end() }
		bulkDc.onClosed.register { end() }
		bulkDc.onError.register { _, _ -> end() }
		return object : NativePeerChannel {
			override fun answer(sdp: String) {
				pc.setRemoteDescription(sdp, SessionDescriptionType.ANSWER)
			}

			override fun candidate(candidate: String, mid: String) {
				pc.addRemoteCandidate(candidate, mid)
			}

			override fun sendControl(bytes: ByteArray, offset: Int, length: Int) {
				controlDc.sendMessage(ByteBuffer.allocateDirect(length).put(bytes, offset, length).flip())
			}

			override fun sendBulk(bytes: ByteArray, offset: Int, length: Int) {
				bulkDc.sendMessage(ByteBuffer.allocateDirect(length).put(bytes, offset, length).flip())
			}

			override fun controlBuffered(): Long = controlDc.bufferedAmount().toLong()
			override fun bulkBuffered(): Long = bulkDc.bufferedAmount().toLong()

			override fun close() {
				runCatching { controlDc.close() }
				runCatching { bulkDc.close() }
				runCatching { pc.close() }
			}
		}
	}
}
