// What the watch may ask of the phone. The watch holds no key and no token and never names an
// address of the control API: it asks one of the few things below, and the phone makes the calls and
// answers in short, plain text. Watch.swift is the same for the Apple Watch; both replay
// mobile/cases/watch.json.
package pine.mobile.core

import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.FutureTask
import kotlin.concurrent.thread

/** The most characters of one text the watch is sent, and of all the messages of a chat together. */
private const val TEXT = 2_000
private const val CHAT = 16_000
/** The longest message or answer the watch may send. */
private const val SAID = 4_000
/** The largest logo sent, as its `data:` URL: Wear OS takes 100 KB a message (the Apple Watch 64, Watch.swift). */
private const val LOGO = 95_000
private const val CHATS = 20
private const val MESSAGES = 12

/** `fresh` names a new chat. */
class WatchDesk(
	private val fresh: () -> String = { "watch-${UUID.randomUUID().toString().take(8)}" },
	private val call: (method: String, url: String, body: Any?) -> CallResult,
) {
	private class Refused(message: String) : Exception(message)

	/** Answers one request of the watch: `{ok: true, ...}`, or `{ok: false, error}` in words for the owner. */
	fun answer(ask: JSONObject): JSONObject = try {
		when (ask.opt("op")) {
			"home" -> home()
			"brand" -> brand()
			"chats" -> chats(word(ask, "agent"))
			"chat" -> chat(word(ask, "agent"), if (ask.has("session")) session(ask) else null)
			"send" -> send(word(ask, "agent"), if (ask.has("session")) session(ask) else null, said(ask, "text"))
			"decide" -> decide(word(ask, "id"), ask.opt("allow") as? Boolean ?: throw Refused(UNKNOWN))
			"answer" -> reply((ask.opt("id") as? Number)?.toLong() ?: throw Refused(UNKNOWN), said(ask, "text"))
			else -> throw Refused(UNKNOWN)
		}.put("ok", true)
	} catch (e: Refused) {
		refusal(e.message!!)
	}

	private fun home(): JSONObject {
		val (sidebar, all, running, open, asked) = together("/ui/sidebar", "/agents", "/tasks?status=running&limit=100", "/approvals", "/questions?status=open&limit=20")
		val order = (sidebar as? JSONObject)?.optJSONArray("agentOrder")?.let { a -> (0 until a.length()).map { a.opt(it) } } ?: emptyList()
		val listed = objects(all)
		val names = listed.mapNotNull { a -> a.text("id")?.let { id -> a.text("name")?.let { id to it } } }.toMap()
		val busy = objects(running).map { it.optString("agent") }.toSet()
		// The main agent first, then in the owner's order, as the app lists them.
		val agents = listed.sortedBy { a ->
			if (a.optBoolean("main", false)) -1 else order.indexOf(a.text("id")).let { if (it < 0) Int.MAX_VALUE else it }
		}.mapNotNull { a ->
			val id = a.text("id") ?: return@mapNotNull null
			JSONObject().put("id", id).put("busy", id in busy).put("face", faceOf(id, a.optBoolean("main", false), a.text("shape"))).also { out -> a.text("color")?.let { out.put("color", it) }; names[id]?.let { out.put("name", it) } }
		}
		val approvals = objects(open).mapNotNull(::approval)
		val questions = objects(asked).mapNotNull(::question)
		return JSONObject().put("agents", JSONArray(agents)).put("asks", JSONArray((approvals + questions).onEach { ask -> names[ask.getString("agent")]?.let { ask.put("name", it) } }))
	}

	/** What the owner calls the app and its logo (Settings > General > Appearance > Branding). */
	private fun brand(): JSONObject {
		val brand = (get("/ui/brand") as? JSONObject)?.optJSONObject("brand") ?: JSONObject()
		val logo = brand.text("logo")?.takeIf { it.length <= LOGO }
		return JSONObject().put("name", brand.text("name") ?: "Pine").put("bare", logo != null && brand.text("show") == "logo").also { out -> logo?.let { out.put("logo", it) } }
	}

	private fun approval(a: JSONObject): JSONObject? {
		val id = a.text("id") ?: return null
		val details = a.optJSONObject("details") ?: JSONObject()
		val code = details.text("code")
		return JSONObject()
			.put("kind", "approval")
			.put("id", id)
			.put("agent", a.text("agent") ?: "")
			.put("text", clip(details.text("headline") ?: a.text("summary") ?: ""))
			.put("why", clip(a.text("why") ?: ""))
			.put("critical", a.optBoolean("critical", false))
			.put("phone", onPhone(a))
			.also { out ->
				details.text("said")?.let { out.put("said", clip(it)) }
				details.text("does")?.let { out.put("does", clip(it)) }
				code?.let { out.put("code", clip(it)) }
			}
	}

	/** Whether a yes to it is for the phone alone: it needs something typed in, or is longer than the watch shows. */
	private fun onPhone(a: JSONObject): Boolean {
		val details = a.optJSONObject("details") ?: JSONObject()
		val shown = listOf(details.text("headline") ?: a.text("summary"), details.text("code"), details.text("said"), details.text("does"), a.text("why"))
		return (a.optJSONArray("inputs")?.length() ?: 0) > 0 || (a.optJSONArray("choices")?.length() ?: 0) > 0 || shown.any { it != null && size(it) > TEXT }
	}

	private fun question(q: JSONObject): JSONObject? {
		val id = (q.opt("id") as? Number)?.toLong() ?: return null
		return JSONObject()
			.put("kind", "question")
			.put("id", id)
			.put("agent", q.text("agent") ?: "")
			.put("text", clip(plainText(q.text("question") ?: "")))
			.put("options", JSONArray(objects(q.optJSONArray("options")).mapNotNull { it.text("label") }))
			.put("many", q.optBoolean("multiSelect", false))
	}

	/** An agent's chats, the newest first: never one of outsiders, or put away. */
	private fun chatsOf(agent: String, listed: Any = get(chatsUrl(agent))): List<JSONObject> = objects(listed)
		.filter { c -> c.text("session").let { it != null && !it.endsWith(OUTSIDE) } && !c.has("archived") }
		.sortedByDescending { it.optLong("last") }

	private fun titleOf(chat: JSONObject?): String = clip(chat?.text("name") ?: chat?.text("topic") ?: "", 80)

	private fun chats(agent: String): JSONObject = JSONObject().put("chats", JSONArray(chatsOf(agent).take(CHATS).map { c ->
		JSONObject().put("session", c.getString("session")).put("title", titleOf(c)).put("busy", c.optBoolean("working", false))
	}))

	/** A chat's latest messages: the one named, else the agent's latest, else (`session` left out) none yet. */
	private fun chat(agent: String, named: String?): JSONObject {
		fun said(session: String) = "/tasks?agent=${part(agent)}&session=${part(session)}&limit=$MESSAGES"
		// Side by side where the chat is known already.
		val both = named?.let { together(chatsUrl(agent), said(it)) }
		val chats = both?.let { chatsOf(agent, it[0]) } ?: chatsOf(agent)
		val at = if (named != null) chats.find { it.text("session") == named } else chats.firstOrNull()
		val session = named ?: at?.text("session") ?: return JSONObject().put("title", "").put("busy", false).put("messages", JSONArray())
		val found = JSONObject().put("session", session).put("title", titleOf(at))
		// The newest first, as the daemon lists them: what no longer fits is the oldest.
		var left = CHAT
		var busy = false
		val out = mutableListOf<JSONObject>()
		fun add(task: Long, who: String, text: String?) {
			val shown = clip(plainText(text ?: ""))
			if (shown.isEmpty() || shown == "NO_REPLY" || left <= 0) return
			left -= size(shown)
			out.add(JSONObject().put("id", "$task-$who").put("who", who).put("text", shown))
		}
		for (t in objects(both?.get(1) ?: get(said(session)))) {
			val id = t.optLong("id")
			when (t.text("status")) {
				// A message that went into work under way has no answer of its own.
				"done" -> if (t.optJSONObject("meta")?.has("steered") != true) add(id, "agent", t.text("result"))
				"failed" -> add(id, "error", t.text("error"))
				"pending", "running" -> busy = true
			}
			if (t.text("kind") == "prompt") add(id, "you", t.optJSONObject("meta")?.text("body") ?: t.text("prompt"))
		}
		return found.put("busy", busy).put("messages", JSONArray(out.reversed()))
	}

	private fun send(agent: String, session: String?, text: String): JSONObject {
		val to = session ?: fresh()
		post("/agents/${part(agent)}/prompt", JSONObject().put("prompt", text).put("session", to).put("wait", false).put("whenBusy", "steer"))
		return JSONObject().put("session", to)
	}

	/** One yes or no, never "always": a standing permission is given where all of it can be read. */
	private fun decide(id: String, allow: Boolean): JSONObject {
		if (allow) {
			val asked = objects(get("/approvals")).find { it.text("id") == id } ?: throw Refused(SETTLED)
			if (onPhone(asked)) throw Refused("Answer this one on your phone or computer.")
		}
		val r = post("/approvals/${part(id)}", JSONObject().put("allow", allow).put("always", false))
		if ((r as? JSONObject)?.optBoolean("decided", false) != true) throw Refused(SETTLED)
		return JSONObject()
	}

	private fun reply(id: Long, text: String): JSONObject {
		val r = post("/questions/$id/answer", JSONObject().put("answer", text))
		if ((r as? JSONObject)?.optBoolean("decided", false) != true) throw Refused(SETTLED)
		return JSONObject()
	}

	private fun get(url: String): Any = done(call("GET", url, null))

	/** Several at once: the way to the computer is long, and each waits for its own answer only. */
	private fun together(vararg urls: String): List<Any> =
		urls.map { url -> FutureTask { call("GET", url, null) }.also { thread(isDaemon = true, name = "pine-watch-call", block = it::run) } }.map { done(it.get()) }

	private fun chatsUrl(agent: String) = "/agents/${part(agent)}/sessions"
	private fun post(url: String, body: JSONObject): Any = done(call("POST", url, body))

	private fun done(r: CallResult): Any {
		if (r.ok) return r.data
		throw Refused((r.data as? JSONObject)?.text("error")?.let { clip(it, 300) } ?: "Pine did not answer.")
	}

	/** A conversation's name: never one that holds what others wrote (`~u`). */
	private fun session(ask: JSONObject): String = word(ask, "session").also { if (it.endsWith(OUTSIDE)) throw Refused(UNKNOWN) }

	private fun word(ask: JSONObject, key: String): String = ask.text(key)?.takeIf { size(it) <= 200 } ?: throw Refused(UNKNOWN)

	private fun said(ask: JSONObject, key: String): String {
		val text = (ask.text(key) ?: "").trim()
		if (text.isEmpty()) throw Refused("There is nothing to send.")
		if (size(text) > SAID) throw Refused("That is too long to send from the watch.")
		return text
	}

	companion object {
		private const val OUTSIDE = "~u"
		private const val UNKNOWN = "The phone does not know this request. Update Pine on both."
		private const val SETTLED = "This was answered already."

		fun refusal(message: String): JSONObject = JSONObject().put("ok", false).put("error", message)
	}
}

private fun objects(list: Any?): List<JSONObject> = (list as? JSONArray)?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } } ?: emptyList()

private fun JSONObject.text(key: String): String? = (opt(key) as? String)?.takeIf { it.isNotEmpty() }

/** One part of a path or a query, with every character that is not a letter, a digit, `-`, `.` or `_` written as `%XX`. */
private fun part(text: String): String = URLEncoder.encode(text, "UTF-8").replace("+", "%20").replace("*", "%2A")

private val FACES = listOf("pine", "acorn", "mushroom", "leaf", "owl", "sprout", "log", "stone", "mountain", "cabin")

/** The shape of an agent's avatar: `faceOf` of desktop/src/components/agent-face.tsx. */
private fun faceOf(id: String, main: Boolean, shape: String?): String {
	if (shape in FACES) return shape!!
	if (main) return FACES[0]
	val n = id.codePoints().toArray().fold(0u) { n, c -> n * 31u + c.toUInt() }
	return FACES[1 + (n % (FACES.size - 1).toUInt()).toInt()]
}

private fun size(text: String): Int = text.codePointCount(0, text.length)

private fun clip(text: String, max: Int = TEXT): String = if (size(text) <= max) text else text.substring(0, text.offsetByCodePoints(0, max)).trimEnd() + "…"

private val MARKS = listOf(
	Regex("(?m)^[ \\t]*```[^\\n]*\\n?") to "",
	Regex("!?\\[([^\\]\\n]*)\\]\\([^)\\n]*\\)") to "$1",
	Regex("(?m)^#{1,6}[ \\t]+") to "",
	Regex("\\*\\*([^*\\n]+)\\*\\*") to "$1",
	Regex("`([^`\\n]+)`") to "$1",
	Regex("(?m)^[ \\t]*[-*][ \\t]+") to "• ",
	Regex("\\n{3,}") to "\n\n",
)

/** A row of a table as its cells in a line, none for the rule under its head; any other line as it is. */
private fun row(line: String): String? {
	val t = line.trim()
	if (t.length < 3 || !t.startsWith("|") || !t.endsWith("|")) return line
	if (t.all { it in "|-: " }) return null
	return t.split("|").map { it.trim() }.filter { it.isNotEmpty() }.joinToString(" · ")
}

/** Markdown as plain text: a watch has no room for its marks. */
internal fun plainText(text: String): String = MARKS.fold(text.split("\n").mapNotNull(::row).joinToString("\n")) { s, (find, put) -> find.replace(s, put) }.trim()
