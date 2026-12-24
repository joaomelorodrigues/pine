// The way to pine: a request to Pine on the phone over Google Play services' Data Layer, answered
// by its WatchService.kt. The watch keeps nothing and knows no key, token or address.
package dev.pmndre.pine.wear

import android.content.Context
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.google.android.gms.tasks.Task
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** What went wrong, in words for the owner. */
class Trouble(message: String) : Exception(message)

fun interface Pine {
	/** Asks the phone, and gives its answer; a `Trouble` when there is none. */
	suspend fun ask(op: String, vararg fields: Pair<String, Any?>): JSONObject
}

class Phone(context: Context) : Pine {
	private val nodes = Wearable.getNodeClient(context)
	private val capabilities = Wearable.getCapabilityClient(context)
	private val messages = Wearable.getMessageClient(context)

	override suspend fun ask(op: String, vararg fields: Pair<String, Any?>): JSONObject {
		val request = JSONObject().put("op", op)
		for ((name, value) in fields) if (value != null) request.put(name, value)
		val answer = try {
			withTimeout(30_000) {
				val found = capabilities.getCapability("pine_phone", CapabilityClient.FILTER_REACHABLE).await().nodes
				val phone = found.firstOrNull { it.isNearby } ?: found.firstOrNull() ?: throw Trouble(
					if (nodes.connectedNodes.await().isEmpty()) "Your phone is not connected." else "Install or update Pine on your phone.",
				)
				JSONObject(messages.sendRequest(phone.id, "/pine/ask", request.toString().toByteArray()).await().toString(Charsets.UTF_8))
			}
		} catch (e: TimeoutCancellationException) {
			throw Trouble("Your phone did not answer in time.")
		} catch (e: java.util.concurrent.CancellationException) {
			throw e
		} catch (e: Trouble) {
			throw e
		} catch (e: Exception) {
			throw Trouble("Your phone did not answer.")
		}
		if (!answer.optBoolean("ok")) throw Trouble(answer.optString("error").ifEmpty { "Your phone did not answer." })
		return answer
	}
}

private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { waiting ->
	addOnCompleteListener { done ->
		if (done.isSuccessful) waiting.resume(done.result) else waiting.resumeWithException(done.exception ?: Trouble("Your phone did not answer."))
	}
}

/** `name`: what the owner calls it, which is shown; the phone is asked by `id`. */
data class Agent(val id: String, val name: String, val face: String, val color: String?, val busy: Boolean)

data class Ask(
	val approval: Boolean,
	/** The id as the phone gave it, which is given back with the answer. */
	val id: Any,
	/** What the owner calls the agent that asks. */
	val name: String,
	val text: String,
	val said: String?,
	val does: String?,
	val code: String?,
	val why: String?,
	val critical: Boolean,
	val phone: Boolean,
	val options: List<String>,
	val many: Boolean,
) {
	val key get() = "$approval:$id"
}

data class Home(val agents: List<Agent>, val asks: List<Ask>)
data class Message(val id: String, val who: String, val text: String)
data class Chat(val session: String, val title: String, val busy: Boolean)

/** A chat; one without a `session` is not begun yet. */
data class Talk(val session: String?, val title: String, val busy: Boolean, val messages: List<Message>)

/** What the owner calls the app; `bare`: the logo alone says it. */
class Brand(val name: String, val logo: ImageBitmap?, val bare: Boolean)

suspend fun Pine.brand(): Brand = ask("brand").let { a ->
	val logo = a.text("logo")?.let { url ->
		runCatching { Base64.decode(url.substringAfter(','), Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() } }.getOrNull()
	}
	Brand(a.optString("name"), logo, logo != null && a.optBoolean("bare"))
}

suspend fun Pine.home(): Home = ask("home").let { a ->
	Home(
		a.objects("agents").map { Agent(it.getString("id"), it.text("name") ?: it.getString("id"), it.optString("face"), it.text("color"), it.optBoolean("busy")) },
		a.objects("asks").map {
			Ask(
				it.optString("kind") == "approval", it.get("id"), it.text("name") ?: it.optString("agent"), it.optString("text"), it.text("said"), it.text("does"), it.text("code"),
				it.text("why"), it.optBoolean("critical"), it.optBoolean("phone"),
				it.optJSONArray("options")?.let { o -> (0 until o.length()).map(o::getString) } ?: emptyList(), it.optBoolean("many"),
			)
		},
	)
}

suspend fun Pine.chats(agent: String): List<Chat> =
	ask("chats", "agent" to agent).objects("chats").map { Chat(it.getString("session"), it.optString("title"), it.optBoolean("busy")) }

/** The chat named, or the agent's latest. */
suspend fun Pine.chat(agent: String, session: String?): Talk = ask("chat", "agent" to agent, "session" to session).let { a ->
	Talk(a.text("session"), a.optString("title"), a.optBoolean("busy"), a.objects("messages").map { Message(it.getString("id"), it.getString("who"), it.getString("text")) })
}

private fun JSONObject.objects(key: String): List<JSONObject> = (optJSONArray(key) ?: JSONArray()).let { a -> (0 until a.length()).map(a::getJSONObject) }
private fun JSONObject.text(key: String): String? = optString(key).ifEmpty { null }
