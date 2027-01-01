// The WebRTC library under the way to a paired computer, as small as the core needs it: a peer
// connection with the two ordered native access channels (`pine-control` and `pine-bulk`). Everything
// above it (the meeting, the signals, pairing, reconnection) is the core's own, in Peer.kt and
// NativeAccess.kt, and is the same whatever library is below. The Android app hands in Google's
// libwebrtc (mobile/android, LibWebRtc.kt); the core's tests hand in libdatachannel, the library
// the Pine app's access host runs on, so that what is above this interface is proven against the
// real access host on the JVM.
package pine.mobile.core

import java.net.URI

/** A WebRTC library that makes peer connections with the two native access data channels. */
interface WebRtc {
	/**
	 * Makes a peer connection that uses the servers `ice`, two ordered data channels (`pine-control`
	 * and `pine-bulk`) on it, and its offer: the offer, the candidates found, and what becomes of the
	 * channels are told to `events`, from the library's own threads. The returned channel takes the
	 * computer's answer and candidates, and the bytes to send.
	 */
	fun offerNative(ice: List<URI>, events: NativePeerEvents): NativePeerChannel
}

/**
 * Callbacks for a two-channel native WebRTC peer connection (`pine-control` + `pine-bulk`), on the
 * library's threads. A throw there may be lost without a word, and the library's own calls may wait
 * on themselves there: these only hand things on.
 */
interface NativePeerEvents {
	/** The phone's own description is set: `type` is "offer". */
	fun description(type: String, sdp: String)

	/** A candidate of the phone's, as an SDP attribute without its "a=", for the media section `mid`. */
	fun candidate(candidate: String, mid: String)

	fun controlOpen()
	fun bulkOpen()
	fun controlMessage(bytes: ByteArray)
	fun bulkMessage(bytes: ByteArray)
	fun controlDrained()
	fun bulkDrained()

	/** Either channel closed or failed, or the connection did: nothing more comes. Told at most once. */
	fun ended()
}

/** The phone's side of a two-channel native WebRTC peer connection. */
interface NativePeerChannel {
	/** The computer's answer. */
	fun answer(sdp: String)

	/** One of the computer's candidates, given after its answer. */
	fun candidate(candidate: String, mid: String)

	/** Sends one binary message of at most `PIECE` bytes on `pine-control`; throws when closed. */
	fun sendControl(bytes: ByteArray, offset: Int, length: Int)

	/** Sends one binary message of at most `PIECE` bytes on `pine-bulk`; throws when closed. */
	fun sendBulk(bytes: ByteArray, offset: Int, length: Int)

	/** How many bytes wait in `pine-control` to be sent. */
	fun controlBuffered(): Long

	/** How many bytes wait in `pine-bulk` to be sent. */
	fun bulkBuffered(): Long

	/** Closes the channels and the connection. Never called from one of the library's threads. */
	fun close()
}
