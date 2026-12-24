// Native Android notification renderer:
// - 4 NotificationChannels (`pine_approvals`, `pine_questions`, `pine_done`, `pine_live`)
// - Rich `MessagingStyle` with per-agent colored circular monogram avatar `Person`
// - Lock-screen privacy (`VISIBILITY_PRIVATE` + generic redacted public version)
// - Inline actions (`Allow` / `Always here` / `Deny`, Quick Choices, `RemoteInput` Quick Reply)
//   with `setAuthenticationRequired(true)` so device unlock is enforced
// - Android 16 (API 36) promoted Live Updates via `Notification.ProgressStyle` (single run) and
//   `Notification.BigTextStyle` (consolidated multi-run), with graceful fallback on API 26-35
package dev.pmndre.pine

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONObject
import kotlin.math.abs

object PineNotifier {
	const val CHANNEL_APPROVALS = "pine_approvals"
	const val CHANNEL_QUESTIONS = "pine_questions"
	const val CHANNEL_DONE = "pine_done"
	const val CHANNEL_LIVE = "pine_live"

	const val KEY_QUICK_REPLY = "pine_quick_reply_text"

	const val EXTRA_TAP = "pine_notify_tap"
	const val EXTRA_MACHINE_ID = "pine_machine_id"
	const val EXTRA_AGENT = "pine_agent"
	const val EXTRA_SESSION = "pine_session"
	const val EXTRA_APPROVAL_ID = "pine_approval_id"
	const val EXTRA_QUESTION_ID = "pine_question_id"
	const val EXTRA_ALERT_ID = "pine_alert_id"

	private const val SUMMARY_ID_BASE = 700_000
	private val AUTO_SESSION_RE = Regex("^s[0-9a-z]{6,10}$")

	private fun displaySessionLabel(sessionTitle: String, session: String, includeMain: Boolean = false): String {
		val title = sessionTitle.trim()
		if (title.isNotEmpty() && title != "new conversation" && !AUTO_SESSION_RE.matches(title)) {
			if (title != "main" || includeMain) return title
		}
		val raw = session.trim()
		if (raw.isEmpty() || AUTO_SESSION_RE.matches(raw)) return ""
		if (raw == "main" && !includeMain) return ""
		return raw
	}

	private fun runDisplayLabel(run: LiveRunEntry, sameAgent: Boolean): String {
		val sessionLabel = displaySessionLabel(run.sessionTitle, run.session, includeMain = sameAgent)
		return when {
			sameAgent && sessionLabel.isNotBlank() -> sessionLabel
			sameAgent -> run.name
			sessionLabel.isNotBlank() -> "${run.name} · $sessionLabel"
			else -> run.name
		}
	}

	/** Ensures all 4 notification channels exist (safe to call repeatedly; user customizations are preserved by Android). */
	fun ensureChannels(context: Context) {
		val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
		val channels = listOf(
			NotificationChannel(CHANNEL_APPROVALS, "Approvals", NotificationManager.IMPORTANCE_HIGH).apply {
				description = "Tool and command approvals waiting on your decision"
				enableVibration(true)
				setShowBadge(true)
				lockscreenVisibility = Notification.VISIBILITY_PRIVATE
			},
			NotificationChannel(CHANNEL_QUESTIONS, "Questions", NotificationManager.IMPORTANCE_HIGH).apply {
				description = "Questions asked by your agents"
				enableVibration(true)
				setShowBadge(true)
				lockscreenVisibility = Notification.VISIBILITY_PRIVATE
			},
			NotificationChannel(CHANNEL_DONE, "Completed turns", NotificationManager.IMPORTANCE_DEFAULT).apply {
				description = "Finished agent turns and error alerts"
				setShowBadge(true)
				lockscreenVisibility = Notification.VISIBILITY_PRIVATE
			},
			NotificationChannel(CHANNEL_LIVE, "Live activity", NotificationManager.IMPORTANCE_LOW).apply {
				description = "Ongoing progress for active agent runs, goals, and swarms"
				setShowBadge(false)
				setSound(null, null)
				enableVibration(false)
				lockscreenVisibility = Notification.VISIBILITY_PUBLIC
			},
		)
		nm.createNotificationChannels(channels)
	}

	/** Whether Android 16 promoted Live Updates are permitted by the OS/user. */
	fun canPostPromoted(context: Context): Boolean {
		if (Build.VERSION.SDK_INT < 36) return false
		val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
		return runCatching { nm.canPostPromotedNotifications() }.getOrDefault(false)
	}

	/** Renders a decrypted `PushAlertPayload` with MessagingStyle, avatar, inline actions, and grouping. */
	fun showAlert(context: Context, payload: JSONObject) {
		ensureChannels(context)
		val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

		val category = payload.optString("category", "done")
		val alertId = payload.optString("id", "pine:${System.currentTimeMillis()}")
		val groupId = payload.optString("groupId", "pine:main")
		val agent = payload.optString("agent", "Pine").ifBlank { "Pine" }
		// What the owner calls it is for the screen: a tap and an answer go by `agent`.
		val agentName = payload.optString("agentName", "").ifBlank { agent }
		val agentInitials = payload.optString("agentInitials", "").ifBlank { initialsOf(agentName) }
		val accentColor = parseAccentColor(payload.optString("agentColor", ""), agent)
		val session = payload.optString("session", "main")
		val sessionTitle = payload.optString("sessionTitle", "")
		val title = payload.optString("title", "Pine")
		val subtitle = payload.optString("subtitle", "")
		val body = payload.optString("body", "")
		val warning = payload.optString("warning", "")
		val critical = payload.optBoolean("critical", false)
		val badge = payload.optInt("badge", 0)
		val machineId = payload.optString("machineId", "")
		val approvalId = payload.optString("approvalId", "")
		val questionId = if (payload.has("questionId") && !payload.isNull("questionId")) payload.optInt("questionId", -1) else -1
		val ts = payload.optLong("ts", System.currentTimeMillis())

		val channelId = when (category) {
			"approval" -> CHANNEL_APPROVALS
			"question" -> CHANNEL_QUESTIONS
			else -> CHANNEL_DONE
		}

		val sessionLabel = displaySessionLabel(
			sessionTitle.ifBlank { if (warning.isBlank() && !subtitle.contains(" · ")) subtitle else "" },
			session,
		)
		val headerTitle = when {
			category == "test" -> title.ifBlank { "Pine" }
			sessionLabel.isNotBlank() -> "$agentName · $sessionLabel"
			else -> agentName
		}

		val night = isNightMode(context)
		val amberColor = if (night) Color.parseColor("#FBBF24") else Color.parseColor("#B45309")
		val redColor = if (night) Color.parseColor("#F87171") else Color.parseColor("#DC2626")
		val messageText: CharSequence = when (category) {
			"approval" -> {
				val prefix = when {
					warning.isNotBlank() && critical -> "$warning approval"
					warning.isNotBlank() -> "Approval · $warning"
					critical -> "Critical approval"
					else -> "Approval"
				}
				val prefixColor = if (critical) redColor else amberColor
				SpannableStringBuilder().apply {
					appendStyled(this, "$prefix: ", StyleSpan(Typeface.BOLD), ForegroundColorSpan(prefixColor))
					append(body.ifBlank { "Needs your approval." })
				}
			}
			"question" -> {
				val qHeader = title.substringAfter(" asks · ", "").trim()
				val prefix = if (qHeader.isNotBlank()) "Question ($qHeader): " else "Question: "
				SpannableStringBuilder().apply {
					appendStyled(this, prefix, StyleSpan(Typeface.BOLD), ForegroundColorSpan(amberColor))
					append(body.ifBlank { "Has a question for you." })
				}
			}
			"error" -> SpannableStringBuilder().apply {
				appendStyled(this, "Error: ", StyleSpan(Typeface.BOLD), ForegroundColorSpan(redColor))
				append(body.ifBlank { "Stopped with an error." })
			}
			else -> body.ifBlank { title }
		}

		val isThreadable = category == "done" || category == "error"
		val notifyTag = if (isThreadable) "conv:$groupId" else alertId
		val notifId = stableId(notifyTag)
		val contentIntent = tapPendingIntent(
			context = context,
			requestCode = notifId,
			machineId = machineId,
			agent = agent,
			session = session,
			approvalId = approvalId.ifBlank { null },
			questionId = questionId.takeIf { it >= 0 },
			alertId = notifyTag,
		)

		val avatarIcon = buildAvatarIcon(context, agentInitials, accentColor)
		val sender = Person.Builder()
			.setKey("agent:$groupId")
			.setName(headerTitle)
			.setIcon(avatarIcon)
			.build()

		val messagingStyle = NotificationCompat.MessagingStyle(Person.Builder().setName("You").build())
			.setGroupConversation(false)
		if (isThreadable) {
			val existing = runCatching { nm.activeNotifications }.getOrNull()
				?.firstOrNull { it.tag == notifyTag && it.id == notifId }
				?.notification
			val prevStyle = existing?.let {
				runCatching { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }.getOrNull()
			}
			val prevMessages = prevStyle?.messages
				?.filter { msg ->
					val msgText = msg.text?.toString() ?: ""
					!(msg.timestamp == ts && msgText == messageText.toString())
				}
				?.takeLast(5)
				.orEmpty()
			for (msg in prevMessages) {
				val prevText = msg.text ?: continue
				messagingStyle.addMessage(prevText, msg.timestamp, sender)
			}
		}
		messagingStyle.addMessage(messageText, ts, sender)

		// Safe redacted lock-screen notification (never leaks commands, prompts, or answers before unlock).
		val publicVersion = NotificationCompat.Builder(context, channelId)
			.setSmallIcon(R.drawable.ic_stat_pine)
			.setColor(accentColor)
			.setContentTitle("Pine")
			.setContentText(
				when (category) {
					"approval" -> "Approval needed"
					"question" -> "New question"
					"error" -> "Agent stopped with an error"
					else -> "New notification"
				},
			)
			.build()

		val builder = NotificationCompat.Builder(context, channelId)
			.setSmallIcon(R.drawable.ic_stat_pine)
			.setColor(accentColor)
			.setContentTitle(headerTitle)
			.setContentText(messageText)
			.setStyle(messagingStyle)
			.setCategory(if (category == "approval" || category == "question") NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_MESSAGE)
			.setPriority(if (category == "approval" || category == "question") NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
			.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
			.setPublicVersion(publicVersion)
			.setAutoCancel(true)
			.setWhen(ts)
			.setShowWhen(true)
			.setGroup("pine:$groupId")
			.setContentIntent(contentIntent)
			.apply {
				if (badge > 0) setNumber(badge)
			}

		val canRunInline = machineId.isNotBlank() && PushStore.hostRoute(context, machineId) != null

		// 1. Approval inline action buttons (Allow / Always here / Deny) with unlock required.
		val actions = payload.optJSONArray("actions")
		if (category == "approval" && approvalId.isNotBlank() && actions != null && actions.length() > 0 && canRunInline) {
			for (i in 0 until minOf(actions.length(), 3)) {
				val item = actions.optJSONObject(i) ?: continue
				val label = item.optString("label", "").ifBlank { continue }
				val allow = item.optBoolean("allow", false)
				val always = item.optBoolean("always", false)
				val intent = Intent(context, PineNotifyActionReceiver::class.java).apply {
					action = PineNotifyActionReceiver.ACTION_APPROVAL
					putExtra(PineNotifyActionReceiver.EXTRA_ALERT_ID, alertId)
					putExtra(PineNotifyActionReceiver.EXTRA_NOTIF_ID, notifId)
					putExtra(PineNotifyActionReceiver.EXTRA_MACHINE_ID, machineId)
					putExtra(PineNotifyActionReceiver.EXTRA_APPROVAL_ID, approvalId)
					putExtra(PineNotifyActionReceiver.EXTRA_ALLOW, allow)
					putExtra(PineNotifyActionReceiver.EXTRA_ALWAYS, always)
					putExtra(PineNotifyActionReceiver.EXTRA_AGENT, agent)
					putExtra(PineNotifyActionReceiver.EXTRA_SESSION, session)
				}
				val pi = PendingIntent.getBroadcast(
					context,
					stableId("$alertId:act:$i"),
					intent,
					PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
				)
				val action = NotificationCompat.Action.Builder(0, label, pi)
					.setAuthenticationRequired(true)
					.setShowsUserInterface(false)
					.build()
				builder.addAction(action)
			}
		}

		// 2. Question inline quick choices (up to 3 short options) + RemoteInput Quick Reply.
		if (category == "question" && questionId >= 0 && canRunInline) {
			val choices = payload.optJSONArray("choices")
			val maxButtons = if (choices != null) minOf(choices.length(), 2) else 0
			// Reserve 1 slot for Quick Reply if 3 choices wouldn't leave room, or show all 3 choices when <= 3.
			val choiceCount = if (choices != null && choices.length() in 2..3) minOf(choices.length(), 2) else maxButtons
			if (choices != null && choices.length() in 2..3) {
				// Show up to 2 direct choice buttons + Reply (or 3 if no Reply needed; Android shows max 3 actions).
				val directCount = if (choices.length() == 3) 2 else choices.length()
				for (i in 0 until directCount) {
					val label = choices.optString(i, "").ifBlank { continue }
					val intent = Intent(context, PineNotifyActionReceiver::class.java).apply {
						action = PineNotifyActionReceiver.ACTION_QUESTION
						putExtra(PineNotifyActionReceiver.EXTRA_ALERT_ID, alertId)
						putExtra(PineNotifyActionReceiver.EXTRA_NOTIF_ID, notifId)
						putExtra(PineNotifyActionReceiver.EXTRA_MACHINE_ID, machineId)
						putExtra(PineNotifyActionReceiver.EXTRA_QUESTION_ID, questionId)
						putExtra(PineNotifyActionReceiver.EXTRA_ANSWER, label)
						putExtra(PineNotifyActionReceiver.EXTRA_AGENT, agent)
						putExtra(PineNotifyActionReceiver.EXTRA_SESSION, session)
					}
					val pi = PendingIntent.getBroadcast(
						context,
						stableId("$alertId:choice:$i"),
						intent,
						PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
					)
					builder.addAction(
						NotificationCompat.Action.Builder(0, label, pi)
							.setAuthenticationRequired(true)
							.setShowsUserInterface(false)
							.build(),
					)
				}
			}
			// Quick Reply via RemoteInput (allows answering free-form or typing choice #3).
			builder.addAction(
				buildQuickReplyAction(
					context = context,
					alertId = notifyTag,
					notifId = notifId,
					machineId = machineId,
					agent = agent,
					agentName = agentName,
					session = session,
					questionId = questionId,
					label = if (choiceCount > 0) "Other…" else "Reply",
				),
			)
		} else if (payload.optBoolean("quickReply", false) && canRunInline && (category == "done" || category == "error")) {
			// 3. Done / Error turns: direct Quick Reply right from the notification shade.
			builder.addAction(
				buildQuickReplyAction(
					context = context,
					alertId = notifyTag,
					notifId = notifId,
					machineId = machineId,
					agent = agent,
					agentName = agentName,
					session = session,
					questionId = null,
					label = "Reply",
				),
			)
		}

		nm.notify(notifyTag, notifId, builder.build())

		// Post/update group summary for clean Android notification bundling per conversation.
		val summaryId = SUMMARY_ID_BASE + (abs(groupId.hashCode()) % 100_000)
		val summaryPublic = NotificationCompat.Builder(context, channelId)
			.setSmallIcon(R.drawable.ic_stat_pine)
			.setColor(accentColor)
			.setContentTitle("Pine")
			.setContentText("New activity")
			.build()
		val summary = NotificationCompat.Builder(context, channelId)
			.setSmallIcon(R.drawable.ic_stat_pine)
			.setColor(accentColor)
			.setContentTitle(headerTitle)
			.setContentText(messageText)
			.setGroup("pine:$groupId")
			.setGroupSummary(true)
			.setAutoCancel(true)
			.setOnlyAlertOnce(true)
			.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
			.setPublicVersion(summaryPublic)
			.setContentIntent(contentIntent)
			.build()
		nm.notify("group:$groupId", summaryId, summary)
	}

	/** Cancels a delivered notification silently (e.g. when resolved from Desktop, TUI, or Telegram). */
	fun dismiss(context: Context, alertId: String) {
		val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
		val targetId = stableId(alertId)
		val active = nm.activeNotifications
		val targetGroup = active
			.firstOrNull { it.tag == alertId && it.id == targetId }
			?.notification?.group
		nm.cancel(alertId, targetId)
		if (targetGroup != null) {
			val hasOtherChildren = active.any {
				it.notification?.group == targetGroup &&
					!(it.tag == alertId && it.id == targetId) &&
					(it.notification.flags and Notification.FLAG_GROUP_SUMMARY) == 0
			}
			if (!hasOtherChildren) {
				for (s in active) {
					if (s.notification?.group == targetGroup && (s.notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) {
						nm.cancel(s.tag, s.id)
					}
				}
			}
		}
	}

	private data class LiveRunEntry(
		val agent: String,
		val name: String,
		val agentInitials: String,
		val agentColor: String,
		val session: String,
		val sessionTitle: String = "",
		val status: String,
		val phase: String,
		val step: Int,
		val total: Int,
		val detail: String,
		val startedAt: Long,
	)

	private fun parseRunEntries(array: org.json.JSONArray?, fallbackStartedAt: Long): List<LiveRunEntry> {
		if (array == null) return emptyList()
		val out = mutableListOf<LiveRunEntry>()
		for (i in 0 until array.length()) {
			val item = array.optJSONObject(i) ?: continue
			val runAgent = item.optString("agent", "Pine").ifBlank { "Pine" }
			val runName = item.optString("agentName", "").ifBlank { runAgent }
			out.add(
				LiveRunEntry(
					agent = runAgent,
					name = runName,
					agentInitials = item.optString("agentInitials", "").ifBlank { initialsOf(runName) },
					agentColor = item.optString("agentColor", ""),
					session = item.optString("session", "main"),
					sessionTitle = item.optString("sessionTitle", ""),
					status = item.optString("status", "running"),
					phase = item.optString("phase", ""),
					step = item.optInt("step", -1),
					total = item.optInt("total", -1),
					detail = item.optString("detail", ""),
					startedAt = item.optLong("startedAt", fallbackStartedAt),
				),
			)
		}
		return out
	}

	/**
	 * Renders or ends consolidated live progress notifications.
	 * Promotable runs (structured progress or attention) render in a single Android 16+ promoted
	 * Live Update (`ProgressStyle` for 1 run, styled `BigTextStyle` for 2+ runs). Plain working
	 * runs (> 5 s) are kept separate and rendered in a quiet collapsible non-promoted notification
	 * group under Silent, with one clickable child per session. Both zones update independently and
	 * never duplicate a run.
	 */
	fun showLiveUpdate(context: Context, payload: JSONObject) {
		ensureChannels(context)
		val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
		val liveId = payload.optString("id", "live:active")
		val notifId = stableId(liveId)
		val status = payload.optString("status", "running")
		val runsJson = payload.optJSONArray("runs")
		val quietRunsJson = payload.optJSONArray("quietRuns")
		val promoted = payload.optBoolean("promoted", true)
		val activeCount = payload.optInt("activeCount", if (promoted) (runsJson?.length() ?: 1) else 0).coerceAtLeast(0)
		val quietCount = payload.optInt("quietCount", quietRunsJson?.length() ?: 0).coerceAtLeast(0)

		if (status == "done" || status == "error" || (activeCount == 0 && quietCount == 0 && (!promoted || runsJson == null))) {
			nm.cancel(liveId, notifId)
			cancelLiveBgGroup(nm, liveId)
			return
		}
		if (!PushStore.liveActivitiesEnabled(context)) return

		val agent = payload.optString("agent", "Pine").ifBlank { "Pine" }
		// What the owner calls it is for the screen: a tap and an answer go by `agent`.
		val agentName = payload.optString("agentName", "").ifBlank { agent }
		val agentInitials = payload.optString("agentInitials", "").ifBlank { initialsOf(agentName) }
		val session = payload.optString("session", "main")
		val sessionTitle = payload.optString("sessionTitle", "")
		val machineId = payload.optString("machineId", "")
		val phase = payload.optString("phase", "")
		val step = payload.optInt("step", -1)
		val total = payload.optInt("total", -1)
		val detail = payload.optString("detail", "")
		val accentColor = parseAccentColor(payload.optString("agentColor", ""), agent)
		val startedAt = payload.optLong("startedAt", System.currentTimeMillis())

		val runs = parseRunEntries(runsJson, startedAt)
		val quietRuns = parseRunEntries(quietRunsJson, startedAt)

		// 1. Quiet collapsible Silent group for plain working runs (never duplicates promoted runs).
		val effectiveQuietEntries = when {
			quietRuns.isNotEmpty() -> quietRuns
			!promoted && runs.isNotEmpty() -> runs
			!promoted && quietCount > 0 -> listOf(
				LiveRunEntry(
					agent = agent,
					name = agentName,
					agentInitials = agentInitials,
					agentColor = payload.optString("agentColor", ""),
					session = session,
					sessionTitle = sessionTitle,
					status = status,
					phase = phase,
					step = step,
					total = total,
					detail = detail,
					startedAt = startedAt,
				),
			)
			else -> emptyList()
		}
		val effectiveQuietCount = maxOf(quietCount, effectiveQuietEntries.size)
		if (effectiveQuietEntries.isNotEmpty()) {
			val quietColor = parseAccentColor(effectiveQuietEntries[0].agentColor, effectiveQuietEntries[0].agent)
			val quietStartedAt = effectiveQuietEntries.minOf { it.startedAt }
			showQuietLiveGroup(
				context = context,
				nm = nm,
				liveId = liveId,
				machineId = machineId,
				entries = effectiveQuietEntries,
				activeCount = effectiveQuietCount,
				accentColor = quietColor,
				startedAt = quietStartedAt,
			)
		} else {
			cancelLiveBgGroup(nm, liveId)
		}

		// 2. Promoted Live Update slot for runs with structured progress or attention.
		if (!promoted || activeCount == 0) {
			nm.cancel(liveId, notifId)
			return
		}

		val contentIntent = tapPendingIntent(
			context = context,
			requestCode = notifId,
			machineId = machineId,
			agent = agent,
			session = session,
			approvalId = null,
			questionId = null,
			alertId = liveId,
		)

		if (activeCount > 1) {
			val anyApproval = status == "approval" || runs.any { it.status == "approval" }
			val anyQuestion = status == "question" || runs.any { it.status == "question" }
			val sameAgent = runs.isNotEmpty() && runs.all { it.agent == runs[0].agent }
			val title = when {
				sameAgent -> runs[0].name
				runs.isNotEmpty() -> {
					val distinctAgents = runs.map { it.name }.distinct()
					if (distinctAgents.size <= 3) distinctAgents.joinToString(" + ") else "Pine"
				}
				else -> "Pine"
			}
			val subText = when {
				anyApproval -> "$activeCount active · Approval"
				anyQuestion -> "$activeCount active · Question"
				else -> "$activeCount active"
			}
			val primaryText = formatLiveRunDetail(status, phase, step, total, detail)
			val collapsedText = "$primaryText (+${activeCount - 1} more)"
			val bigText = formatMultiRunBigText(context, runs, activeCount, sameAgent, collapsedText)
			val shortChip = when {
				anyApproval -> "Approve"
				anyQuestion -> "Question"
				else -> "$activeCount runs"
			}
			val badgeColor = if (anyApproval || anyQuestion) Color.parseColor("#F59E0B") else accentColor
			val badgeBmp = buildAvatarBitmap(context, activeCount.coerceAtMost(99).toString(), badgeColor)
			val notification = if (Build.VERSION.SDK_INT >= 36) {
				buildApi36MultiLiveUpdate(
					context = context,
					title = title,
					subText = subText,
					collapsedText = collapsedText,
					bigText = bigText,
					shortChip = shortChip,
					accentColor = badgeColor,
					largeIcon = badgeBmp,
					startedAt = startedAt,
					contentIntent = contentIntent,
				)
			} else {
				NotificationCompat.Builder(context, CHANNEL_LIVE)
					.setSmallIcon(R.drawable.ic_stat_pine)
					.setColor(badgeColor)
					.setLargeIcon(badgeBmp)
					.setContentTitle(title)
					.setSubText(subText)
					.setContentText(collapsedText)
					.setStyle(NotificationCompat.BigTextStyle().bigText(bigText))
					.setOngoing(true)
					.setOnlyAlertOnce(true)
					.setWhen(startedAt)
					.setUsesChronometer(true)
					.setContentIntent(contentIntent)
					.build()
			}
			nm.notify(liveId, notifId, notification)
			return
		}

		val subParts = mutableListOf<String>()
		if (phase.isNotBlank()) subParts.add(phase.replaceFirstChar { it.uppercase() })
		val liveSessionLabel = displaySessionLabel(sessionTitle, session)
		if (liveSessionLabel.isNotBlank()) subParts.add(liveSessionLabel)
		when (status) {
			"approval" -> subParts.add("Needs approval")
			"question" -> subParts.add("Question")
		}
		val subText = subParts.joinToString(" · ")
		val text = formatLiveRunDetail(status, phase, step, total, detail)
		val shortChip = when {
			status == "approval" -> "Approve"
			status == "question" -> "Question"
			step >= 0 && total > 0 -> "$step/$total"
			else -> agentName.take(7)
		}
		val avatarBmp = buildAvatarBitmap(context, agentInitials, accentColor)

		val notification = if (Build.VERSION.SDK_INT >= 36) {
			buildApi36LiveUpdate(
				context = context,
				title = agentName,
				subText = subText,
				text = text,
				shortChip = shortChip,
				accentColor = accentColor,
				largeIcon = avatarBmp,
				step = step,
				total = total,
				startedAt = startedAt,
				contentIntent = contentIntent,
			)
		} else {
			val indeterminate = step < 0 || total <= 0
			NotificationCompat.Builder(context, CHANNEL_LIVE)
				.setSmallIcon(R.drawable.ic_stat_pine)
				.setColor(accentColor)
				.setLargeIcon(avatarBmp)
				.setContentTitle(agentName)
				.apply { if (subText.isNotBlank()) setSubText(subText) }
				.setContentText(text)
				.setOngoing(true)
				.setOnlyAlertOnce(true)
				.setWhen(startedAt)
				.setUsesChronometer(true)
				.setProgress(if (indeterminate) 0 else total, if (indeterminate) 0 else step.coerceIn(0, total), indeterminate)
				.setContentIntent(contentIntent)
				.build()
		}
		nm.notify(liveId, notifId, notification)
	}

	private fun showQuietLiveGroup(
		context: Context,
		nm: NotificationManager,
		liveId: String,
		machineId: String,
		entries: List<LiveRunEntry>,
		activeCount: Int,
		accentColor: Int,
		startedAt: Long,
	) {
		val groupKey = "$liveId:bg"
		val keepTags = mutableSetOf<String>()
		val grouped = entries.size > 1
		val sameAgent = entries.isNotEmpty() && entries.all { it.agent == entries[0].agent }

		for (run in entries) {
			val childTag = "$liveId:bg:run:${run.agent}:${run.session}"
			val childId = stableId(childTag)
			keepTags.add(childTag)
			val runColor = parseAccentColor(run.agentColor, run.agent)
			val runDetail = formatLiveRunDetail(run.status, run.phase, run.step, run.total, run.detail)
			val childIntent = tapPendingIntent(
				context = context,
				requestCode = childId,
				machineId = machineId,
				agent = run.agent,
				session = run.session,
				approvalId = null,
				questionId = null,
				alertId = childTag,
			)
			val dupAgent = entries.count { it.agent == run.agent } > 1
			val runSessionLabel = displaySessionLabel(run.sessionTitle, run.session, includeMain = grouped && dupAgent)
			val childTitle = if (runSessionLabel.isNotBlank()) "${run.name} · $runSessionLabel" else run.name
			val child = NotificationCompat.Builder(context, CHANNEL_LIVE)
				.setSmallIcon(R.drawable.ic_stat_pine)
				.setColor(runColor)
				.setLargeIcon(buildAvatarBitmap(context, run.agentInitials, runColor))
				.setContentTitle(childTitle)
				.setContentText(runDetail)
				.setOngoing(true)
				.setOnlyAlertOnce(true)
				.setSilent(true)
				.setWhen(run.startedAt)
				.setUsesChronometer(true)
				.setContentIntent(childIntent)
				.apply {
					if (grouped) {
						setGroup(groupKey)
						setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
					}
				}
				.build()
			nm.notify(childTag, childId, child)
		}

		if (grouped) {
			val summaryTag = "$liveId:bg:summary"
			val summaryId = stableId(summaryTag)
			keepTags.add(summaryTag)
			val summaryTitle = when {
				sameAgent -> entries[0].name
				else -> {
					val distinctAgents = entries.map { it.name }.distinct()
					if (distinctAgents.size <= 3) distinctAgents.joinToString(" + ") else "Pine"
				}
			}
			val summarySub = "$activeCount running"
			val summaryText = entries.joinToString(", ") { run -> runDisplayLabel(run, sameAgent) }
			val inbox = NotificationCompat.InboxStyle().setSummaryText(summarySub)
			for (run in entries) {
				val label = runDisplayLabel(run, sameAgent)
				val runDetail = formatLiveRunDetail(run.status, run.phase, run.step, run.total, run.detail)
				val line = SpannableStringBuilder()
				appendStyled(line, label, StyleSpan(Typeface.BOLD))
				line.append("  ").append(runDetail)
				inbox.addLine(line)
			}
			if (activeCount > entries.size) {
				inbox.addLine("+${activeCount - entries.size} more")
			}
			val summary = NotificationCompat.Builder(context, CHANNEL_LIVE)
				.setSmallIcon(R.drawable.ic_stat_pine)
				.setColor(accentColor)
				.setContentTitle(summaryTitle)
				.setSubText(summarySub)
				.setContentText(summaryText)
				.setStyle(inbox)
				.setGroup(groupKey)
				.setGroupSummary(true)
				.setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
				.setOngoing(true)
				.setOnlyAlertOnce(true)
				.setSilent(true)
				.setWhen(startedAt)
				.setUsesChronometer(true)
				.build()
			nm.notify(summaryTag, summaryId, summary)
		}

		cancelLiveBgGroup(nm, liveId, keepTags)
	}

	private fun cancelLiveBgGroup(nm: NotificationManager, liveId: String, keepTags: Set<String> = emptySet()) {
		val prefix = "$liveId:bg:"
		val active = runCatching { nm.activeNotifications }.getOrNull() ?: return
		for (s in active) {
			val t = s.tag ?: continue
			if (t.startsWith(prefix) && t !in keepTags) {
				nm.cancel(t, s.id)
			}
		}
	}

	private fun formatMultiRunBigText(
		context: Context,
		runs: List<LiveRunEntry>,
		activeCount: Int,
		sameAgent: Boolean,
		fallback: String,
	): CharSequence {
		if (runs.isEmpty()) return fallback
		val night = isNightMode(context)
		val attentionColor = if (night) Color.parseColor("#FBBF24") else Color.parseColor("#B45309")
		val mutedColor = if (night) Color.parseColor("#9CA3AF") else Color.parseColor("#6B7280")
		val sb = SpannableStringBuilder()
		for ((idx, run) in runs.withIndex()) {
			if (idx > 0) sb.append('\n')
			val runAccent = readableAccent(parseAccentColor(run.agentColor, run.agent), night)
			val dotColor = if (run.status == "approval" || run.status == "question") attentionColor else runAccent
			appendStyled(sb, "● ", ForegroundColorSpan(dotColor))

			val label = runDisplayLabel(run, sameAgent)
			appendStyled(sb, label, StyleSpan(Typeface.BOLD))
			sb.append("  ")

			when (run.status) {
				"approval" -> {
					appendStyled(sb, "Needs approval", StyleSpan(Typeface.BOLD), ForegroundColorSpan(attentionColor))
					if (run.detail.isNotBlank()) sb.append(" · ").append(run.detail)
				}
				"question" -> {
					appendStyled(sb, "Question", StyleSpan(Typeface.BOLD), ForegroundColorSpan(attentionColor))
					if (run.detail.isNotBlank()) sb.append(" · ").append(run.detail)
				}
				else -> when {
					run.detail.isNotBlank() && run.step >= 0 && run.total > 0 -> {
						sb.append(run.detail).append("  ")
						appendStyled(sb, "${run.step}/${run.total}", StyleSpan(Typeface.BOLD), ForegroundColorSpan(runAccent))
					}
					run.detail.isNotBlank() -> sb.append(run.detail)
					run.step >= 0 && run.total > 0 -> {
						appendStyled(sb, "Step ${run.step}/${run.total}", StyleSpan(Typeface.BOLD), ForegroundColorSpan(runAccent))
					}
					run.phase.isNotBlank() -> sb.append(run.phase.replaceFirstChar { it.uppercase() })
					else -> sb.append("Working…")
				}
			}
		}
		if (activeCount > runs.size) {
			sb.append('\n')
			appendStyled(sb, "+${activeCount - runs.size} more", ForegroundColorSpan(mutedColor))
		}
		return sb
	}

	private fun appendStyled(sb: SpannableStringBuilder, text: String, vararg spans: Any) {
		val start = sb.length
		sb.append(text)
		val end = sb.length
		for (span in spans) {
			sb.setSpan(span, start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
		}
	}

	private fun formatLiveRunDetail(status: String, phase: String, step: Int, total: Int, detail: String): String {
		return when (status) {
			"approval" -> if (detail.isNotBlank()) "Needs approval · $detail" else "Waiting for your approval"
			"question" -> if (detail.isNotBlank()) "Question · $detail" else "Waiting for your answer"
			else -> when {
				detail.isNotBlank() && step >= 0 && total > 0 -> "$detail ($step/$total)"
				detail.isNotBlank() -> detail
				step >= 0 && total > 0 -> "Step $step of $total"
				phase.isNotBlank() -> phase.replaceFirstChar { it.uppercase() }
				else -> "Working…"
			}
		}
	}

	@RequiresApi(36)
	private fun buildApi36MultiLiveUpdate(
		context: Context,
		title: String,
		subText: String,
		collapsedText: String,
		bigText: CharSequence,
		shortChip: String,
		accentColor: Int,
		largeIcon: Bitmap,
		startedAt: Long,
		contentIntent: PendingIntent,
	): Notification {
		val extras = Bundle().apply {
			putBoolean("android.requestPromotedOngoing", true)
		}
		return Notification.Builder(context, CHANNEL_LIVE)
			.setSmallIcon(R.drawable.ic_stat_pine)
			.setColor(accentColor)
			.setLargeIcon(Icon.createWithBitmap(largeIcon))
			.setContentTitle(title)
			.apply { if (subText.isNotBlank()) setSubText(subText) }
			.setContentText(collapsedText)
			.setShortCriticalText(shortChip)
			.setStyle(Notification.BigTextStyle().bigText(bigText))
			.setOngoing(true)
			.setOnlyAlertOnce(true)
			.setWhen(startedAt)
			.setUsesChronometer(true)
			.setExtras(extras)
			.setContentIntent(contentIntent)
			.build()
	}

	@RequiresApi(36)
	private fun buildApi36LiveUpdate(
		context: Context,
		title: String,
		subText: String,
		text: String,
		shortChip: String,
		accentColor: Int,
		largeIcon: Bitmap,
		step: Int,
		total: Int,
		startedAt: Long,
		contentIntent: PendingIntent,
	): Notification {
		val indeterminate = step < 0 || total <= 0
		val pct = if (indeterminate) 0 else ((step.coerceIn(0, total) * 100) / total)
		val style = Notification.ProgressStyle()
			.setProgressIndeterminate(indeterminate)
			.apply {
				if (!indeterminate) {
					addProgressSegment(Notification.ProgressStyle.Segment(100).setColor(accentColor))
					setProgress(pct)
				}
			}
		val extras = Bundle().apply {
			putBoolean("android.requestPromotedOngoing", true)
		}
		return Notification.Builder(context, CHANNEL_LIVE)
			.setSmallIcon(R.drawable.ic_stat_pine)
			.setColor(accentColor)
			.setLargeIcon(Icon.createWithBitmap(largeIcon))
			.setContentTitle(title)
			.apply { if (subText.isNotBlank()) setSubText(subText) }
			.setContentText(text)
			.setShortCriticalText(shortChip)
			.setStyle(style)
			.setOngoing(true)
			.setOnlyAlertOnce(true)
			.setWhen(startedAt)
			.setUsesChronometer(true)
			.setExtras(extras)
			.setContentIntent(contentIntent)
			.build()
	}

	private fun buildQuickReplyAction(
		context: Context,
		alertId: String,
		notifId: Int,
		machineId: String,
		agent: String,
		agentName: String,
		session: String,
		questionId: Int?,
		label: String,
	): NotificationCompat.Action {
		val remoteInput = RemoteInput.Builder(KEY_QUICK_REPLY)
			.setLabel(if (questionId != null) "Answer $agentName…" else "Reply to $agentName…")
			.build()
		val intent = Intent(context, PineNotifyActionReceiver::class.java).apply {
			action = if (questionId != null) PineNotifyActionReceiver.ACTION_QUESTION else PineNotifyActionReceiver.ACTION_REPLY
			putExtra(PineNotifyActionReceiver.EXTRA_ALERT_ID, alertId)
			putExtra(PineNotifyActionReceiver.EXTRA_NOTIF_ID, notifId)
			putExtra(PineNotifyActionReceiver.EXTRA_MACHINE_ID, machineId)
			putExtra(PineNotifyActionReceiver.EXTRA_AGENT, agent)
			putExtra(PineNotifyActionReceiver.EXTRA_SESSION, session)
			if (questionId != null) putExtra(PineNotifyActionReceiver.EXTRA_QUESTION_ID, questionId)
		}
		// RemoteInput PendingIntents MUST be FLAG_MUTABLE on Android 12+ so the OS can attach user input.
		val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
		val pi = PendingIntent.getBroadcast(context, stableId("$alertId:reply"), intent, flags)
		return NotificationCompat.Action.Builder(0, label, pi)
			.addRemoteInput(remoteInput)
			.setAllowGeneratedReplies(true)
			.setAuthenticationRequired(true)
			.setShowsUserInterface(false)
			.build()
	}

	fun tapPendingIntent(
		context: Context,
		requestCode: Int,
		machineId: String,
		agent: String,
		session: String,
		approvalId: String?,
		questionId: Int?,
		alertId: String,
	): PendingIntent {
		val intent = Intent(context, MainActivity::class.java).apply {
			flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
			putExtra(EXTRA_TAP, true)
			putExtra(EXTRA_MACHINE_ID, machineId)
			putExtra(EXTRA_AGENT, agent)
			putExtra(EXTRA_SESSION, session)
			putExtra(EXTRA_ALERT_ID, alertId)
			if (approvalId != null) putExtra(EXTRA_APPROVAL_ID, approvalId)
			if (questionId != null) putExtra(EXTRA_QUESTION_ID, questionId)
		}
		return PendingIntent.getActivity(
			context,
			requestCode,
			intent,
			PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
		)
	}

	fun stableId(tag: String): Int = 10_000 + (abs(tag.hashCode()) % 500_000)

	private fun initialsOf(agent: String): String {
		val clean = agent.trim()
		return if (clean.length >= 2) clean.substring(0, 2).uppercase() else clean.uppercase().ifEmpty { "P" }
	}

	private fun parseAccentColor(hex: String, seed: String): Int {
		if (Regex("^#[0-9a-fA-F]{6}$").matches(hex)) {
			return runCatching { Color.parseColor(hex) }.getOrElse { fallbackColor(seed) }
		}
		return fallbackColor(seed)
	}

	private fun fallbackColor(seed: String): Int {
		val palette = intArrayOf(
			Color.parseColor("#5DE4C7"),
			Color.parseColor("#89DDFF"),
			Color.parseColor("#F087BD"),
			Color.parseColor("#FFFAC2"),
			Color.parseColor("#A6ACCD"),
			Color.parseColor("#E0805A"),
		)
		return palette[abs(seed.hashCode()) % palette.size]
	}

	private fun isNightMode(context: Context): Boolean =
		(context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

	private fun readableAccent(color: Int, night: Boolean): Int {
		val hsv = FloatArray(3)
		Color.colorToHSV(color, hsv)
		if (night) {
			hsv[2] = hsv[2].coerceAtLeast(0.78f)
			hsv[1] = hsv[1].coerceAtMost(0.75f)
		} else {
			hsv[1] = hsv[1].coerceAtLeast(0.55f)
			hsv[2] = hsv[2].coerceAtMost(0.58f)
		}
		return Color.HSVToColor(hsv)
	}

	private fun buildAvatarBitmap(context: Context, initials: String, bgColor: Int): Bitmap {
		val size = (48 * context.resources.displayMetrics.density).toInt().coerceIn(72, 192)
		val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
		val canvas = Canvas(bmp)
		val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = bgColor }
		canvas.drawCircle(size / 2f, size / 2f, size / 2f, bgPaint)

		// Choose legible ink (dark on bright pastel, light on deep hue).
		val lum = (0.299 * Color.red(bgColor) + 0.587 * Color.green(bgColor) + 0.114 * Color.blue(bgColor))
		val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
			color = if (lum > 155) Color.parseColor("#1B1E28") else Color.WHITE
			textAlign = Paint.Align.CENTER
			textSize = size * if (initials.length > 1) 0.40f else 0.48f
			typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
		}
		val fm = textPaint.fontMetrics
		val y = size / 2f - (fm.ascent + fm.descent) / 2f
		canvas.drawText(initials.take(2), size / 2f, y, textPaint)
		return bmp
	}

	private fun buildAvatarIcon(context: Context, initials: String, bgColor: Int): IconCompat =
		IconCompat.createWithBitmap(buildAvatarBitmap(context, initials, bgColor))
}
