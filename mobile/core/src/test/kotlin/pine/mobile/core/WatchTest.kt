package pine.mobile.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.jupiter.api.TestFactory
import kotlin.test.assertTrue

class WatchTest {
	@TestFactory
	fun `what the watch may ask`() = replay("watch") { case ->
		val daemon = case.getJSONObject("daemon")
		val posts = JSONArray()
		val desk = WatchDesk({ "fresh" }) { method, url, body ->
			if (method == "POST") posts.put(JSONObject().put("url", url).put("body", body))
			daemon.opt(url)?.let { CallResult(true, 200, it) } ?: CallResult(false, 404, JSONObject().put("error", "not found"))
		}
		val answer = desk.answer(case.getJSONObject("ask"))
		assertTrue(case.getJSONObject("expect").similar(answer), "answered $answer")
		assertTrue(case.getJSONArray("posts").similar(posts), "posted $posts")
	}
}
