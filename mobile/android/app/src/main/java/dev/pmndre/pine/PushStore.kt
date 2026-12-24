// Process-safe Android storage & Keystore helper shared by PinePlugin, PineMessagingService,
// and PineNotifyActionReceiver so push decryption and inline actions work even when the UI is closed.
package dev.pmndre.pine

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.json.JSONObject
import pine.mobile.core.DeviceKey
import pine.mobile.core.PushKeyPair
import pine.mobile.core.SealedVault
import pine.mobile.core.Shelf
import java.security.KeyStore
import java.security.Security
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

data class PushHostRoute(
	val machineId: String,
	val service: String,
	val hostPushKey: String,
)

object PushStore {
	private const val KEY_ALIAS = "pine-vault"
	private const val PREFS_VAULT = "pine"
	private const val PREFS_PUSH = "pine_push"
	private const val KEY_ENABLED = "enabled"
	private const val KEY_LIVE = "live_activities"
	private const val KEY_FCM_TOKEN = "fcm_token"
	private const val KEY_ROUTES = "host_routes"

	@Volatile
	private var bcInstalled = false

	/** Ensures full BouncyCastle provider is registered even in a cold background service process. */
	fun ensureBouncyCastle() {
		if (bcInstalled) return
		synchronized(this) {
			if (bcInstalled) return
			Security.removeProvider(BouncyCastleProvider.PROVIDER_NAME)
			Security.addProvider(BouncyCastleProvider())
			bcInstalled = true
		}
	}

	private fun keystoreKey(): SecretKey {
		val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
		(store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
		val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
			.setBlockModes(KeyProperties.BLOCK_MODE_GCM)
			.setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
			.setKeySize(256)
			.build()
		return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
	}

	/** The shelf the app itself uses (PinePlugin.kt): its machines, the one in use, and the sealed keys. */
	fun shelf(context: Context): Shelf {
		val prefs = context.applicationContext.getSharedPreferences(PREFS_VAULT, Context.MODE_PRIVATE)
		return object : Shelf {
			override fun get(name: String): String? = prefs.getString(name, null)
			override fun set(name: String, value: String?) {
				prefs.edit().apply { if (value == null) remove(name) else putString(name, value) }.commit()
			}
		}
	}

	fun vault(context: Context): SealedVault {
		ensureBouncyCastle()
		return SealedVault(::keystoreKey, shelf(context))
	}

	fun deviceKey(context: Context): DeviceKey {
		ensureBouncyCastle()
		return DeviceKey(vault(context))
	}

	fun pushKeyPair(context: Context): PushKeyPair {
		ensureBouncyCastle()
		return PushKeyPair(vault(context))
	}

	private fun pushPrefs(context: Context) =
		context.applicationContext.getSharedPreferences(PREFS_PUSH, Context.MODE_PRIVATE)

	fun isEnabled(context: Context): Boolean = pushPrefs(context).getBoolean(KEY_ENABLED, false)

	fun setEnabled(context: Context, enabled: Boolean) {
		pushPrefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
	}

	fun liveActivitiesEnabled(context: Context): Boolean = pushPrefs(context).getBoolean(KEY_LIVE, true)

	fun setLiveActivitiesEnabled(context: Context, enabled: Boolean) {
		pushPrefs(context).edit().putBoolean(KEY_LIVE, enabled).apply()
	}

	fun fcmToken(context: Context): String? = pushPrefs(context).getString(KEY_FCM_TOKEN, null)

	fun setFcmToken(context: Context, token: String?) {
		pushPrefs(context).edit().apply {
			if (token.isNullOrBlank()) remove(KEY_FCM_TOKEN) else putString(KEY_FCM_TOKEN, token.trim())
		}.apply()
	}

	/** Saves a machine's push relay origin + daemon X25519 pubkey for background inline actions. */
	fun saveHostRoute(context: Context, route: PushHostRoute) {
		val prefs = pushPrefs(context)
		val map = runCatching { JSONObject(prefs.getString(KEY_ROUTES, "{}") ?: "{}") }.getOrElse { JSONObject() }
		map.put(
			route.machineId,
			JSONObject()
				.put("service", route.service)
				.put("hostPushKey", route.hostPushKey),
		)
		prefs.edit().putString(KEY_ROUTES, map.toString()).apply()
	}

	fun hostRoute(context: Context, machineId: String): PushHostRoute? {
		if (machineId.isBlank()) return null
		val raw = pushPrefs(context).getString(KEY_ROUTES, null) ?: return null
		val obj = runCatching { JSONObject(raw).optJSONObject(machineId) }.getOrNull() ?: return null
		val service = obj.optString("service", "")
		val hostPushKey = obj.optString("hostPushKey", "")
		if (service.isBlank() || hostPushKey.isBlank()) return null
		return PushHostRoute(machineId = machineId, service = service, hostPushKey = hostPushKey)
	}
}
