// Firebase Cloud Messaging receiver for Pine mobile push notifications.
// Receives opaque data-only FCM messages, decrypts `pine-push-v1` envelopes using the device's
// Android Keystore-backed X25519 private key, and renders native alerts / dismissals / Live Updates.
package dev.pmndre.pine

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

class PineMessagingService : FirebaseMessagingService() {
	override fun onNewToken(token: String) {
		super.onNewToken(token)
		PushStore.setFcmToken(applicationContext, token)
		PinePlugin.onPushTokenRefreshed(token)
	}

	override fun onMessageReceived(message: RemoteMessage) {
		super.onMessageReceived(message)
		if (!PushStore.isEnabled(applicationContext)) return
		val data = message.data
		val sealed = data["sealed"] ?: return
		val deviceId = data["deviceId"] ?: return

		val payload = runCatching {
			val plain = PushStore.pushKeyPair(applicationContext).open(deviceId, sealed)
			JSONObject(String(plain, Charsets.UTF_8))
		}.getOrNull() ?: return

		when (payload.optString("kind", "")) {
			"alert" -> PineNotifier.showAlert(applicationContext, payload)
			"dismiss" -> {
				val id = payload.optString("id", "")
				if (id.isNotBlank()) PineNotifier.dismiss(applicationContext, id)
			}
			"live" -> PineNotifier.showLiveUpdate(applicationContext, payload)
		}
	}
}
