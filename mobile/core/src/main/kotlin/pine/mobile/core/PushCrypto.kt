// End-to-end encryption (X25519 + HKDF-SHA256 + AES-256-GCM) and Ed25519 inline action signing
// matching `src/push-crypto.ts` byte-for-byte. Pure JVM/Kotlin with BouncyCastle so it runs in
// both Android background services and `mobile/core` JVM unit tests.
package pine.mobile.core

import org.bouncycastle.crypto.agreement.X25519Agreement
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Persistent X25519 keypair for decrypting daemon -> phone push payloads (`pine-push-v1`).
 * Private key bytes live exclusively in `Vault` (encrypted by Android Keystore).
 */
class PushKeyPair(private val vault: Vault) {
	private val privateBytes: ByteArray by lazy {
		vault.read(NAME) ?: ByteArray(32).also {
			val priv = X25519PrivateKeyParameters(SecureRandom())
			priv.encode(it, 0)
			vault.write(NAME, it)
		}
	}

	private val publicBytes: ByteArray by lazy {
		val priv = X25519PrivateKeyParameters(privateBytes, 0)
		ByteArray(32).also { priv.generatePublicKey().encode(it, 0) }
	}

	/** Raw 32-byte X25519 public key encoded as base64url without padding. */
	val publicKey: String
		get() = Base64.getUrlEncoder().withoutPadding().encodeToString(publicBytes)

	/** Decrypts a `pine-push-v1` sealed envelope authenticated with `recipientId` as AAD. */
	fun open(recipientId: String, sealedBase64Url: String): ByteArray =
		PushEnvelope.open(privateBytes, recipientId, sealedBase64Url)

	private companion object {
		const val NAME = "push-key-x25519"
	}
}

object PushEnvelope {
	const val VERSION: Byte = 1
	private val HKDF_INFO = "pine-push-v1".toByteArray(Charsets.UTF_8)
	private const val ACTION_SIGN_PREFIX = "pine-push-action-v1"
	private val rng = SecureRandom()

	/**
	 * Seals `plaintext` to `recipientPubBase64Url` (raw 32-byte X25519 public key, base64url)
	 * bound to `recipientId` as AAD. Wire format: `v1(1) || ephPub(32) || nonce(12) || ct || tag(16)`.
	 */
	fun seal(recipientPubBase64Url: String, recipientId: String, plaintext: ByteArray): String {
		val recipientPubBytes = decodeBase64Url(recipientPubBase64Url, 32)
		val ephPriv = X25519PrivateKeyParameters(rng)
		val ephPubBytes = ByteArray(32).also { ephPriv.generatePublicKey().encode(it, 0) }
		val shared = ByteArray(32)
		val agreement = X25519Agreement()
		agreement.init(ephPriv)
		agreement.calculateAgreement(X25519PublicKeyParameters(recipientPubBytes, 0), shared, 0)

		val key = hkdfSha256(ikm = shared, salt = ephPubBytes, info = HKDF_INFO, length = 32)
		val nonce = ByteArray(12).also { rng.nextBytes(it) }
		val cipher = Cipher.getInstance("AES/GCM/NoPadding")
		cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
		cipher.updateAAD(recipientId.toByteArray(Charsets.UTF_8))
		val ctWithTag = cipher.doFinal(plaintext)

		val out = ByteArray(1 + 32 + 12 + ctWithTag.size)
		out[0] = VERSION
		System.arraycopy(ephPubBytes, 0, out, 1, 32)
		System.arraycopy(nonce, 0, out, 33, 12)
		System.arraycopy(ctWithTag, 0, out, 45, ctWithTag.size)
		return Base64.getUrlEncoder().withoutPadding().encodeToString(out)
	}

	/** Opens a `pine-push-v1` sealed envelope using raw 32-byte X25519 private key bytes and `recipientId` AAD. */
	fun open(recipientPrivBytes: ByteArray, recipientId: String, sealedBase64Url: String): ByteArray {
		require(recipientPrivBytes.size == 32) { "X25519 private key must be 32 bytes" }
		val raw = Base64.getUrlDecoder().decode(sealedBase64Url)
		require(raw.size >= 1 + 32 + 12 + 16) { "sealed push envelope too short" }
		require(raw[0] == VERSION) { "unsupported push envelope version: ${raw[0]}" }

		val ephPubBytes = raw.copyOfRange(1, 33)
		val nonce = raw.copyOfRange(33, 45)
		val ctWithTag = raw.copyOfRange(45, raw.size)

		val shared = ByteArray(32)
		val agreement = X25519Agreement()
		agreement.init(X25519PrivateKeyParameters(recipientPrivBytes, 0))
		agreement.calculateAgreement(X25519PublicKeyParameters(ephPubBytes, 0), shared, 0)

		val key = hkdfSha256(ikm = shared, salt = ephPubBytes, info = HKDF_INFO, length = 32)
		val cipher = Cipher.getInstance("AES/GCM/NoPadding")
		cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
		cipher.updateAAD(recipientId.toByteArray(Charsets.UTF_8))
		return cipher.doFinal(ctWithTag)
	}

	/** Signs a sealed action envelope with the phone's paired Ed25519 key (`pine-push-action-v1`). */
	fun signAction(deviceKey: DeviceKey, machineId: String, sealedBase64Url: String): String {
		val msg = "$ACTION_SIGN_PREFIX\n$machineId\n${sha256Hex(sealedBase64Url.toByteArray(Charsets.UTF_8))}".toByteArray(Charsets.UTF_8)
		return Base64.getUrlEncoder().withoutPadding().encodeToString(deviceKey.signEd25519(msg))
	}

	/** Builds the signed & E2E-sealed JSON body ready for `POST <service>/push/action`. */
	fun buildSignedActionRequest(
		deviceKey: DeviceKey,
		hostPushKey: String,
		machineId: String,
		action: JSONObject,
		nowMs: Long = System.currentTimeMillis(),
	): JSONObject {
		val nonceBytes = ByteArray(16).also { rng.nextBytes(it) }
		val nonceHex = nonceBytes.joinToString("") { "%02x".format(it) }
		val envelope = JSONObject()
			.put("v", 1)
			.put("machineId", machineId)
			.put("deviceId", deviceKey.deviceId)
			.put("nonce", nonceHex)
			.put("exp", nowMs + 120_000L)
			.put("action", action)
		val sealed = seal(hostPushKey, machineId, envelope.toString().toByteArray(Charsets.UTF_8))
		val sig = signAction(deviceKey, machineId, sealed)
		return JSONObject()
			.put("machineId", machineId)
			.put("deviceId", deviceKey.deviceId)
			.put("sealed", sealed)
			.put("sig", sig)
	}

	private fun decodeBase64Url(value: String, expectedLen: Int): ByteArray {
		val bytes = Base64.getUrlDecoder().decode(value)
		require(bytes.size == expectedLen) { "expected $expectedLen bytes, got ${bytes.size}" }
		return bytes
	}

	private fun sha256Hex(bytes: ByteArray): String =
		MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

	/** RFC 5869 HKDF-SHA256 (extract + expand). */
	internal fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
		val extractMac = Mac.getInstance("HmacSHA256")
		extractMac.init(SecretKeySpec(if (salt.isEmpty()) ByteArray(32) else salt, "HmacSHA256"))
		val prk = extractMac.doFinal(ikm)

		val out = ByteArray(length)
		var prev = ByteArray(0)
		var offset = 0
		var counter = 1
		while (offset < length) {
			val expandMac = Mac.getInstance("HmacSHA256")
			expandMac.init(SecretKeySpec(prk, "HmacSHA256"))
			expandMac.update(prev)
			expandMac.update(info)
			expandMac.update(counter.toByte())
			prev = expandMac.doFinal()
			val copy = minOf(prev.size, length - offset)
			System.arraycopy(prev, 0, out, offset, copy)
			offset += copy
			counter++
		}
		return out
	}
}
