// The native plugin the mobile bridge talks to (mobile/src/plugin.ts, registered as `Pine`): what
// Electron's main process is for the desktop page. It holds the SSH sessions and the daemons'
// tokens and makes every call; the page never sees either. A computer paired by its link is reached
// the same way, SSH over a data channel the core opens (LibWebRtc.kt). What it decides lives in the
// core (../../../../../../../core, package pine.mobile.core, tested on the JVM): this file is the
// Android glue around it (the Keystore, the shelf, the WebView, intents, App Links, the back button,
// the app's life).
package dev.pmndre.pine

import android.Manifest
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebChromeClient
import com.getcapacitor.BridgeWebViewClient
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.json.JSONArray
import org.json.JSONObject
import pine.mobile.core.APP_ORIGIN
import pine.mobile.core.DeviceKey
import pine.mobile.core.KnownHosts
import pine.mobile.core.Page
import pine.mobile.core.Pines
import pine.mobile.core.Remote
import pine.mobile.core.SealedVault
import pine.mobile.core.Shelf
import pine.mobile.core.deviceName
import pine.mobile.core.mediaRequest
import pine.mobile.core.openedLink
import pine.mobile.core.outside
import pine.mobile.core.stays
import java.io.File
import java.lang.ref.WeakReference
import java.security.KeyStore
import java.security.Security
import java.util.Base64
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

@CapacitorPlugin(
	name = "Pine",
	permissions = [
		Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
		Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO]),
	],
)
class PinePlugin : Plugin() {
	private lateinit var pines: Pines
	private lateinit var device: DeviceKey
	@Volatile
	private var pendingTap: JSObject? = null
	private var askedNotificationPermission = false
	// Calls wait for the network: never on Capacitor's own thread, which every other call waits behind.
	private val work = Executors.newCachedThreadPool()
	private var connectivity: ConnectivityManager? = null
	private var networkCallback: ConnectivityManager.NetworkCallback? = null
	// The system bars' color and whether the page's theme is dark: pmndre's (index.css) until the page says.
	private var barColor = Color.parseColor("#1b1e28")
	private var barsDark = true
	/**
	 * What the computer is told this phone is called when it pairs, and what it lists in its Settings >
	 * Browser access: "Pine on" and the phone's model ("Pine on Pixel 9").
	 */
	private val phone = deviceName(Build.MODEL)
	/** Computers that announce themselves on this network, looked for only while the page asks (`nearby`). */
	private lateinit var browser: NearbyBrowser
	/** On-demand neural TTS voice pack catalog & bounded storage manager (ADR 0012). */
	private lateinit var voiceModels: PineVoiceModels
	/** Thread-safe sherpa-onnx neural TTS runner. */
	private lateinit var neuralTts: PineNeuralTts
	/** On-device dictation, started only when the owner taps the microphone in the composer. */
	private lateinit var voice: PineVoice
	/** On-device text-to-speech for Read Aloud. */
	private lateinit var speech: PineSpeech
	/** On-device wake-word spotter ("Hey Pine" / "Pine"). */
	private lateinit var wakeWord: PineWakeWord
	/** Whether the page asks to look: looking stops while the app is in the back, and starts again on its return. */
	private var looking = false
	private var resumed = false
	// A check from an earlier resume must not report focus after a pause.
	@Volatile
	private var focusRound = 0

	override fun load() {
		// Android carries a cut-down BouncyCastle under the name sshj asks for; the full one takes its place.
		Security.removeProvider(BouncyCastleProvider.PROVIDER_NAME)
		Security.addProvider(BouncyCastleProvider())
		val shelf = PrefsShelf(context.getSharedPreferences("pine", Context.MODE_PRIVATE))
		val vault = SealedVault(::keystoreKey, shelf)
		device = DeviceKey(vault)
		activeInstance = WeakReference(this)
		PineNotifier.ensureChannels(context)
		voiceModels = PineVoiceModels(
			context = context,
			onChange = { status -> notifyListeners("voiceModels", status) },
			onActiveChanged = { runCatching { work.execute { if (::neuralTts.isInitialized) neuralTts.unload() } } },
		)
		neuralTts = PineNeuralTts(voiceModels)
		voice = PineVoice(context) { event ->
			val type = event.optString("type")
			if (::wakeWord.isInitialized) {
				if (type == "done") wakeWord.setPaused("dictating", false)
				else if (type == "ready" || type == "partial" || type == "model") wakeWord.setPaused("dictating", true)
			}
			notifyListeners("voice", event)
		}
		speech = PineSpeech(context, neuralTts) { event ->
			val type = event.optString("type")
			if (::wakeWord.isInitialized) {
				if (type == "start") wakeWord.setPaused("speaking", true)
				else if (type == "done" || type == "remoteStop") wakeWord.setPaused("speaking", false)
			}
			notifyListeners("speech", event)
		}
		wakeWord = PineWakeWord(
			context = context,
			onState = { status -> notifyListeners("wakeWord", status) },
			onTriggered = { event -> notifyListeners("wakeWordTriggered", event) },
		)
		activity.intent?.let {
			if (!captureNotificationTap(it)) captureAssist(it)
		}
		val known = KnownHosts(vault)
		pines = Pines(Remote(device, known, LibWebRtc(context)), known, shelf, object : Page {
			override fun service(state: JSONObject) = notifyListeners("service", JSObject().put("state", state))
			override fun events(batch: List<Any>) = notifyListeners("events", JSObject().put("events", JSONArray(batch)))
			override fun connection(up: Boolean) = notifyListeners("connection", JSObject().put("connected", up))
		})
		WatchLink.use(pines)
		browser = NearbyBrowser(context) { list -> notifyListeners("nearby", JSObject().put("computers", list.getJSONArray("computers"))) }
		// When Wi-Fi, cellular, or VPN returns while the app is open, check/reconnect at once instead of waiting out backoff.
		val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
		if (cm != null) {
			val cb = object : ConnectivityManager.NetworkCallback() {
				override fun onAvailable(network: Network) {
					if (!resumed || !::pines.isInitialized) return
					work.execute { runCatching { pines.check() } }
				}
			}
			runCatching {
				cm.registerDefaultNetworkCallback(cb)
				connectivity = cm
				networkCallback = cb
			}
		}
		work.execute {
			IncomingShare.pruneStale(context.cacheDir)
			pruneClipboardImages(context.cacheDir)
			pruneOutgoingShares()
		}
		harden(bridge)
		// Posted: Capacitor's SystemBars paints the window's own background when it loads, before this runs.
		activity.window.decorView.post { paintBars() }
		// The back button closes what the page has open, else leaves: the page decides (the bridge's "back").
		activity.onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
			override fun handleOnBackPressed() {
				if (hasListeners("menu")) notifyListeners("menu", JSObject().put("command", "back")) else activity.moveTaskToBack(true)
			}
		})
	}

	/** The page's WebView as main.ts keeps the desktop window: no navigation away, no window, no permission. */
	private fun harden(bridge: Bridge) {
		bridge.setWebViewClient(PageClient(bridge))
		val web = bridge.webView
		web.settings.javaScriptCanOpenWindowsAutomatically = false
		web.settings.setSupportMultipleWindows(false)
		web.settings.allowFileAccess = false
		web.settings.setGeolocationEnabled(false)
		// Capacitor sets its own chrome client when it loads the page, after the plugins: this one follows it.
		// (Made now: it registers for the file chooser's result, which an activity takes only before it starts.)
		val chrome = Chrome(bridge)
		web.post { web.webChromeClient = chrome }
	}

	private inner class PageClient(bridge: Bridge) : BridgeWebViewClient(bridge) {
		override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
			val (path, search) = mediaRequest(request.url.toString()) ?: return super.shouldInterceptRequest(view, request)
			val range = request.requestHeaders.entries.firstOrNull { it.key.equals("range", ignoreCase = true) }?.value
			val answer = pines.media(request.method, path, search, range)
			val type = answer.headers["content-type"] ?: "application/octet-stream"
			val charset = Regex("charset=([^;]+)").find(type)?.groupValues?.get(1)?.trim()
			val reason = when (answer.status) {
				200 -> "OK"
				206 -> "Partial Content"
				404 -> "Not Found"
				415 -> "Unsupported Media Type"
				416 -> "Range Not Satisfiable"
				else -> "Error"
			}
			// Android WebView synthesizes Content-Type from the constructor argument and Content-Length
			// from the stream; repeating them in responseHeaders produces comma-joined headers
			// ("Content-Length: 0, <size>", "Content-Type: video/mp4, video/mp4") that break <video>.
			// Also, Chromium's AndroidStreamReaderURLLoader calls InputStream.skip(rangeStart) on
			// Range requests assuming the stream begins at byte 0; for a 206 stream that already
			// starts at `rangeStart`, absorb that leading skip so seeking does not skip past EOF.
			val headers = answer.headers.filterKeys { !it.equals("content-type", ignoreCase = true) && !it.equals("content-length", ignoreCase = true) }
			val skipStart = if (answer.status == 206) answer.headers["content-range"]?.let { RANGE_START.find(it)?.groupValues?.get(1)?.toLongOrNull() } ?: 0L else 0L
			val bodyLength = answer.headers["content-length"]?.trim()?.toLongOrNull()?.takeIf { it >= 0L }
			val body = MediaInputStream(answer.body, skipStart, bodyLength) { close ->
				runCatching { work.execute(close) }
			}
			return WebResourceResponse(type.substringBefore(';').trim(), charset, answer.status, reason, headers, body)
		}

		// The page stays the page; subframes only load the sandboxed design artboard; an address of the web opens in the phone's browser, anything else nowhere.
		override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
			val url = request.url.toString()
			if (request.isForMainFrame) {
				if (stays(url)) return false
				if (request.hasGesture() && outside(url)) openOutside(url)
				return true
			}
			return url != "$APP_ORIGIN/design.html"
		}
	}

	private class Chrome(bridge: Bridge) : BridgeWebChromeClient(bridge) {
		// The camera, the microphone, MIDI, protected media: none is given to the page. A photo comes through the file chooser.
		override fun onPermissionRequest(request: PermissionRequest) = request.deny()
		override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) = callback.invoke(origin, false, false)
		override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message): Boolean = false
		// Replace AOSP's gray circled play icon shown before a video decodes its first frame or fails.
		override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
	}

	private fun openOutside(url: String) {
		if (!outside(url)) return
		runCatching { activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
	}

	/** The key that seals what the vault keeps: made in the Android Keystore on first use, and never leaves it. */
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

	/** Runs `job` off Capacitor's thread; what it throws is the call's rejection, in words the page shows. */
	private fun later(call: PluginCall, job: () -> JSObject?) {
		try {
			work.execute {
				try {
					val out = job()
					if (out == null) call.resolve() else call.resolve(out)
				} catch (e: Exception) {
					call.reject(e.message ?: e.javaClass.simpleName)
				}
			}
		} catch (e: RejectedExecutionException) {
			// Capacitor drains calls already queued when the activity was destroyed.
			call.reject("The app is closing.")
		}
	}

	private fun hostOf(call: PluginCall): String = call.getString("host") ?: throw IllegalArgumentException("Name the machine.")

	private fun listed(hosts: List<String>) = JSObject().put("hosts", JSArray(hosts))

	@PluginMethod
	fun state(call: PluginCall) {
		val version = runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }.getOrNull() ?: ""
		// This build pairs with a computer by its link (the page then offers pairing first).
		// It also finds computers on this network and pairs with them without a code.
		call.resolve(JSObject().put("state", pines.state()).put("connected", pines.connected).put("version", version).put("canPair", true).put("canPairNearby", true))
	}

	/**
	 * The owner's yes, in the page, to a pairing link: read again by the core (an https service only,
	 * the machine id and code of their shape), which rejects anything else, or a second pairing.
	 */
	@PluginMethod
	fun pair(call: PluginCall) = later(call) { pines.pair(call.getString("link") ?: "", phone).let { null } }

	@PluginMethod
	fun cancelPairing(call: PluginCall) = later(call) { pines.cancelPairing().let { null } }

	/** Start or stop looking for computers on this network; what is found comes as `nearby` events, none at first. */
	@PluginMethod
	fun nearby(call: PluginCall) {
		val on = call.data.opt("on") as? Boolean ?: return call.reject("Say whether to look: on, true or false.")
		activity.runOnUiThread {
			looking = on
			if (on && resumed) browser.start() else browser.stop()
			call.resolve()
		}
	}

	/**
	 * The owner's tap on a computer found on the network: paired without a code, as user
	 * `nearby.<nonce>` with the nonce of its announcement. The core checks the id, the service and the
	 * nonce again (a machine id, an https origin, 22 base64url characters), and refuses a second pairing.
	 */
	@PluginMethod
	fun pairNearby(call: PluginCall) = later(call) {
		pines.pairNearby(call.getString("id") ?: "", call.getString("service") ?: "", call.getString("nonce") ?: "", phone).let { null }
	}

	/**
	 * The app was opened with an address of the web: an App Link of Pine's meeting service (the
	 * manifest's filter), or a view intent another app sent this activity by name. At its start
	 * (BridgeActivity hands the plugins the intent it started with) or while it runs (singleTask). It
	 * starts nothing: the page reads it as it reads a pasted link, says so when it is not one, and
	 * otherwise asks the owner, naming a service that is not Pine's own; only their yes calls `pair`.
	 * Kept until the page listens, for a link the app was started with. Only what comes as a pairing
	 * link (the core's `openedLink`, mobile/cases/opened-links.json): the service's own address
	 * without a pairing opens the app, and nothing more.
	 */
	override fun handleOnNewIntent(intent: Intent) {
		super.handleOnNewIntent(intent)
		if (captureNotificationTap(intent)) return
		if (captureAssist(intent)) return
		if (intent.action == Intent.ACTION_VIEW) {
			val link = openedLink(intent.dataString) ?: return
			notifyListeners("link", JSObject().put("link", link), true)
			return
		}
		val snap = IncomingShare.snapshot(intent) ?: return
		// Clear the launch share intent so an activity restart or history re-delivery never replays it.
		if (intent === activity.intent) activity.intent = Intent(Intent.ACTION_MAIN)
		work.execute {
			val payload = IncomingShare.stage(context, snap) ?: return@execute
			notifyListeners("share", payload, true)
		}
	}

	@PluginMethod
	fun readSharedFile(call: PluginCall) = later(call) {
		val id = call.getString("id") ?: throw IllegalArgumentException("Missing share id.")
		val fileId = call.getString("fileId") ?: throw IllegalArgumentException("Missing shared file id.")
		JSObject().put("data", IncomingShare.readFileBase64(context.cacheDir, id, fileId))
	}

	@PluginMethod
	fun clearShare(call: PluginCall) = later(call) {
		val id = call.getString("id") ?: return@later null
		IncomingShare.clear(context.cacheDir, id)
		null
	}

	@PluginMethod
	fun setShareTargets(call: PluginCall) = later(call) {
		val targets = call.data.optJSONArray("targets") ?: JSONArray()
		IncomingShare.publishTargets(context, targets)
		null
	}

	@PluginMethod
	fun ready(call: PluginCall) = later(call) { pines.ready().let { null } }

	@PluginMethod
	fun call(call: PluginCall) = later(call) {
		val body = call.data.opt("body").takeIf { it != null && it != JSONObject.NULL }
		val r = pines.call(call.getString("method") ?: "", call.getString("url") ?: "", body)
		JSObject().put("ok", r.ok).put("status", r.status).put("data", r.data)
	}

	@PluginMethod
	fun retry(call: PluginCall) = later(call) { pines.retry().let { null } }

	@PluginMethod
	fun use(call: PluginCall) = later(call) { pines.use(hostOf(call)).let { null } }

	@PluginMethod
	fun addHost(call: PluginCall) = later(call) { listed(pines.addHost(hostOf(call))) }

	@PluginMethod
	fun forgetHost(call: PluginCall) = later(call) { listed(pines.forgetHost(hostOf(call))) }

	@PluginMethod
	fun loadPrefs(call: PluginCall) = later(call) {
		val out = JSObject().put("hosts", JSArray(pines.hosts))
		pines.prefs?.let { text -> runCatching { JSONObject(text) }.getOrNull()?.let { out.put("prefs", it) } }
		pines.use?.let { out.put("use", it) }
		// The names paired computers gave, which the page shows in place of their machine ids.
		val names = pines.names
		if (names.isNotEmpty()) out.put("names", JSONObject(names))
		out
	}

	@PluginMethod
	fun savePrefs(call: PluginCall) = later(call) {
		pines.prefs = (call.getObject("prefs") ?: throw IllegalArgumentException("No preferences given.")).toString()
		null
	}

	@PluginMethod
	fun openExternal(call: PluginCall) {
		val url = call.getString("url") ?: ""
		if (!outside(url)) return call.reject("Only an address of the web (http or https) opens outside the app.")
		openOutside(url)
		call.resolve()
	}

	@PluginMethod
	fun share(call: PluginCall) {
		val title = call.getString("title")?.takeIf { it.isNotBlank() } ?: "Pine"
		val text = call.getString("text")?.takeIf { it.isNotEmpty() }
		val url = call.getString("url")?.takeIf { it.isNotEmpty() }
		if (url != null && !outside(url)) return call.reject("Only an address of the web (http or https) can be shared as a link.")
		val rawFiles = call.getArray("files")
		if (rawFiles != null && rawFiles.length() > 0) {
			if (rawFiles.length() > MAX_OUTGOING_SHARE_FILES) return call.reject("At most $MAX_OUTGOING_SHARE_FILES files can be shared at once.")
			work.execute {
				try {
					pruneOutgoingShares()
					val batchDir = File(File(context.cacheDir, OUTGOING_SHARE_DIR), UUID.randomUUID().toString())
					batchDir.mkdirs()
					val authority = "${context.packageName}.fileprovider"
					val uris = ArrayList<Uri>(rawFiles.length())
					val mimes = ArrayList<String>(rawFiles.length())
					val usedNames = HashSet<String>()
					var totalBytes = 0L
					for (i in 0 until rawFiles.length()) {
						val obj = rawFiles.optJSONObject(i) ?: throw IllegalArgumentException("Invalid shared file.")
						val b64 = obj.optString("base64", "")
						val bytes = Base64.getDecoder().decode(b64)
						totalBytes += bytes.size.toLong()
						if (totalBytes > MAX_OUTGOING_SHARE_BYTES) throw IllegalArgumentException("Shared files exceed the 50 MB limit.")
						val mime = obj.optString("mime", "").trim().ifEmpty { "application/octet-stream" }
						val fileName = uniqueShareName(cleanOutgoingName(obj.optString("name", "")), usedNames)
						val outFile = File(batchDir, fileName)
						outFile.writeBytes(bytes)
						uris.add(FileProvider.getUriForFile(context, authority, outFile))
						mimes.add(mime)
					}
					val combinedText = listOfNotNull(text, url).joinToString("\n").takeIf { it.isNotEmpty() }
					val send = if (uris.size == 1) {
						Intent(Intent.ACTION_SEND).apply {
							type = mimes[0]
							putExtra(Intent.EXTRA_STREAM, uris[0])
							putExtra(Intent.EXTRA_SUBJECT, title)
							putExtra(Intent.EXTRA_TITLE, title)
							if (combinedText != null) putExtra(Intent.EXTRA_TEXT, combinedText)
							clipData = ClipData.newRawUri(title, uris[0])
							addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
						}
					} else {
						Intent(Intent.ACTION_SEND_MULTIPLE).apply {
							type = commonMimeType(mimes)
							putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
							putExtra(Intent.EXTRA_SUBJECT, title)
							putExtra(Intent.EXTRA_TITLE, title)
							if (combinedText != null) putExtra(Intent.EXTRA_TEXT, combinedText)
							val clip = ClipData.newRawUri(title, uris[0])
							for (idx in 1 until uris.size) clip.addItem(ClipData.Item(uris[idx]))
							clipData = clip
							addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
						}
					}
					activity.runOnUiThread {
						activity.startActivity(Intent.createChooser(send, title))
						call.resolve(JSObject().put("completed", true))
					}
				} catch (e: Throwable) {
					call.reject(e.message ?: "Could not prepare files to share.")
				}
			}
			return
		}
		val body = when {
			text != null && url != null && !text.contains(url) -> "$text\n$url"
			url != null -> url
			text != null -> text
			else -> return call.reject("Nothing to share.")
		}
		val send = Intent(Intent.ACTION_SEND)
			.setType("text/plain")
			.putExtra(Intent.EXTRA_TEXT, body)
			.putExtra(Intent.EXTRA_SUBJECT, title)
			.putExtra(Intent.EXTRA_TITLE, title)
		activity.startActivity(Intent.createChooser(send, title))
		call.resolve(JSObject().put("completed", true))
	}

	private fun pruneOutgoingShares() {
		val root = File(context.cacheDir, OUTGOING_SHARE_DIR)
		if (!root.isDirectory) return
		val cutoff = System.currentTimeMillis() - OUTGOING_SHARE_TTL_MS
		root.listFiles()?.forEach { child ->
			if (child.lastModified() < cutoff) child.deleteRecursively()
		}
	}

	private fun cleanOutgoingName(raw: String): String {
		val base = raw.replace(Regex("[\\u0000-\\u001f\\u007f]"), "").trim().split('/', '\\').lastOrNull { it.isNotEmpty() } ?: ""
		val safe = base.replace(Regex("[<>:\"|?*]"), "_").trim()
		return if (safe.isEmpty() || safe == "." || safe == "..") "shared-file" else safe.take(200)
	}

	private fun uniqueShareName(base: String, used: MutableSet<String>): String {
		if (used.add(base)) return base
		val dot = base.lastIndexOf('.')
		val stem = if (dot > 0) base.substring(0, dot) else base
		val ext = if (dot > 0) base.substring(dot) else ""
		var n = 2
		while (true) {
			val candidate = "$stem-$n$ext"
			if (used.add(candidate)) return candidate
			n++
		}
	}

	private fun commonMimeType(mimes: List<String>): String {
		if (mimes.isEmpty()) return "*/*"
		val first = mimes[0]
		if (mimes.all { it == first }) return first
		val prefix = first.substringBefore('/', "")
		return if (prefix.isNotEmpty() && mimes.all { it.startsWith("$prefix/") }) "$prefix/*" else "*/*"
	}

	@PluginMethod
	fun copy(call: PluginCall) {
		val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
		clipboard.setPrimaryClip(ClipData.newPlainText("Pine", call.getString("text") ?: ""))
		call.resolve()
	}

	/**
	 * Writes a PNG image to the app's cache and places its FileProvider content URI on the Android
	 * clipboard (`image/png`), because Android System WebView's `navigator.clipboard.write` does not
	 * expose a shareable image URI to other apps like WhatsApp.
	 */
	@PluginMethod
	fun copyImage(call: PluginCall) {
		val encoded = call.getString("base64")?.trim() ?: ""
		if (encoded.isEmpty() || encoded.length > MAX_CLIPBOARD_IMAGE_BASE64) {
			return call.reject("not an image")
		}
		try {
			work.execute {
				try {
					val bytes = Base64.getDecoder().decode(encoded)
					if (bytes.isEmpty() || bytes.size > MAX_CLIPBOARD_IMAGE || !isValidPng(bytes)) {
						call.reject("not a valid image")
						return@execute
					}
					val dir = File(context.cacheDir, CLIPBOARD_DIR).apply { mkdirs() }
					val file = File(dir, "pine-${UUID.randomUUID().toString().replace("-", "").take(16)}.png")
					file.writeBytes(bytes)
					pruneClipboardImages(context.cacheDir, keep = file)
					val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
					val clip = ClipData.newUri(context.contentResolver, "Pine image", uri)
					Handler(Looper.getMainLooper()).post {
						try {
							val clipboard = context.applicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
							clipboard.setPrimaryClip(clip)
							call.resolve()
						} catch (e: Throwable) {
							call.reject(e.message ?: "Could not copy the image.")
						}
					}
				} catch (e: Throwable) {
					call.reject(e.message ?: "Could not copy the image.")
				}
			}
		} catch (_: RejectedExecutionException) {
			call.reject("Pine is closing.")
		}
	}

	private fun isValidPng(bytes: ByteArray): Boolean {
		if (bytes.size < PNG_HEADER.size) return false
		for (i in PNG_HEADER.indices) if (bytes[i] != PNG_HEADER[i]) return false
		val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
		BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
		return bounds.outWidth > 0 && bounds.outHeight > 0 && bounds.outMimeType == "image/png"
	}

	private fun pruneClipboardImages(cacheDir: File, keep: File? = null) {
		val dir = File(cacheDir, CLIPBOARD_DIR)
		if (!dir.isDirectory) return
		val cutoff = System.currentTimeMillis() - CLIPBOARD_STALE_MS
		val files = dir.listFiles()?.filter { it.isFile }?.sortedByDescending { it.lastModified() } ?: return
		var kept = if (keep != null) 1 else 0
		for (file in files) {
			if (keep != null && file == keep) continue
			if (kept < MAX_CLIPBOARD_FILES && file.lastModified() >= cutoff) {
				kept++
			} else {
				file.delete()
			}
		}
	}

	// The page's theme, reported by the bridge: a #rrggbb color and a boolean, and nothing else is taken.
	@PluginMethod
	fun systemBars(call: PluginCall) {
		val color = call.getString("color") ?: ""
		val dark = call.data.opt("dark")
		if (!BAR_COLOR.matches(color) || dark !is Boolean) return call.reject("The system bars take a color as #rrggbb and whether the theme is dark.")
		activity.runOnUiThread {
			barColor = Color.parseColor(color)
			barsDark = dark
			paintBars()
			call.resolve()
		}
	}

	/**
	 * With the WebView padded by the system bars (index.html has no viewport-fit=cover), what shows
	 * under them is the window's own background: it takes the page's color, and the icons are light
	 * on a dark theme. Before Android 15 the bars have colors of their own, which take it too.
	 */
	@Suppress("DEPRECATION")
	private fun paintBars() {
		val window = activity.window
		window.decorView.setBackgroundColor(barColor)
		if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
			window.statusBarColor = barColor
			window.navigationBarColor = barColor
		}
		// No grey veil over the navigation bar with its three buttons: the page's color, as it is.
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
		WindowCompat.getInsetsController(window, window.decorView).apply {
			isAppearanceLightStatusBars = !barsDark
			isAppearanceLightNavigationBars = !barsDark
		}
	}

	// SystemBars paints the window's background and icons for the system's theme again on a rotation
	// or a change of the system's theme: the page's are put back after it.
	override fun handleOnConfigurationChanged(newConfig: Configuration) {
		super.handleOnConfigurationChanged(newConfig)
		activity.window.decorView.post { paintBars() }
	}

	@PluginMethod
	fun leave(call: PluginCall) {
		activity.moveTaskToBack(true)
		call.resolve()
	}

	@PluginMethod
	fun publicKey(call: PluginCall) = later(call) { JSObject().put("key", device.publicKey) }

	@PluginMethod
	fun trustHostKey(call: PluginCall) = later(call) { pines.trust(hostOf(call), call.getString("fingerprint") ?: "").let { null } }

	@PluginMethod
	fun forgetHostKey(call: PluginCall) = later(call) { pines.forgetKey(hostOf(call)).let { null } }

	@PluginMethod
	fun pushStatus(call: PluginCall) = later(call) { buildPushStatus() }

	@PluginMethod
	fun voiceStart(call: PluginCall) {
		if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
			requestPermissionForAlias("microphone", call, "microphonePermissionCallback")
			return
		}
		startVoice(call)
	}

	@PermissionCallback
	private fun microphonePermissionCallback(call: PluginCall) {
		if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
			call.reject("Pine may not use the microphone. Allow Microphone in Settings > Apps > Pine > Permissions, then try again.")
			return
		}
		startVoice(call)
	}

	private fun startVoice(call: PluginCall) {
		if (::wakeWord.isInitialized) wakeWord.setPaused("dictating", true)
		voice.start(call.getString("language")) { error ->
			if (error != null) {
				if (::wakeWord.isInitialized) wakeWord.setPaused("dictating", false)
				call.reject(error)
			} else {
				call.resolve()
			}
		}
	}

	@PluginMethod
	fun voiceStop(call: PluginCall) {
		val cancel = call.getBoolean("cancel") == true
		voice.stop(cancel)
		if (cancel && ::wakeWord.isInitialized) wakeWord.setPaused("dictating", false)
		call.resolve()
	}

	@PluginMethod
	fun speak(call: PluginCall) {
		val text = call.getString("text").orEmpty()
		if (text.isNotBlank() && ::wakeWord.isInitialized) wakeWord.setPaused("speaking", true)
		speech.speak(
			text = text,
			id = call.getString("id"),
			language = call.getString("language"),
			flush = call.getBoolean("flush") == true,
		)
		call.resolve()
	}

	@PluginMethod
	fun speakStop(call: PluginCall) {
		speech.stop()
		if (::wakeWord.isInitialized) wakeWord.setPaused("speaking", false)
		call.resolve()
	}

	@PluginMethod
	fun speechSession(call: PluginCall) {
		val active = call.getBoolean("active") == true
		speech.setSession(
			active = active,
			title = call.getString("title"),
			subtitle = call.getString("subtitle"),
		)
		if (active) speech.warmUpNeural()
		call.resolve()
	}

	@PluginMethod
	fun voiceModelsStatus(call: PluginCall) = later(call) { voiceModels.statusJson() }

	@PluginMethod
	fun voiceModelSelect(call: PluginCall) = later(call) {
		val id = call.getString("id") ?: PineVoiceModels.SYSTEM_ID
		voiceModels.select(id)
	}

	@PluginMethod
	fun voiceModelDownload(call: PluginCall) = later(call) {
		val id = call.getString("id") ?: throw IllegalArgumentException("Missing voice pack id.")
		voiceModels.startDownload(id)
	}

	@PluginMethod
	fun voiceModelCancel(call: PluginCall) = later(call) {
		val id = call.getString("id") ?: throw IllegalArgumentException("Missing voice pack id.")
		voiceModels.cancelDownload(id)
	}

	@PluginMethod
	fun voiceModelDelete(call: PluginCall) = later(call) {
		val id = call.getString("id") ?: throw IllegalArgumentException("Missing voice pack id.")
		speech.stop()
		neuralTts.unload()
		voiceModels.deletePack(id)
	}

	@PluginMethod
	fun wakeWordStatus(call: PluginCall) = later(call) { wakeWord.statusJson() }

	@PluginMethod
	fun wakeWordSetEnabled(call: PluginCall) {
		val enabled = call.getBoolean("enabled") == true
		if (enabled && ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
			requestPermissionForAlias("microphone", call, "wakeWordPermissionCallback")
			return
		}
		later(call) { wakeWord.setEnabled(enabled) }
	}

	@PermissionCallback
	private fun wakeWordPermissionCallback(call: PluginCall) {
		if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
			call.reject("Pine may not use the microphone. Allow Microphone in Settings > Apps > Pine > Permissions, then try again.")
			return
		}
		later(call) { wakeWord.setEnabled(true) }
	}

	@PluginMethod
	fun wakeWordSetPhrase(call: PluginCall) = later(call) {
		wakeWord.setPhrase(call.getString("phrase"))
	}

	@PluginMethod
	fun wakeWordCancelDownload(call: PluginCall) = later(call) { wakeWord.cancelDownload() }

	@PluginMethod
	fun wakeWordDeleteModel(call: PluginCall) = later(call) { wakeWord.deleteModel() }

	@PluginMethod
	fun pushRequestPermission(call: PluginCall) {
		PineNotifier.ensureChannels(context)
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
			ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
		) {
			askedNotificationPermission = true
			requestPermissionForAlias("notifications", call, "notificationsPermissionCallback")
			return
		}
		if (NotificationManagerCompat.from(context).areNotificationsEnabled()) {
			PushStore.setEnabled(context, true)
			ensureFcmToken {
				later(call) { buildPushStatus() }
			}
		} else {
			later(call) { buildPushStatus() }
		}
	}

	@PermissionCallback
	private fun notificationsPermissionCallback(call: PluginCall) {
		val granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
			ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
		if (granted) {
			PushStore.setEnabled(context, true)
			ensureFcmToken {
				later(call) { buildPushStatus() }
			}
		} else {
			later(call) { buildPushStatus() }
		}
	}

	@PluginMethod
	fun pushConfigure(call: PluginCall) = later(call) {
		val enabled = call.data.opt("enabled") as? Boolean
		val live = call.data.opt("liveActivities") as? Boolean
		if (enabled != null) {
			PushStore.setEnabled(context, enabled)
			if (enabled) {
				PineNotifier.ensureChannels(context)
				if (isFirebaseReady()) {
					runCatching {
						val fm = FirebaseMessaging.getInstance()
						fm.isAutoInitEnabled = true
						fm.token.addOnSuccessListener { token ->
							if (!token.isNullOrBlank()) {
								PushStore.setFcmToken(context, token)
								notifyListeners("pushToken", JSObject().put("token", token))
							}
						}
					}
				}
			} else if (isFirebaseReady()) {
				runCatching { FirebaseMessaging.getInstance().isAutoInitEnabled = false }
			}
		}
		if (live != null) {
			PushStore.setLiveActivitiesEnabled(context, live)
		}
		val machineId = call.getString("machineId")?.trim() ?: ""
		val service = call.getString("service")?.trim() ?: ""
		val hostPushKey = call.getString("hostPushKey")?.trim() ?: ""
		if (machineId.isNotEmpty() && service.isNotEmpty() && hostPushKey.isNotEmpty()) {
			PushStore.saveHostRoute(context, PushHostRoute(machineId = machineId, service = service, hostPushKey = hostPushKey))
		}
		buildPushStatus()
	}

	@PluginMethod
	fun pushOpenSettings(call: PluginCall) {
		val section = call.getString("section")
		val fallback = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
			.putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
			.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
		val primary = if (section == "live" && Build.VERSION.SDK_INT >= 36) {
			Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS)
				.putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
				.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
		} else {
			fallback
		}
		runCatching { activity.startActivity(primary) }
			.onFailure {
				if (primary !== fallback) runCatching { activity.startActivity(fallback) }
			}
		call.resolve()
	}

	@PluginMethod
	fun pushConsumeTap(call: PluginCall) {
		val tap = pendingTap
		pendingTap = null
		val out = JSObject()
		if (tap != null) out.put("tap", tap)
		call.resolve(out)
	}

	@PluginMethod
	fun pushClearAll(call: PluginCall) {
		val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
		val includeLive = call.getBoolean("includeLive", false) ?: false
		if (nm != null) {
			if (includeLive) {
				nm.cancelAll()
			} else {
				for (item in nm.activeNotifications) {
					if (item.notification.channelId != PineNotifier.CHANNEL_LIVE) {
						nm.cancel(item.tag, item.id)
					}
				}
			}
		}
		call.resolve()
	}

	/** `pine://chat?agent=…&session=…`: a notification another app showed for pine (ntfy), tapped. */
	private fun chatLink(intent: Intent): JSObject? {
		val uri = intent.data ?: return null
		if (intent.action != Intent.ACTION_VIEW || uri.scheme != "pine" || uri.host != "chat") return null
		fun part(name: String) = runCatching { uri.getQueryParameter(name) }.getOrNull()?.takeIf { it.isNotBlank() && it.length <= 200 }
		val agent = part("agent") ?: return null
		return JSObject().put("agent", agent).apply {
			part("session")?.let { put("session", it) }
			part("machine")?.let { put("machineId", it) }
		}
	}

	private fun captureNotificationTap(intent: Intent): Boolean {
		val link = chatLink(intent)
		if (link == null && !intent.getBooleanExtra(PineNotifier.EXTRA_TAP, false)) return false
		val payload = link ?: JSObject().apply {
			intent.getStringExtra(PineNotifier.EXTRA_MACHINE_ID)?.takeIf { it.isNotBlank() }?.let { put("machineId", it) }
			intent.getStringExtra(PineNotifier.EXTRA_AGENT)?.takeIf { it.isNotBlank() }?.let { put("agent", it) }
			intent.getStringExtra(PineNotifier.EXTRA_SESSION)?.takeIf { it.isNotBlank() }?.let { put("session", it) }
			intent.getStringExtra(PineNotifier.EXTRA_APPROVAL_ID)?.takeIf { it.isNotBlank() }?.let { put("approvalId", it) }
			intent.getStringExtra(PineNotifier.EXTRA_QUESTION_ID)?.takeIf { it.isNotBlank() }?.let { put("questionId", it) }
			intent.getStringExtra(PineNotifier.EXTRA_ALERT_ID)?.takeIf { it.isNotBlank() }?.let { put("alertId", it) }
		}
		if (intent === activity.intent) activity.intent = Intent(Intent.ACTION_MAIN)
		pendingTap = payload
		notifyListeners("notificationTap", payload, true)
		return true
	}

	private fun captureAssist(intent: Intent): Boolean {
		if (intent.action != Intent.ACTION_ASSIST) return false
		if (intent === activity.intent) activity.intent = Intent(Intent.ACTION_MAIN)
		notifyListeners("menu", JSObject().put("command", "assist"), true)
		return true
	}

	private fun isFirebaseReady(): Boolean {
		return runCatching {
			if (FirebaseApp.getApps(context).isNotEmpty()) return true
			FirebaseApp.initializeApp(context) != null
		}.getOrDefault(false)
	}

	private fun ensureFcmToken(done: (String?) -> Unit) {
		if (!isFirebaseReady()) {
			done(PushStore.fcmToken(context))
			return
		}
		runCatching {
			val fm = FirebaseMessaging.getInstance()
			fm.isAutoInitEnabled = true
			fm.token.addOnCompleteListener { task ->
				val token = if (task.isSuccessful) task.result?.takeIf { it.isNotBlank() } else null
				if (token != null) PushStore.setFcmToken(context, token)
				done(token ?: PushStore.fcmToken(context))
			}
		}.onFailure {
			done(PushStore.fcmToken(context))
		}
	}

	private fun notificationPermissionState(): String {
		if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
			if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
				val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
				if (!granted && !askedNotificationPermission) return "prompt"
			}
			return "denied"
		}
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
			val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
			if (!granted) return if (askedNotificationPermission) "denied" else "prompt"
		}
		return "granted"
	}

	private fun buildPushStatus(): JSObject {
		val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
		val pushKey = PushStore.pushKeyPair(context).publicKey
		val out = JSObject()
			.put("supported", true)
			.put("platform", "android")
			.put("firebaseReady", isFirebaseReady())
			.put("permission", notificationPermissionState())
			.put("enabled", PushStore.isEnabled(context))
			.put("liveActivities", PushStore.liveActivitiesEnabled(context))
			.put("deviceId", device.deviceId)
			.put("pushKey", pushKey)
		if (Build.VERSION.SDK_INT >= 36 && nm != null) {
			out.put("promotedAllowed", runCatching { nm.canPostPromotedNotifications() }.getOrDefault(false))
		}
		PushStore.fcmToken(context)?.let { out.put("token", it) }
		return out
	}

	// Android may cut the link while the app is in the back: on its return the pine in use is checked
	// (and connected again when it no longer answers) before the page is told it has the focus.
	override fun handleOnResume() {
		if (!::pines.isInitialized) return
		resumed = true
		inFront = true
		val mine = ++focusRound
		if (looking) browser.start()
		if (::wakeWord.isInitialized) {
			wakeWord.setPaused("hidden", false)
			wakeWord.startIfEnabled()
		}
		work.execute {
			if (mine != focusRound) return@execute
			runCatching { pines.check() }
			activity.runOnUiThread {
				if (mine == focusRound) notifyListeners("focus", JSObject().put("focused", true))
			}
		}
	}

	override fun handleOnPause() {
		// Looking for computers costs the network's multicast and the battery: never while in the back.
		resumed = false
		inFront = false
		focusRound++
		if (::voice.isInitialized) voice.cancelFromLifecycle()
		if (::speech.isInitialized) speech.stopFromLifecycle()
		if (::wakeWord.isInitialized) wakeWord.setPaused("hidden", true)
		if (::browser.isInitialized) browser.stop()
		if (::pines.isInitialized) pines.pause()
		notifyListeners("focus", JSObject().put("focused", false))
	}

	override fun handleOnDestroy() {
		activeInstance = null
		WatchLink.use(null)
		resumed = false
		focusRound++
		if (::voice.isInitialized) voice.cancelFromLifecycle()
		if (::speech.isInitialized) speech.shutdown()
		if (::wakeWord.isInitialized) wakeWord.shutdown()
		if (::voiceModels.isInitialized) voiceModels.shutdown()
		networkCallback?.let { cb -> runCatching { connectivity?.unregisterNetworkCallback(cb) } }
		networkCallback = null
		connectivity = null
		if (::browser.isInitialized) browser.close()
		if (::pines.isInitialized) work.execute { pines.close() }
		work.shutdown()
	}

	private class PrefsShelf(private val prefs: android.content.SharedPreferences) : Shelf {
		override fun get(name: String): String? = prefs.getString(name, null)
		override fun set(name: String, value: String?) {
			prefs.edit().apply { if (value == null) remove(name) else putString(name, value) }.commit()
		}
	}

	private class MediaInputStream(
		input: java.io.InputStream,
		private var virtualSkip: Long,
		private var remaining: Long?,
		private val closeAsync: (() -> Unit) -> Unit,
	) : java.io.FilterInputStream(input) {
		private val closed = AtomicBoolean()

		override fun skip(n: Long): Long {
			if (n <= 0L) return 0L
			if (virtualSkip > 0L) {
				val absorbed = minOf(n, virtualSkip)
				virtualSkip -= absorbed
				return absorbed
			}
			val skipped = super.skip(n)
			if (skipped > 0L) remaining = remaining?.let { maxOf(0L, it - skipped) }
			return skipped
		}

		override fun read(): Int {
			val b = super.read()
			if (b >= 0) remaining = remaining?.let { maxOf(0L, it - 1L) }
			return b
		}

		override fun read(b: ByteArray, off: Int, len: Int): Int {
			val n = super.read(b, off, len)
			if (n > 0) remaining = remaining?.let { maxOf(0L, it - n) }
			return n
		}

		// Chromium's AndroidStreamReaderURLLoader calls available() before skip(rangeStart) to
		// compute byte-range bounds and Content-Length, expecting the total stream length from byte 0.
		override fun available(): Int = remaining?.let { minOf(virtualSkip + it, Int.MAX_VALUE.toLong()).toInt() } ?: super.available()

		// Chromium calls InputStreamUtil.close() synchronously on Chrome_IOThread; offload close
		// so a slow or stalled stream never freezes Viz BeginFrame and ANRs the UI.
		override fun close() {
			if (!closed.compareAndSet(false, true)) return
			if (`in` is java.io.ByteArrayInputStream) return
			closeAsync { runCatching { super.close() } }
		}
	}

	companion object {
		@Volatile
		private var activeInstance: WeakReference<PinePlugin>? = null

		/** Whether the owner has the app in front of them (WatchLink). */
		@Volatile
		var inFront = false
			private set

		@JvmStatic
		fun onPushTokenRefreshed(token: String) {
			val plugin = activeInstance?.get() ?: return
			plugin.notifyListeners("pushToken", JSObject().put("token", token))
		}

		private const val KEY_ALIAS = "pine-vault"
		const val CLIPBOARD_DIR = "clipboard-images"
		const val MAX_CLIPBOARD_IMAGE = 25 * 1024 * 1024
		const val MAX_CLIPBOARD_IMAGE_BASE64 = ((MAX_CLIPBOARD_IMAGE + 2) / 3) * 4
		const val MAX_CLIPBOARD_FILES = 5
		const val CLIPBOARD_STALE_MS = 60L * 60L * 1000L
		val PNG_HEADER = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
		const val OUTGOING_SHARE_DIR = "shared-out"
		const val MAX_OUTGOING_SHARE_FILES = 10
		const val MAX_OUTGOING_SHARE_BYTES = 50L * 1024L * 1024L
		const val OUTGOING_SHARE_TTL_MS = 60L * 60L * 1000L
		val BAR_COLOR = Regex("^#[0-9a-fA-F]{6}$")
		val RANGE_START = Regex("^bytes ([0-9]{1,15})-")
	}
}
