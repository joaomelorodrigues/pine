package dev.pmndre.pine

import android.content.Context
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * On-demand neural voice pack catalog, SHA-256-verified HTTPS downloader, and bounded on-device
 * storage manager (ADR 0012).
 *
 * - Zero weights are shipped in the APK; every pack downloads only when explicitly requested.
 * - URLs and SHA-256 digests live solely in this native catalog (never supplied by the WebView).
 * - Total installed disk footprint is bounded to [MAX_STORAGE_BYTES] (300 MB).
 * - Extraction skips `espeak-ng-data/` (keeps GPL data off-device) and rejects path traversal,
 *   symlinks, and oversized payloads.
 */
internal class PineVoiceModels(
	private val context: Context,
	private val onChange: (JSObject) -> Unit,
	private val onActiveChanged: (String) -> Unit,
) {
	enum class Engine(val wire: String) {
		SUPERTONIC("supertonic"),
		PIPER("piper"),
	}

	data class Artifact(
		val url: String,
		val sha256: String,
		val sizeBytes: Long,
		val isTarBz2: Boolean,
		val targetFileName: String? = null,
	)

	data class PackSpec(
		val id: String,
		val name: String,
		val engine: Engine,
		val languages: List<String>,
		val sizeBytes: Long,
		val estimatedDiskBytes: Long,
		val license: String,
		val licenseNote: String?,
		val artifacts: List<Artifact>,
		val requiredFiles: List<String>,
		val modelFile: String = "",
		val lexiconFile: String = "",
		val speakerId: Int = 0,
		val numSteps: Int = 5,
		val speed: Float = 1.0f,
	) {
		fun supportsLanguage(langTag: String?): Boolean {
			if (langTag.isNullOrBlank()) return true
			val base = langTag.trim().lowercase().substringBefore('-').substringBefore('_')
			return base in languages
		}
	}

	private data class DownloadState(
		val progress: Double,
		val error: String? = null,
		val active: Boolean = false,
	)

	private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
	private val rootDir = File(context.filesDir, "voice-models")
	private val lock = Any()
	private val downloadExecutor = Executors.newSingleThreadExecutor { r ->
		Thread(r, "pine-voice-dl").apply { isDaemon = true }
	}
	private val client = OkHttpClient.Builder()
		.connectTimeout(30, TimeUnit.SECONDS)
		.readTimeout(120, TimeUnit.SECONDS)
		.followRedirects(true)
		.followSslRedirects(false)
		.build()

	private val states = ConcurrentHashMap<String, DownloadState>()
	private val activeCalls = ConcurrentHashMap<String, Call>()
	private val cancelledIds = ConcurrentHashMap<String, AtomicBoolean>()

	@Volatile
	private var activeVoiceId: String = loadInitialActiveId()

	init {
		pruneStaleTempFiles()
	}

	fun activeId(): String = activeVoiceId

	fun findPack(id: String): PackSpec? = CATALOG.firstOrNull { it.id == id }

	fun installedDir(id: String): File? {
		val spec = findPack(id) ?: return null
		val dir = File(rootDir, spec.id)
		return if (isInstalled(spec, dir)) dir else null
	}

	fun installedPacks(): List<PackSpec> = CATALOG.filter { installedDir(it.id) != null }

	fun statusJson(): JSObject {
		val active = activeVoiceId
		var totalBytes = 0L
		val models = JSArray()
		for (spec in CATALOG) {
			val dir = File(rootDir, spec.id)
			val installed = isInstalled(spec, dir)
			val installedBytes = if (installed) directorySize(dir) else 0L
			totalBytes += installedBytes
			val dl = states[spec.id]
			val status = when {
				dl?.active == true -> "downloading"
				installed -> "installed"
				dl?.error != null -> "error"
				else -> "not_installed"
			}
			val item = JSObject()
				.put("id", spec.id)
				.put("name", spec.name)
				.put("engine", spec.engine.wire)
				.put("languages", JSArray(spec.languages))
				.put("sizeBytes", spec.sizeBytes)
				.put("installedBytes", installedBytes)
				.put("license", spec.license)
				.put("status", status)
			if (spec.licenseNote != null) item.put("licenseNote", spec.licenseNote)
			if (status == "downloading") item.put("progress", dl?.progress ?: 0.0)
			if (status == "error" && dl?.error != null) item.put("error", dl.error)
			models.put(item)
		}
		return JSObject()
			.put("active", active)
			.put("totalBytes", totalBytes)
			.put("maxBytes", MAX_STORAGE_BYTES)
			.put("models", models)
	}

	fun select(id: String): JSObject {
		val clean = id.trim()
		if (clean.isEmpty() || clean == SYSTEM_ID) {
			setActive(SYSTEM_ID)
			return emitStatus()
		}
		val spec = findPack(clean) ?: throw IllegalArgumentException("Unknown voice pack: $clean")
		if (installedDir(spec.id) == null) {
			throw IllegalStateException("Voice pack ${spec.name} is not downloaded yet.")
		}
		setActive(spec.id)
		return emitStatus()
	}

	fun startDownload(id: String): JSObject {
		val spec = findPack(id.trim()) ?: throw IllegalArgumentException("Unknown voice pack: $id")
		val cancelFlag: AtomicBoolean
		synchronized(lock) {
			if (installedDir(spec.id) != null) {
				states.remove(spec.id)
				return emitStatus()
			}
			val existing = states[spec.id]
			if (existing?.active == true) return statusJson()

			val reserved = reservedDownloadBytes(excludeId = spec.id)
			val currentTotal = installedTotalBytes()
			if (currentTotal + reserved + spec.estimatedDiskBytes > MAX_STORAGE_BYTES) {
				val limitMb = MAX_STORAGE_BYTES / (1024 * 1024)
				val err = "Voice storage cap ($limitMb MB) reached. Delete another installed voice first."
				states[spec.id] = DownloadState(progress = 0.0, error = err, active = false)
				return emitStatus()
			}

			cancelFlag = AtomicBoolean(false)
			cancelledIds[spec.id] = cancelFlag
			states[spec.id] = DownloadState(progress = 0.0, error = null, active = true)
		}
		val initial = emitStatus()
		downloadExecutor.execute { runDownload(spec, cancelFlag) }
		return initial
	}

	fun cancelDownload(id: String): JSObject {
		val clean = id.trim()
		synchronized(lock) {
			cancelledIds[clean]?.set(true)
			activeCalls.remove(clean)?.cancel()
			val cur = states[clean]
			if (cur?.active == true) {
				states.remove(clean)
			}
		}
		return emitStatus()
	}

	fun deletePack(id: String): JSObject {
		val spec = findPack(id.trim()) ?: throw IllegalArgumentException("Unknown voice pack: $id")
		synchronized(lock) {
			cancelledIds[spec.id]?.set(true)
			activeCalls.remove(spec.id)?.cancel()
			states.remove(spec.id)
			if (activeVoiceId == spec.id) {
				setActive(SYSTEM_ID)
			}
			deleteRecursively(File(rootDir, spec.id))
			rootDir.listFiles()?.forEach { child ->
				if (child.name == "${spec.id}.staging" || child.name.startsWith("${spec.id}.staging-")) {
					deleteRecursively(child)
				}
			}
		}
		return emitStatus()
	}

	fun shutdown() {
		for ((_, flag) in cancelledIds) flag.set(true)
		for ((_, call) in activeCalls) call.cancel()
		activeCalls.clear()
		runCatching { downloadExecutor.shutdownNow() }
	}

	private fun runDownload(spec: PackSpec, cancelled: AtomicBoolean) {
		val token = UUID.randomUUID().toString()
		val staging = File(rootDir, "${spec.id}.staging-$token")
		val target = File(rootDir, spec.id)
		val totalDownloadBytes = spec.artifacts.sumOf { it.sizeBytes }.coerceAtLeast(1L)
		var completedBytes = 0L
		var lastEmitAt = 0L

		fun isOwned(): Boolean = cancelledIds[spec.id] === cancelled

		fun reportProgress(fraction: Double, force: Boolean = false) {
			if (cancelled.get() || !isOwned()) return
			val now = System.currentTimeMillis()
			if (!force && now - lastEmitAt < 180L) return
			lastEmitAt = now
			val clamped = fraction.coerceIn(0.0, 0.99)
			states[spec.id] = DownloadState(progress = clamped, error = null, active = true)
			emitStatus()
		}

		try {
			if (cancelled.get() || !isOwned()) throw CancelledException()
			if (installedTotalBytes() + spec.estimatedDiskBytes > MAX_STORAGE_BYTES) {
				val limitMb = MAX_STORAGE_BYTES / (1024 * 1024)
				throw IOException("Voice storage cap ($limitMb MB) reached. Delete another installed voice first.")
			}
			rootDir.mkdirs()
			deleteRecursively(staging)
			if (!staging.mkdirs()) throw IOException("Could not create voice staging directory.")

			for (artifact in spec.artifacts) {
				if (cancelled.get()) throw CancelledException()
				val partFile = File(staging, "download.part")
				val digest = downloadAndHash(spec.id, artifact, partFile, cancelled) { downloaded ->
					// Reserve 90% of progress for network transfer and 10% for extraction/verification.
					val frac = ((completedBytes + downloaded).toDouble() / totalDownloadBytes.toDouble()) * 0.90
					reportProgress(frac)
				}
				if (cancelled.get()) throw CancelledException()
				if (!digest.equals(artifact.sha256, ignoreCase = true)) {
					throw IOException("SHA-256 verification failed for ${spec.name}.")
				}
				completedBytes += artifact.sizeBytes

				if (artifact.isTarBz2) {
					reportProgress(0.92, force = true)
					extractTarBz2Safely(partFile, staging, cancelled)
					partFile.delete()
				} else {
					val destName = artifact.targetFileName
						?: throw IOException("Missing target file name for artifact.")
					val dest = File(staging, destName)
					if (!partFile.renameTo(dest)) {
						partFile.copyTo(dest, overwrite = true)
						partFile.delete()
					}
				}
			}

			if (cancelled.get() || !isOwned()) throw CancelledException()
			for (rel in spec.requiredFiles) {
				val f = File(staging, rel)
				if (!f.isFile || f.length() <= 0L) {
					throw IOException("Incomplete voice pack: missing $rel.")
				}
			}
			File(staging, READY_MARKER).writeText("ok\n")

			synchronized(lock) {
				if (cancelled.get() || !isOwned()) throw CancelledException()
				val unpackedBytes = directorySize(staging)
				val existingBytes = if (isInstalled(spec, target)) directorySize(target) else 0L
				if (installedTotalBytes() - existingBytes + unpackedBytes > MAX_STORAGE_BYTES) {
					val limitMb = MAX_STORAGE_BYTES / (1024 * 1024)
					throw IOException("Voice storage cap ($limitMb MB) reached. Delete another installed voice first.")
				}
				deleteRecursively(target)
				if (!staging.renameTo(target)) {
					throw IOException("Could not activate voice pack ${spec.name}.")
				}
				states.remove(spec.id)
				// Auto-select the newly downloaded pack if the user was still on System TTS.
				if (activeVoiceId == SYSTEM_ID) {
					setActive(spec.id)
				}
			}
			if (isOwned()) {
				emitStatus()
			}
		} catch (_: CancelledException) {
			deleteRecursively(staging)
			if (isOwned()) {
				states.remove(spec.id)
				emitStatus()
			}
		} catch (e: Exception) {
			deleteRecursively(staging)
			if (isOwned()) {
				if (cancelled.get()) {
					states.remove(spec.id)
				} else {
					val msg = e.message?.takeIf { it.isNotBlank() } ?: "Download failed."
					states[spec.id] = DownloadState(progress = 0.0, error = msg, active = false)
				}
				emitStatus()
			}
		} finally {
			cancelledIds.remove(spec.id, cancelled)
		}
	}

	private fun downloadAndHash(
		packId: String,
		artifact: Artifact,
		dest: File,
		cancelled: AtomicBoolean,
		onBytes: (Long) -> Unit,
	): String {
		if (!artifact.url.startsWith("https://")) {
			throw IOException("Only HTTPS downloads are allowed.")
		}
		val request = Request.Builder().url(artifact.url).build()
		val call = client.newCall(request)
		activeCalls[packId] = call
		if (cancelled.get()) {
			activeCalls.remove(packId, call)
			call.cancel()
			throw CancelledException()
		}
		try {
			call.execute().use { response ->
				if (!response.isSuccessful) {
					throw IOException("Download failed (HTTP ${response.code}).")
				}
				if (!response.request.url.isHttps) {
					throw IOException("Download redirected to a non-HTTPS address.")
				}
				val body = response.body
				val md = MessageDigest.getInstance("SHA-256")
				val buf = ByteArray(65536)
				var total = 0L
				body.byteStream().use { input ->
					FileOutputStream(dest).use { out ->
						while (true) {
							if (cancelled.get()) throw CancelledException()
							val n = input.read(buf)
							if (n <= 0) break
							md.update(buf, 0, n)
							out.write(buf, 0, n)
							total += n
							if (total > MAX_DOWNLOAD_BYTES) {
								throw IOException("Voice pack exceeded maximum download size.")
							}
							onBytes(total)
						}
					}
				}
				return md.digest().joinToString("") { "%02x".format(it) }
			}
		} finally {
			activeCalls.remove(packId, call)
		}
	}

	private fun extractTarBz2Safely(archive: File, destDir: File, cancelled: AtomicBoolean) {
		val destCanonical = destDir.canonicalFile
		var extractedBytes = 0L
		val buf = ByteArray(65536)

		BufferedInputStream(FileInputStream(archive), 65536).use { raw ->
			BZip2CompressorInputStream(raw, true).use { bz2 ->
				TarArchiveInputStream(bz2).use { tar ->
					while (true) {
						if (cancelled.get()) throw CancelledException()
						val entry = tar.nextEntry ?: break
						if (entry.isSymbolicLink || entry.isLink) continue
						val rawName = entry.name.replace('\\', '/').trimStart('/')
						if (rawName.isEmpty()) continue
						// Strip the single top-level archive folder (e.g. `vits-piper-.../`).
						val stripped = rawName.substringAfter('/', missingDelimiterValue = rawName)
						if (stripped.isEmpty()) continue
						// Never unpack bundled GPL espeak-ng data onto the device.
						if (stripped == "espeak-ng-data" || stripped.startsWith("espeak-ng-data/")) continue
						if (stripped.contains("..")) throw IOException("Unsafe archive path: $stripped")

						val outFile = File(destCanonical, stripped).canonicalFile
						val basePath = destCanonical.path + File.separator
						if (!outFile.path.startsWith(basePath)) {
							throw IOException("Archive path escaped destination directory.")
						}
						if (entry.isDirectory) {
							outFile.mkdirs()
							continue
						}
						outFile.parentFile?.mkdirs()
						FileOutputStream(outFile).use { out ->
							while (true) {
								if (cancelled.get()) throw CancelledException()
								val n = tar.read(buf)
								if (n <= 0) break
								extractedBytes += n
								if (extractedBytes > MAX_UNPACKED_BYTES) {
									throw IOException("Voice pack exceeded maximum unpacked size.")
								}
								out.write(buf, 0, n)
							}
						}
					}
				}
			}
		}
	}

	private fun loadInitialActiveId(): String {
		val saved = prefs.getString(PREF_ACTIVE, SYSTEM_ID)?.trim().orEmpty()
		if (saved.isEmpty() || saved == SYSTEM_ID) return SYSTEM_ID
		val spec = findPack(saved) ?: return SYSTEM_ID
		return if (isInstalled(spec, File(rootDir, spec.id))) spec.id else SYSTEM_ID
	}

	private fun setActive(id: String) {
		if (activeVoiceId == id) return
		activeVoiceId = id
		prefs.edit().putString(PREF_ACTIVE, id).apply()
		onActiveChanged(id)
	}

	private fun emitStatus(): JSObject {
		val status = statusJson()
		onChange(status)
		return status
	}

	private fun isInstalled(spec: PackSpec, dir: File): Boolean {
		if (!dir.isDirectory || !File(dir, READY_MARKER).isFile) return false
		return spec.requiredFiles.all { rel ->
			val f = File(dir, rel)
			f.isFile && f.length() > 0L
		}
	}

	private fun installedTotalBytes(): Long {
		var total = 0L
		for (spec in CATALOG) {
			val dir = File(rootDir, spec.id)
			if (isInstalled(spec, dir)) total += directorySize(dir)
		}
		return total
	}

	private fun reservedDownloadBytes(excludeId: String? = null): Long {
		var total = 0L
		for ((id, st) in states) {
			if (!st.active || id == excludeId) continue
			val spec = findPack(id) ?: continue
			total += spec.estimatedDiskBytes
		}
		return total
	}

	private fun pruneStaleTempFiles() {
		if (!rootDir.isDirectory) return
		val children = rootDir.listFiles() ?: return
		val validIds = CATALOG.map { it.id }.toSet()
		for (child in children) {
			if (child.name.contains(".staging") || child.name.endsWith(".tmp") || child.name !in validIds) {
				deleteRecursively(child)
			}
		}
	}

	private fun directorySize(dir: File): Long {
		var sum = 0L
		val stack = ArrayDeque<File>()
		stack.add(dir)
		while (stack.isNotEmpty()) {
			val cur = stack.removeLast()
			val files = cur.listFiles() ?: continue
			for (f in files) {
				if (f.isDirectory) stack.add(f) else sum += f.length()
			}
		}
		return sum
	}

	private fun deleteRecursively(file: File) {
		if (!file.exists()) return
		runCatching { file.deleteRecursively() }
	}

	private class CancelledException : Exception()

	companion object {
		const val SYSTEM_ID = "system"
		const val MAX_STORAGE_BYTES = 300L * 1024 * 1024
		private const val MAX_DOWNLOAD_BYTES = 200L * 1024 * 1024
		private const val MAX_UNPACKED_BYTES = 450L * 1024 * 1024
		private const val PREFS_NAME = "pine_voice_models"
		private const val PREF_ACTIVE = "active_voice_id"
		private const val READY_MARKER = ".ready"

		private const val RELEASE_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models"

		val CATALOG: List<PackSpec> = listOf(
			PackSpec(
				id = "supertonic-2",
				name = "Supertonic 2 (Multilingual)",
				engine = Engine.SUPERTONIC,
				languages = listOf("fr", "en", "es", "pt", "ko"),
				sizeBytes = 84_692_981L,
				estimatedDiskBytes = 100_000_000L,
				license = "OpenRAIL-M",
				licenseNote = "Model weights carry Supertone OpenRAIL-M use restrictions; downloaded on demand.",
				artifacts = listOf(
					Artifact(
						url = "$RELEASE_BASE/sherpa-onnx-supertonic-tts-int8-2026-03-06.tar.bz2",
						sha256 = "8c74359f63edd5045d47747f65331f0f6dbcbc91d7e898dd756d631295fe3259",
						sizeBytes = 84_692_981L,
						isTarBz2 = true,
					),
				),
				requiredFiles = listOf(
					"duration_predictor.int8.onnx",
					"text_encoder.int8.onnx",
					"vector_estimator.int8.onnx",
					"vocoder.int8.onnx",
					"tts.json",
					"unicode_indexer.bin",
					"voice.bin",
				),
				speakerId = 0,
				numSteps = 5,
				speed = 1.05f,
			),
			PackSpec(
				id = "supertonic-3",
				name = "Supertonic 3 (31 languages)",
				engine = Engine.SUPERTONIC,
				languages = listOf(
					"en", "fr", "de", "it", "es", "pt", "nl", "ja", "ko", "ar", "bg", "cs", "da", "el",
					"et", "fi", "hi", "hr", "hu", "id", "lt", "lv", "pl", "ro", "ru", "sk", "sl", "sv",
					"tr", "uk", "vi",
				),
				sizeBytes = 128_774_318L,
				estimatedDiskBytes = 155_000_000L,
				license = "OpenRAIL-M",
				licenseNote = "Model weights carry Supertone OpenRAIL-M use restrictions; downloaded on demand.",
				artifacts = listOf(
					Artifact(
						url = "$RELEASE_BASE/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2",
						sha256 = "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427",
						sizeBytes = 128_774_318L,
						isTarBz2 = true,
					),
				),
				requiredFiles = listOf(
					"duration_predictor.int8.onnx",
					"text_encoder.int8.onnx",
					"vector_estimator.int8.onnx",
					"vocoder.int8.onnx",
					"tts.json",
					"unicode_indexer.bin",
					"voice.bin",
				),
				speakerId = 0,
				numSteps = 5,
				speed = 1.05f,
			),
			PackSpec(
				id = "piper-fr-siwis",
				name = "Piper Français (Siwis)",
				engine = Engine.PIPER,
				languages = listOf("fr"),
				sizeBytes = 20_914_888L,
				estimatedDiskBytes = 22_000_000L,
				license = "CC-BY 4.0",
				licenseNote = null,
				artifacts = listOf(
					Artifact(
						url = "$RELEASE_BASE/vits-piper-fr_FR-siwis-medium-int8.tar.bz2",
						sha256 = "3909cff9b3cfd4820c66aa13bf554315c82e34899c161f0b446ece372bc4b5ec",
						sizeBytes = 20_914_888L,
						isTarBz2 = true,
					),
				),
				requiredFiles = listOf("fr_FR-siwis-medium.onnx", "tokens.txt"),
				modelFile = "fr_FR-siwis-medium.onnx",
				speakerId = 0,
				speed = 1.0f,
			),
			PackSpec(
				id = "piper-en-lessac",
				name = "Piper English (Lessac)",
				engine = Engine.PIPER,
				languages = listOf("en"),
				sizeBytes = 20_969_179L + 6_305_773L,
				estimatedDiskBytes = 28_000_000L,
				license = "Permissive",
				licenseNote = null,
				artifacts = listOf(
					Artifact(
						url = "$RELEASE_BASE/vits-piper-en_US-lessac-medium-int8.tar.bz2",
						sha256 = "f1c6d0295cf16087b05f80fdca5b44daca5cd78e2c425d419a42ba34929805f9",
						sizeBytes = 20_969_179L,
						isTarBz2 = true,
					),
					Artifact(
						url = "$RELEASE_BASE/lexicon-en-us.txt",
						sha256 = "8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a",
						sizeBytes = 6_305_773L,
						isTarBz2 = false,
						targetFileName = "lexicon-en-us.txt",
					),
				),
				requiredFiles = listOf("en_US-lessac-medium.onnx", "tokens.txt", "lexicon-en-us.txt"),
				modelFile = "en_US-lessac-medium.onnx",
				lexiconFile = "lexicon-en-us.txt",
				speakerId = 0,
				speed = 1.0f,
			),
		)
	}
}
