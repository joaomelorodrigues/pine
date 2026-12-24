// Pine on the owner's watch asks here, over Google Play services' Data Layer, also while the app is
// closed. What it may ask is the core's `WatchDesk`; the keys and the token stay on the phone. The
// connection is the open app's, or one of its own, let go of shortly after the last request.
package dev.pmndre.pine

import android.content.Context
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.wearable.WearableListenerService
import org.json.JSONObject
import pine.mobile.core.KnownHosts
import pine.mobile.core.Page
import pine.mobile.core.Pines
import pine.mobile.core.Remote
import pine.mobile.core.WatchDesk
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

class WatchService : WearableListenerService() {
	override fun onRequest(node: String, path: String, data: ByteArray): Task<ByteArray>? {
		if (path != PATH) return null
		val done = TaskCompletionSource<ByteArray>()
		val context = applicationContext
		WatchLink.work.execute {
			val answer = runCatching { WatchLink.answer(context, JSONObject(data.toString(Charsets.UTF_8))) }
				.getOrElse { WatchDesk.refusal("The phone could not read this request.") }
			done.setResult(answer.toString().toByteArray())
		}
		return done.task
	}

	private companion object {
		const val PATH = "/pine/ask"
	}
}

object WatchLink {
	/** The watch gives up after half a minute: the phone says what is wrong before that. */
	private const val REACH_MS = 20_000L
	private const val IDLE_S = 60L

	val work = Executors.newCachedThreadPool { r -> Thread(r, "pine-watch").apply { isDaemon = true } }
	private val timer = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "pine-watch-idle").apply { isDaemon = true } }
	private val lock = Any()
	private var app: Pines? = null
	private var own: Pines? = null
	private var asking = 0
	private var idle: ScheduledFuture<*>? = null

	/** The open app's connection, used from now on in place of one of the watch's own; null when the app closes. */
	fun use(pines: Pines?) {
		val old = synchronized(lock) {
			app = pines
			if (pines != null && asking == 0) own.also { own = null } else null
		}
		if (old != null) work.execute { old.close() }
	}

	fun answer(context: Context, ask: JSONObject): JSONObject {
		val (pines, theirs) = synchronized(lock) {
			asking++
			idle?.cancel(false)
			app?.let { it to true } ?: ((own ?: open(context).also { own = it }) to false)
		}
		try {
			pines.reach(REACH_MS)?.let { return WatchDesk.refusal(it) }
			return WatchDesk { method, url, body -> pines.call(method, url, body) }.answer(ask)
				.put("computer", pines.use?.let { pines.names[it] ?: it.substringAfter('@') } ?: "")
		} finally {
			// The app in the back stays as it was: a lost link waits for its return.
			if (theirs && !PinePlugin.inFront) pines.pause()
			synchronized(lock) {
				asking--
				if (asking == 0) idle = timer.schedule(::rest, IDLE_S, TimeUnit.SECONDS)
			}
		}
	}

	private fun rest() {
		synchronized(lock) { if (asking > 0) null else own.also { own = null } }?.close()
	}

	private fun open(context: Context): Pines {
		val vault = PushStore.vault(context)
		val known = KnownHosts(vault)
		return Pines(Remote(PushStore.deviceKey(context), known, LibWebRtc(context)), known, PushStore.shelf(context), object : Page {
			override fun service(state: JSONObject) {}
			override fun events(batch: List<Any>) {}
			override fun connection(up: Boolean) {}
		})
	}
}
