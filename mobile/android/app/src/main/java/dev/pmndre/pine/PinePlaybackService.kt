package dev.pmndre.pine

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder

/**
 * Output-only foreground service (`mediaPlayback`) for Android Read Aloud mode.
 *
 * Holds a platform `MediaSession` and a silent low-importance media notification so on-device
 * speech playback and the daemon SSE stream stay alive while the screen is off or locked, and
 * forwards lock-screen / headset Stop and Pause actions back to `PineSpeech`.
 */
class PinePlaybackService : Service() {
	private var mediaSession: MediaSession? = null
	private var currentTitle: String = DEFAULT_TITLE
	private var currentSubtitle: String = DEFAULT_SUBTITLE
	private var currentPlaying: Boolean = true
	private var foregroundStarted: Boolean = false
	private var stopping: Boolean = false

	override fun onBind(intent: Intent?): IBinder? = null

	override fun onCreate() {
		super.onCreate()
		activeInstance = this
		ensureChannel(this)
		mediaSession = MediaSession(this, "PineReadAloud").apply {
			setCallback(object : MediaSession.Callback() {
				override fun onStop() {
					handleRemoteStop()
				}

				override fun onPause() {
					handleRemoteStop()
				}
			})
			isActive = true
		}
	}

	override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
		if (intent?.action == ACTION_STOP) {
			handleRemoteStop()
			return START_NOT_STICKY
		}
		stopping = false
		currentTitle = intent?.getStringExtra(EXTRA_TITLE)?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_TITLE
		currentSubtitle = intent?.getStringExtra(EXTRA_SUBTITLE)?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_SUBTITLE
		currentPlaying = intent?.getBooleanExtra(EXTRA_PLAYING, true) ?: true
		updateSessionAndNotification(promote = !foregroundStarted)
		return START_NOT_STICKY
	}

	override fun onTaskRemoved(rootIntent: Intent?) {
		handleRemoteStop()
		super.onTaskRemoved(rootIntent)
	}

	override fun onDestroy() {
		if (activeInstance === this) activeInstance = null
		mediaSession?.let { session ->
			runCatching {
				session.setPlaybackState(
					PlaybackState.Builder()
						.setActions(0L)
						.setState(PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 0f)
						.build(),
				)
				session.isActive = false
				session.release()
			}
		}
		mediaSession = null
		if (foregroundStarted) {
			runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
			foregroundStarted = false
		}
		super.onDestroy()
	}

	private fun updateInPlace(title: String?, subtitle: String?, playing: Boolean) {
		stopping = false
		currentTitle = title?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_TITLE
		currentSubtitle = subtitle?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_SUBTITLE
		currentPlaying = playing
		updateSessionAndNotification(promote = !foregroundStarted)
	}

	private fun updateSessionAndNotification(promote: Boolean) {
		val session = mediaSession ?: return
		session.setMetadata(
			MediaMetadata.Builder()
				.putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
				.putString(MediaMetadata.METADATA_KEY_ARTIST, currentSubtitle)
				.build(),
		)
		val state = if (currentPlaying) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
		val speed = if (currentPlaying) 1f else 0f
		session.setPlaybackState(
			PlaybackState.Builder()
				.setActions(
					PlaybackState.ACTION_STOP or
						PlaybackState.ACTION_PAUSE or
						PlaybackState.ACTION_PLAY_PAUSE,
				)
				.setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, speed)
				.build(),
		)
		session.isActive = true

		val notification = buildNotification(session)
		if (promote) {
			try {
				if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
					startForeground(
						NOTIFICATION_ID,
						notification,
						ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
					)
				} else {
					startForeground(NOTIFICATION_ID, notification)
				}
				foregroundStarted = true
			} catch (_: IllegalStateException) {
				// Android 12+ ForegroundServiceStartNotAllowedException extends IllegalStateException.
				stopSelf()
			} catch (_: SecurityException) {
				stopSelf()
			}
		} else {
			val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
			runCatching { nm?.notify(NOTIFICATION_ID, notification) }
		}
	}

	private fun buildNotification(session: MediaSession): Notification {
		val openIntent = Intent(this, MainActivity::class.java).apply {
			flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
		}
		val openPending = PendingIntent.getActivity(
			this,
			REQ_OPEN,
			openIntent,
			PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
		)
		val stopIntent = Intent(this, PinePlaybackService::class.java).apply {
			action = ACTION_STOP
		}
		val stopPending = PendingIntent.getService(
			this,
			REQ_STOP,
			stopIntent,
			PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
		)
		val stopAction = Notification.Action.Builder(
			Icon.createWithResource(this, android.R.drawable.ic_media_pause),
			"Stop",
			stopPending,
		).build()

		return Notification.Builder(this, CHANNEL_ID)
			.setSmallIcon(R.drawable.ic_stat_pine)
			.setContentTitle(currentTitle)
			.setContentText(currentSubtitle)
			.setCategory(Notification.CATEGORY_TRANSPORT)
			.setVisibility(Notification.VISIBILITY_PUBLIC)
			.setOngoing(true)
			.setOnlyAlertOnce(true)
			.setShowWhen(false)
			.setContentIntent(openPending)
			.setDeleteIntent(stopPending)
			.addAction(stopAction)
			.setStyle(
				Notification.MediaStyle()
					.setMediaSession(session.sessionToken)
					.setShowActionsInCompactView(0),
			)
			.build()
	}

	private fun handleRemoteStop() {
		if (stopping) return
		stopping = true
		onRemoteStop?.invoke()
		if (foregroundStarted) {
			runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
			foregroundStarted = false
		}
		stopSelf()
	}

	companion object {
		const val CHANNEL_ID = "pine_read_aloud"
		private const val NOTIFICATION_ID = 610_001
		private const val REQ_OPEN = 610_002
		private const val REQ_STOP = 610_003
		private const val ACTION_UPDATE = "dev.pmndre.pine.action.PLAYBACK_UPDATE"
		private const val ACTION_STOP = "dev.pmndre.pine.action.PLAYBACK_STOP"
		private const val EXTRA_TITLE = "title"
		private const val EXTRA_SUBTITLE = "subtitle"
		private const val EXTRA_PLAYING = "playing"
		private const val DEFAULT_TITLE = "Pine"
		private const val DEFAULT_SUBTITLE = "Reading aloud"

		@Volatile
		var onRemoteStop: (() -> Unit)? = null

		@Volatile
		private var activeInstance: PinePlaybackService? = null

		fun ensureChannel(context: Context) {
			val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
			val channel = NotificationChannel(CHANNEL_ID, "Read aloud", NotificationManager.IMPORTANCE_LOW).apply {
				description = "Background and lock-screen playback controls for Read Aloud"
				setSound(null, null)
				enableVibration(false)
				setShowBadge(false)
				lockscreenVisibility = Notification.VISIBILITY_PUBLIC
			}
			nm.createNotificationChannel(channel)
		}

		fun startOrUpdate(context: Context, title: String?, subtitle: String?, playing: Boolean = true): Boolean {
			val instance = activeInstance
			if (instance != null && instance.foregroundStarted && !instance.stopping) {
				instance.updateInPlace(title, subtitle, playing)
				return true
			}
			val appContext = context.applicationContext
			val intent = Intent(appContext, PinePlaybackService::class.java).apply {
				action = ACTION_UPDATE
				putExtra(EXTRA_TITLE, title)
				putExtra(EXTRA_SUBTITLE, subtitle)
				putExtra(EXTRA_PLAYING, playing)
			}
			return try {
				appContext.startForegroundService(intent)
				true
			} catch (_: IllegalStateException) {
				// Android 12+ throws ForegroundServiceStartNotAllowedException (extends IllegalStateException)
				// when a foreground service is started from the background.
				false
			} catch (_: SecurityException) {
				false
			}
		}

		fun stop(context: Context) {
			val appContext = context.applicationContext
			runCatching {
				appContext.stopService(Intent(appContext, PinePlaybackService::class.java))
			}
		}
	}
}
