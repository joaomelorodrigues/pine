// Pictures, video and sound the page shows straight from the daemon: `mediaFromDaemon` of
// desktop/electron/daemon.ts, as Media.swift on iOS. The plugin answers the page's media addresses
// with this, so the rules are the desktop's: GET only, only the listed paths, the token added by
// the plugin, and only what is drawn or played. A video or a sound is answered in the parts the
// player asks for (206), so that it plays and seeks cleanly.
package pine.mobile.core

import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.io.InputStream

private const val PEER_PREFIX = "(?:/peers/proxy/[^/]+)?"
private const val AGENT_PATH = "$PEER_PREFIX/agents/[^/]+"

/** What the page may show straight from the daemon: pictures, videos and sounds. Nothing else is served this way. */
val MEDIA: List<Regex> = listOf(
	Regex("^$PEER_PREFIX/media/tool/[^/]+$"),
	Regex("^$PEER_PREFIX/tasks/\\d+/images/\\d+$"),
	Regex("^$AGENT_PATH/image$"),
	Regex("^$AGENT_PATH/browser/frame$"),
	Regex("^$AGENT_PATH/design/asset$"),
	Regex("^/home/media$"),
)

/** An answer for the page: its status, its headers by lower-case name, and its body, read as it arrives (close it when done). */
class MediaAnswer(val status: Int, val headers: Map<String, String>, val body: InputStream)

/** What is drawn or played. */
internal val SHOWN = Regex("^(image|video|audio)/")

internal val RANGE_PARTS = Regex("^bytes=([0-9]{0,15})-([0-9]{0,15})$")
private val CONTENT_RANGE_PART = Regex("^bytes [0-9]{1,15}-[0-9]{1,15}/[0-9]{1,15}$")
private val CONTENT_RANGE_NONE = Regex("^bytes \\*/[0-9]{1,15}$")

internal fun plain(status: Int, text: String, extra: Map<String, String> = emptyMap()) =
	MediaAnswer(status, mapOf("content-type" to "text/plain; charset=utf-8") + extra, ByteArrayInputStream(text.toByteArray()))

/** What a `Range` header asks of a body of `total` bytes. */
internal sealed interface Asked {
	/** Not a range the app answers (several, or not bytes): the whole is sent, as HTTP allows. */
	data object Whole : Asked
	data class Part(val first: Long, val last: Long) : Asked
	/** A range that is not there: 416. */
	data object None : Asked
}

/** The bytes a `Range` header asks for: `bytes=a-b`, `bytes=a-` or `bytes=-n`, one range only. */
internal fun byteRange(header: String, total: Long): Asked {
	if (total < 0) return Asked.None
	val m = RANGE_PARTS.matchEntire(header.trim()) ?: return Asked.Whole
	val first = m.groupValues[1].toLongOrNull()
	val last = m.groupValues[2].toLongOrNull()
	return when {
		first == null && last == null -> Asked.Whole
		first == null && last != null -> if (last == 0L || total == 0L) Asked.None else Asked.Part(maxOf(0L, total - last), total - 1)
		else -> {
			val start = first!!
			if (last != null && last < start) Asked.Whole
			else if (start >= total) Asked.None
			else Asked.Part(start, minOf(last ?: (total - 1), total - 1))
		}
	}
}

/** A `Range` header that is one plain range of bytes, as it is passed on to the daemon; null for anything else, which is never written into a request. */
internal fun plainRange(header: String?): String? {
	val trimmed = header?.trim() ?: return null
	return trimmed.takeIf { RANGE_PARTS.matches(it) && it != "bytes=-" }
}

private fun closing(stream: InputStream, conn: Duplex): InputStream = object : FilterInputStream(stream) {
	override fun close() = conn.close()
}

/** The bytes `[first, last]` of `stream`, the rest skipped. */
private fun cutStream(stream: InputStream, first: Long, last: Long): InputStream = object : InputStream() {
	private var at = 0L
	private val end = last + 1

	private fun skipToStart(): Boolean {
		val buf = ByteArray(8192)
		while (at < first) {
			val want = minOf(buf.size.toLong(), first - at).toInt()
			val n = stream.read(buf, 0, want)
			if (n < 0) return false
			at += n
		}
		return true
	}

	override fun read(): Int {
		val one = ByteArray(1)
		return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
	}

	override fun read(b: ByteArray, off: Int, len: Int): Int {
		if (len == 0) return 0
		if (at >= end) return -1
		if (at < first && !skipToStart()) return -1
		val want = minOf(len.toLong(), end - at).toInt()
		val n = stream.read(b, off, want)
		if (n > 0) at += n
		return n
	}

	override fun close() = stream.close()
}

/**
 * One of the daemon's media, by its path on the daemon and the query that goes with it (`?...`, or
 * empty). `range` is the page's `Range` header: a video or a sound is answered 206 with the part
 * asked for, so that the player can play and seek. The header goes on to the daemon, which sends
 * that part alone (`sendPicture` in src/http.ts), and its 206 or 416 reaches the page as it is. An
 * older daemon answers 200 with the whole: the part is cut here then.
 */
fun mediaFromDaemon(daemon: Daemon?, method: String, path: String, search: String, range: String? = null): MediaAnswer {
	if (daemon is RemoteService && daemon.native != null) return daemon.media(method, path, search, range)
	val target = path + search
	if (daemon == null || method != "GET" || !MEDIA.any { it.matches(path) } || (search.isNotEmpty() && !search.startsWith("?")) || target.any { it.isWhitespace() || it.isISOControl() }) return plain(404, "not found")
	val conn = try {
		daemon.open()
	} catch (e: Exception) {
		return plain(404, "not found")
	}
	try {
		val requested = plainRange(range)
		send(daemon, conn, "GET", target, range = requested)
		val head = readHead(conn.input)
		if (head.status == 416) {
			conn.close()
			val said = head.headers["content-range"]?.takeIf { CONTENT_RANGE_NONE.matches(it) }
			val extra = buildMap {
				put("accept-ranges", "bytes")
				if (said != null) put("content-range", said)
			}
			return plain(416, "not there", extra)
		}
		if (head.status !in 200..299) return plain(404, "not found").also { conn.close() }
		val type = head.headers["content-type"] ?: "application/octet-stream"
		val lower = type.trim().lowercase()
		// Only what is drawn or played. A page of HTML or a script under this name would be content from outside.
		if (!SHOWN.containsMatchIn(lower) || lower.startsWith("image/svg")) return plain(415, "not shown").also { conn.close() }
		val headers = mutableMapOf("content-type" to type, "cache-control" to "no-store", "x-content-type-options" to "nosniff")
		val rawLength = if (head.chunked) null else head.headers["content-length"]
		if (head.status == 206) {
			// The daemon sent the part asked for, and nothing more: it goes on as it came.
			val part = head.headers["content-range"]?.takeIf { CONTENT_RANGE_PART.matches(it) }
				?: return plain(404, "not found").also { conn.close() }
			headers["accept-ranges"] = "bytes"
			headers["content-range"] = part
			rawLength?.let { headers["content-length"] = it }
			return MediaAnswer(206, headers, closing(bodyStream(head, conn.input), conn))
		}
		if (!lower.startsWith("video/") && !lower.startsWith("audio/")) {
			rawLength?.let { headers["content-length"] = it }
			return MediaAnswer(200, headers, closing(bodyStream(head, conn.input), conn))
		}
		// A player asks for parts: it is told that it may, and how long the whole is.
		var total = rawLength?.trim()?.toLongOrNull()?.takeIf { it >= 0L }
		var whole: ByteArray? = null
		if (requested != null && total == null) {
			val all = readBounded(bodyStream(head, conn.input))
			whole = all
			total = all.size.toLong()
		}
		headers["accept-ranges"] = "bytes"
		total?.let { headers["content-length"] = it.toString() }
		return when (val asked = if (requested != null && total != null) byteRange(requested, total) else Asked.Whole) {
			Asked.Whole -> {
				if (whole != null) {
					conn.close()
					MediaAnswer(200, headers, ByteArrayInputStream(whole))
				} else {
					MediaAnswer(200, headers, closing(bodyStream(head, conn.input), conn))
				}
			}
			Asked.None -> {
				conn.close()
				plain(416, "not there", mapOf("accept-ranges" to "bytes", "content-range" to "bytes */${total ?: 0}"))
			}
			is Asked.Part -> {
				headers["content-range"] = "bytes ${asked.first}-${asked.last}/${total ?: 0}"
				headers["content-length"] = (asked.last - asked.first + 1).toString()
				if (whole != null) {
					conn.close()
					MediaAnswer(206, headers, ByteArrayInputStream(whole, asked.first.toInt(), (asked.last - asked.first + 1).toInt()))
				} else {
					MediaAnswer(206, headers, closing(cutStream(bodyStream(head, conn.input), asked.first, asked.last), conn))
				}
			}
		}
	} catch (e: Exception) {
		conn.close()
		return plain(404, "not found")
	}
}
