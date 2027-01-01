// A machine's pine held while the app runs, as desktop/electron/main.ts holds one: its SSH
// session, and its events followed. Android may have cut the link while the app was in the
// background, so a held session is asked whether it still answers before it is used again
// (`answers`, main.ts's probe), and one whose event stream is lost five times in a row is made anew.
package pine.mobile.core

import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/** Whether a daemon still answers: native `ping`/`pong` on `pine-control`, or `GET /health` on SSH. */
fun answers(daemon: Daemon, timeoutMs: Long = 2_500): Boolean {
	if (daemon is RemoteService && daemon.native != null) return daemon.probe(timeoutMs)
	val conn = AtomicReference<Duplex?>()
	val done = AtomicBoolean()
	val asked = CompletableFuture.supplyAsync {
		val opened = daemon.open()
		if (done.get()) {
			opened.close()
			return@supplyAsync false
		}
		conn.set(opened)
		if (done.get()) {
			conn.getAndSet(null)?.close()
			return@supplyAsync false
		}
		send(daemon, opened, "GET", "/health", authorized = false)
		readResponse(opened.input).status in 200..299
	}
	return try {
		asked.get(timeoutMs, TimeUnit.MILLISECONDS)
	} catch (e: Exception) {
		false
	} finally {
		done.set(true)
		conn.getAndSet(null)?.close()
	}
}

/**
 * The pine of the machine `host` names, held: `ensure()` connects or makes sure the held session
 * still answers, and follows its events into `on`. When the stream is lost five times in a row the
 * session is let go of and made again; `failed` hears it when that cannot be done.
 */
class HeldRemote(
	private val remote: Remote,
	val host: String,
	private val on: EventHandlers,
	private val failed: (Exception) -> Unit = {},
	private val retryMs: Long = 1_000,
	private val batchMs: Long = 24,
	/** What the list keeps beside a paired computer (its meeting service, its name), read at each connection; none for user@host. */
	private val computer: () -> PairedComputer? = { null },
	/** Optional owner-level handler when the live session dies (replaces internal `again` so reconnects stay cancellable). */
	private val onDead: ((RemoteService) -> Unit)? = null,
) : AutoCloseable {
	private val lock = Any()
	private var following: Following? = null
	@Volatile
	private var lastEventId: Long? = null
	@Volatile
	private var stopped = false

	/** The session in use, if there is one. */
	@Volatile
	var service: RemoteService? = null
		private set

	/** The held session when it still answers, else a new one (a `RemoteError` or `HostKeyError` when it cannot be made). `stale`: a session the caller already proved unresponsive, skipped without probing again. */
	fun ensure(stale: RemoteService? = null, cancel: ConnectCancel? = null, fast: Boolean = false): RemoteService = synchronized(lock) {
		service?.let { s -> if (s !== stale && s.isOpen && s.probe()) return s }
		letGo(dead = true)
		if (stopped || cancel?.isCancelled == true) throw RemoteError("failed", "The connection to $host was closed.", passing = true)
		val s = remote.connect(host, computer(), cancel, fast = fast)
		if (stopped || cancel?.isCancelled == true) {
			s.stop()
			throw RemoteError("failed", "The connection to $host was closed.", passing = true)
		}
		service = s
		following = if (s.native != null) {
			s.native.follow(
				on,
				after = lastEventId,
				onLastId = { lastEventId = it },
				onDead = {
					if (onDead != null) {
						if (!stopped) onDead.invoke(s)
					} else if (!stopped) {
						thread(isDaemon = true, name = "pine-reconnect") { again(s) }
					}
				},
			)
		} else {
			followEvents(s, object : EventHandlers by on {
				// An SSH connection that broke does not come back by waiting: it is made again.
				override fun lost(times: Int): Boolean {
					// A closed SSH transport or data channel cannot recover by reopening the event stream.
					if (times != 5 && s.isOpen) return on.lost(times)
					if (onDead != null) {
						if (!stopped) onDead.invoke(s)
					} else if (!stopped) {
						thread(isDaemon = true, name = "pine-reconnect") { again(s) }
					}
					return true
				}
			}, retryMs, batchMs)
		}
		s
	}

	/** Releases `dead` if it is still the held session, without reconnecting. */
	fun drop(dead: RemoteService) {
		synchronized(lock) {
			if (service === dead) letGo(dead = true)
		}
	}

	private fun again(lost: RemoteService) {
		synchronized(lock) {
			if (stopped || service !== lost) return
			letGo(dead = true)
		}
		try {
			ensure()
		} catch (e: Exception) {
			if (!stopped) failed(e)
		}
	}

	private fun letGo(dead: Boolean = false) {
		following?.stop()
		following = null
		service?.stop(dead = dead)
		service = null
	}

	/** Lets go of the session: a daemon it started there stops. */
	fun stop(dead: Boolean = false) {
		stopped = true
		synchronized(lock) { letGo(dead = dead) }
	}

	override fun close() = stop()
}
