package pine.mobile.core

import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.json.JSONObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.security.MessageDigest
import java.util.Base64

class PushCryptoTest {
	private class MemoryVault : Vault {
		private val map = mutableMapOf<String, ByteArray>()
		override fun read(name: String): ByteArray? = map[name]?.copyOf()
		override fun write(name: String, value: ByteArray) { map[name] = value.copyOf() }
		override fun remove(name: String) { map.remove(name) }
	}

	@Test
	fun `seals and opens push envelopes with AAD binding`() {
		val vault = MemoryVault()
		val keys = PushKeyPair(vault)
		val plaintext = """{"v":1,"kind":"alert","title":"dev · Approval needed"}""".toByteArray(Charsets.UTF_8)

		val sealed = PushEnvelope.seal(keys.publicKey, "device-abc", plaintext)
		val opened = keys.open("device-abc", sealed)
		assertEquals(String(plaintext, Charsets.UTF_8), String(opened, Charsets.UTF_8))

		// Cross-platform vector sealed by Node `src/push-crypto.ts` (guards HKDF salt & wire format parity).
		val nodePriv = Base64.getUrlDecoder().decode("CNutVuVRAm6ueqBWtHNa2u7P0Ps4xmsOS8ot1o5yOGw")
		val nodeOpened = PushEnvelope.open(
			nodePriv,
			"device-interop-1",
			"AatvcH_H34hJjbmz-vls8MO8qXLgXK6aDX7oMBspyQM9N-nI0_uaVLsGGF8E1hHpwEsopuSBOw9jshuQhOXty9B5H-0uGGBoknVtibqmskIV",
		)
		assertEquals("""{"hello":"pine-ios"}""", String(nodeOpened, Charsets.UTF_8))

		// Wrong AAD must fail GCM verification.
		assertThrows(Exception::class.java) { keys.open("device-wrong", sealed) }
		// Wrong recipient key must fail.
		val other = PushKeyPair(MemoryVault())
		assertThrows(Exception::class.java) { other.open("device-abc", sealed) }
	}

	@Test
	fun `builds signed and sealed push action request verified by paired Ed25519 key`() {
		val phoneVault = MemoryVault()
		val hostVault = MemoryVault()
		val deviceKey = DeviceKey(phoneVault)
		val hostPushKey = PushKeyPair(hostVault)
		val machineId = "A".repeat(43)

		assertEquals(43, deviceKey.deviceId.length)

		val req = PushEnvelope.buildSignedActionRequest(
			deviceKey = deviceKey,
			hostPushKey = hostPushKey.publicKey,
			machineId = machineId,
			action = JSONObject().put("kind", "approval").put("id", "ap123").put("allow", true),
			nowMs = 1_700_000_000_000L,
		)

		val sealed = req.getString("sealed")
		val sig = Base64.getUrlDecoder().decode(req.getString("sig"))

		// Verify Ed25519 signature against the raw 32-byte public key inside publicKeyBlob.
		val blob = deviceKey.publicKeyBlob
		val rawPub = blob.copyOfRange(blob.size - 32, blob.size)
		val digest = MessageDigest.getInstance("SHA-256").digest(sealed.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
		val signedMsg = "pine-push-action-v1\n$machineId\n$digest".toByteArray(Charsets.UTF_8)
		val verifier = Ed25519Signer()
		verifier.init(false, Ed25519PublicKeyParameters(rawPub, 0))
		verifier.update(signedMsg, 0, signedMsg.size)
		assertTrue(verifier.verifySignature(sig))

		// Verify host can open the sealed envelope and read the action.
		val opened = JSONObject(String(hostPushKey.open(machineId, sealed), Charsets.UTF_8))
		assertEquals(1, opened.getInt("v"))
		assertEquals(machineId, opened.getString("machineId"))
		assertEquals(deviceKey.deviceId, opened.getString("deviceId"))
		assertEquals("approval", opened.getJSONObject("action").getString("kind"))
		assertEquals("ap123", opened.getJSONObject("action").getString("id"))
	}
}
