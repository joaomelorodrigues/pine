// BroadcastReceiver handling inline notification actions (Approve / Always here / Deny,
// Quick Choices, and RemoteInput Quick Reply) directly in the background without opening Pine.
// Signs & E2E-seals the action and POSTs it to `<service>/push/action` (~150 ms via the Mac's
// hibernating WebSocket). Falls back gracefully to opening Pine if the Mac is offline.
package dev.pmndre.pine

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import pine.mobile.core.PushEnvelope
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PineNotifyActionReceiver : BroadcastReceiver() {
	override fun onReceive(context: Context, intent: Intent) {
		val actionName = intent.action ?: return
		val alertId = intent.getStringExtra(EXTRA_ALERT_ID) ?: ""
		val machineId = intent.getStringExtra(EXTRA_MACHINE_ID) ?: ""
		val agent = intent.getStringExtra(EXTRA_AGENT) ?: ""
		val session = intent.getStringExtra(EXTRA_SESSION) ?: "main"
		val approvalId = intent.getStringExtra(EXTRA_APPROVAL_ID)
		val questionId = intent.getIntExtra(EXTRA_QUESTION_ID, -1)

		val actionJson = when (actionName) {
			ACTION_APPROVAL -> {
				if (approvalId.isNullOrBlank()) return
				JSONObject()
					.put("kind", "approval")
					.put("id", approvalId)
					.put("allow", intent.getBooleanExtra(EXTRA_ALLOW, false))
					.put("always", intent.getBooleanExtra(EXTRA_ALWAYS, false))
			}
			ACTION_QUESTION -> {
				if (questionId < 0) return
				val replyText = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(PineNotifier.KEY_QUICK_REPLY)?.toString()?.trim()
				val answer = replyText?.ifBlank { null } ?: intent.getStringExtra(EXTRA_ANSWER)?.trim()
				if (answer.isNullOrBlank()) return
				JSONObject()
					.put("kind", "question")
					.put("id", questionId)
					.put("answer", answer)
			}
			ACTION_REPLY -> {
				val replyText = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(PineNotifier.KEY_QUICK_REPLY)?.toString()?.trim()
				if (replyText.isNullOrBlank() || agent.isBlank()) return
				JSONObject()
					.put("kind", "reply")
					.put("agent", agent)
					.put("session", session)
					.put("text", replyText)
			}
			else -> return
		}

		val pending = goAsync()
		val appCtx = context.applicationContext
		executor.execute {
			try {
				val route = PushStore.hostRoute(appCtx, machineId)
				if (route == null) {
					openFallback(appCtx, machineId, agent, session, approvalId, questionId.takeIf { it >= 0 }, alertId)
					return@execute
				}
				val deviceKey = PushStore.deviceKey(appCtx)
				val body = PushEnvelope.buildSignedActionRequest(
					deviceKey = deviceKey,
					hostPushKey = route.hostPushKey,
					machineId = route.machineId,
					action = actionJson,
				)
				val req = Request.Builder()
					.url("${route.service.trimEnd('/')}/push/action")
					.post(body.toString().toRequestBody(JSON_MEDIA))
					.build()
				val ok = runCatching {
					http.newCall(req).execute().use { res ->
						// 200 (executed) or 409 (already decided/answered elsewhere): notification is done.
						res.code == 200 || res.code == 409
					}
				}.getOrDefault(false)

				if (ok && alertId.isNotBlank()) {
					PineNotifier.dismiss(appCtx, alertId)
				} else if (!ok) {
					// Host offline or transient error: open Pine directly to the target conversation/approval.
					openFallback(appCtx, machineId, agent, session, approvalId, questionId.takeIf { it >= 0 }, alertId)
				}
			} finally {
				pending.finish()
			}
		}
	}

	private fun openFallback(
		context: Context,
		machineId: String,
		agent: String,
		session: String,
		approvalId: String?,
		questionId: Int?,
		alertId: String,
	) {
		val launch = Intent(context, MainActivity::class.java).apply {
			flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
			putExtra(PineNotifier.EXTRA_TAP, true)
			putExtra(PineNotifier.EXTRA_MACHINE_ID, machineId)
			putExtra(PineNotifier.EXTRA_AGENT, agent)
			putExtra(PineNotifier.EXTRA_SESSION, session)
			putExtra(PineNotifier.EXTRA_ALERT_ID, alertId)
			if (approvalId != null) putExtra(PineNotifier.EXTRA_APPROVAL_ID, approvalId)
			if (questionId != null) putExtra(PineNotifier.EXTRA_QUESTION_ID, questionId)
		}
		runCatching { context.startActivity(launch) }
	}

	companion object {
		const val ACTION_APPROVAL = "dev.pmndre.pine.action.APPROVAL"
		const val ACTION_QUESTION = "dev.pmndre.pine.action.QUESTION"
		const val ACTION_REPLY = "dev.pmndre.pine.action.REPLY"

		const val EXTRA_ALERT_ID = "alert_id"
		const val EXTRA_NOTIF_ID = "notif_id"
		const val EXTRA_MACHINE_ID = "machine_id"
		const val EXTRA_APPROVAL_ID = "approval_id"
		const val EXTRA_QUESTION_ID = "question_id"
		const val EXTRA_ALLOW = "allow"
		const val EXTRA_ALWAYS = "always"
		const val EXTRA_ANSWER = "answer"
		const val EXTRA_AGENT = "agent"
		const val EXTRA_SESSION = "session"

		private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
		private val executor = Executors.newSingleThreadExecutor()
		private val http = OkHttpClient.Builder()
			.connectTimeout(5, TimeUnit.SECONDS)
			.readTimeout(9, TimeUnit.SECONDS)
			.writeTimeout(5, TimeUnit.SECONDS)
			.build()
	}
}
