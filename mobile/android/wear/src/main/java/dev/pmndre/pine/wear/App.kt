// The watch's screens: what needs the owner and the agents, an agent's latest chat, its other chats,
// and one request or question. Each asks the phone anew while it is in front.
package dev.pmndre.pine.wear

import android.app.Activity
import android.app.RemoteInput
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.ScalingLazyListScope
import androidx.wear.compose.foundation.lazy.ScalingLazyListState
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.foundation.requestFocusOnHierarchyActive
import androidx.wear.compose.foundation.rotary.RotaryScrollableDefaults
import androidx.wear.compose.foundation.rotary.rotaryScrollable
import androidx.wear.compose.material3.AlertDialog
import androidx.wear.compose.material3.AlertDialogDefaults
import androidx.wear.compose.material3.AppScaffold
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.ButtonDefaults
import androidx.wear.compose.material3.CheckboxButton
import androidx.wear.compose.material3.CircularProgressIndicator
import androidx.wear.compose.material3.ColorScheme
import androidx.wear.compose.material3.CompactButton
import androidx.wear.compose.material3.Dialog
import androidx.wear.compose.material3.EdgeButton
import androidx.wear.compose.material3.FilledTonalButton
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import androidx.wear.compose.material3.TitleCard
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import androidx.wear.input.RemoteInputIntentHelper
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Pine's green on black, with plain grays: Material's own lean to purple. */
private val Colors = ColorScheme(
	primary = Color(0xFF7FD6A9),
	primaryDim = Color(0xFF5DB88B),
	primaryContainer = Color(0xFF1D3B2D),
	onPrimary = Color(0xFF062015),
	onPrimaryContainer = Color(0xFFC9F2DC),
	surfaceContainerLow = Color(0xFF1C1C1E),
	surfaceContainer = Color(0xFF262628),
	surfaceContainerHigh = Color(0xFF303033),
	onSurface = Color(0xFFF2F2F3),
	onSurfaceVariant = Color(0xFFB4B4B8),
	outline = Color(0xFF7C7C80),
	outlineVariant = Color(0xFF48484B),
)

@Composable
fun App(pine: Pine) = MaterialTheme(colorScheme = Colors) {
	val nav = rememberSwipeDismissableNavController()
	// Asked until it is known, and then no more: it hardly changes. Until then it is the last one, or pine's own.
	var brand by remember { mutableStateOf(pine.last("brand")?.let(::brandOf)) }
	LaunchedEffect(Unit) {
		// The agents are what the owner waits for.
		if (brand != null) delay(5_000)
		while (true) {
			try {
				brand = pine.brand()
				break
			} catch (e: Trouble) {
				brand = brand ?: Brand("Pine", null, false)
				delay(10_000)
			}
		}
	}
	// The request or question that was opened: kept as it was read, so that a yes is to what was shown.
	var open by remember { mutableStateOf<Ask?>(null) }
	AppScaffold {
		SwipeDismissableNavHost(nav, startDestination = "home") {
			composable("home") {
				HomeScreen(pine, brand, { open = it; nav.navigate("ask") }, { nav.navigate("chat/${Uri.encode(it.id)}/${Uri.encode(it.name)}") })
			}
			composable("ask") {
				val ask = open
				if (ask == null) LaunchedEffect(Unit) { nav.popBackStack() } else AskScreen(pine, ask) { nav.popBackStack() }
			}
			composable("chat/{agent}/{name}") { at -> ChatScreen(pine, at.arguments?.getString("agent") ?: "", at.arguments?.getString("name") ?: "") }
		}
	}
}

/** What the phone last answered, and what went wrong since. */
private class Live<T>(val value: T?, /** From before: the answer is on its way. */ val old: Boolean, val trouble: String?, val again: () -> Unit)

/** Asks while the screen is in front, again after `every` (ms); what was read stays while a later try fails. `last` is shown until the first answer. */
@Composable
private fun <T> live(key: Any?, every: (T?) -> Long, last: () -> T?, read: suspend () -> T): Live<T> {
	var value by remember(key) { mutableStateOf(last()) }
	var old by remember(key) { mutableStateOf(true) }
	var trouble by remember(key) { mutableStateOf<String?>(null) }
	var round by remember { mutableIntStateOf(0) }
	val owner = LocalLifecycleOwner.current
	LaunchedEffect(key, round, owner) {
		owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
			while (true) {
				try {
					value = read()
					old = false
					trouble = null
				} catch (e: Trouble) {
					trouble = e.message
				}
				delay(every(value))
			}
		}
	}
	return Live(value, old, trouble) { trouble = null; round++ }
}

@Composable
private fun Page(state: ScalingLazyListState = rememberScalingLazyListState(), content: ScalingLazyListScope.() -> Unit) = ScreenScaffold(state) { padding ->
	ScalingLazyColumn(Modifier.fillMaxSize(), state, contentPadding = padding, verticalArrangement = Arrangement.spacedBy(6.dp), content = content)
}

/** The wait for the first answer, or why there is none. */
@Composable
private fun Waiting(of: Live<*>) = Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) {
	if (of.trouble == null) return@Box CircularProgressIndicator()
	Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
		Text(of.trouble, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium, maxLines = 6, overflow = TextOverflow.Ellipsis)
		Button(onClick = of.again) { Text("Try again") }
	}
}

/** At the end, where its going moves nothing under the owner's finger. */
private fun ScalingLazyListScope.updating(of: Live<*>) {
	if (of.old && of.trouble == null) item { Text("Updating…", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall) }
}

private fun ScalingLazyListScope.trouble(text: String?) {
	if (text != null) item { Text(text, color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall) }
}

@Composable
private fun HomeScreen(pine: Pine, brand: Brand?, onAsk: (Ask) -> Unit, onAgent: (Agent) -> Unit) {
	val home = live(Unit, { 10_000 }, { pine.last("home")?.let(::homeOf) }) { pine.home() }
	val now = home.value ?: return Waiting(home)
	Page {
		item { ListHeader { BrandMark(brand) } }
		trouble(home.trouble)
		items(now.asks, key = { it.key }) { ask ->
			TitleCard(onClick = { onAsk(ask) }, title = { Text("${ask.name} needs you", color = MaterialTheme.colorScheme.primary) }) {
				Text(ask.said ?: ask.text, maxLines = 3, overflow = TextOverflow.Ellipsis)
			}
		}
		items(now.agents, key = { it.id }) { agent ->
			FilledTonalButton(
				onClick = { onAgent(agent) },
				modifier = Modifier.fillMaxWidth(),
				icon = { Face(agent.face, colorOf(agent.color), Modifier.size(28.dp)) },
				secondaryLabel = if (agent.busy) { { Text("Working") } } else null,
			) { Text(agent.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }
		}
		updating(home)
	}
}

/** pine's mark (desktop/src/components/logo.tsx), for who has no logo of their own. */
@Composable
private fun PineMark(modifier: Modifier) {
	val color = MaterialTheme.colorScheme.onSurface
	Canvas(modifier) {
		val arm = size.width * 240 / 520
		drawRect(color, size = Size(size.width, arm))
		drawRect(color, Offset(size.width - arm, 0f), Size(arm, size.height))
	}
}

@Composable
private fun BrandMark(brand: Brand?) {
	if (brand == null) return
	Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
		if (brand.logo != null) Image(brand.logo, brand.name, Modifier.size(if (brand.bare) 32.dp else 24.dp), contentScale = ContentScale.Fit)
		else PineMark(Modifier.size(14.dp))
		if (!brand.bare) Text(brand.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
	}
}

@Composable
private fun colorOf(color: String?): Color = color?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() } ?: MaterialTheme.colorScheme.primary

/** An agent's chats, to open another one, or (null) a new one. */
@Composable
private fun ChatsScreen(pine: Pine, agent: String, name: String, open: (String?) -> Unit) {
	val chats = live(agent, { 10_000 }, { pine.last("chats", "agent" to agent)?.let(::chatsOf) }) { pine.chats(agent) }
	val now = chats.value ?: return Waiting(chats)
	Page {
		item { ListHeader { Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis) } }
		trouble(chats.trouble)
		item { Button(onClick = { open(null) }, modifier = Modifier.fillMaxWidth()) { Middle("New chat") } }
		items(now, key = { it.session }) { chat ->
			FilledTonalButton(
				onClick = { open(chat.session) },
				modifier = Modifier.fillMaxWidth(),
				secondaryLabel = if (chat.busy) { { Text("Working") } } else null,
			) { Text(chat.title.ifEmpty { "Untitled" }, maxLines = 2, overflow = TextOverflow.Ellipsis) }
		}
	}
}

@Composable
private fun ChatScreen(pine: Pine, agent: String, name: String) {
	var picking by rememberSaveable { mutableStateOf(false) }
	// How often a chat was picked: each starts anew, with nothing left of the one before.
	var picked by rememberSaveable { mutableIntStateOf(0) }
	// The chat stays the one that was opened, also when another of the agent's gets newer meanwhile.
	var session by rememberSaveable { mutableStateOf<String?>(null) }
	var fresh by rememberSaveable { mutableStateOf(false) }
	if (picking) {
		BackHandler { picking = false }
		return ChatsScreen(pine, agent, name) { session = it; fresh = it == null; picked++; picking = false }
	}
	val talk = live(picked to fresh, { if (it?.busy == true) 3_000 else 10_000 }, { if (fresh) null else pine.last("chat", "agent" to agent, "session" to session)?.let(::talkOf) }) {
		if (fresh) Talk(null, "New chat", false, emptyList()) else pine.chat(agent, session).also { session = it.session }
	}
	val now = talk.value ?: return Waiting(talk)
	val state = rememberScalingLazyListState()
	val last = now.messages.lastOrNull()?.id
	// The newest message is what the owner came for: the start of it, since it may be long.
	LaunchedEffect(last) { if (last != null) state.scrollToItem(now.messages.size) }
	val send: suspend (String) -> Unit = { text ->
		session = pine.ask("send", "agent" to agent, "session" to now.session, "text" to text).optString("session")
		fresh = false
		talk.again()
	}
	Writing(if (now.messages.isEmpty()) "Message" else "Reply", send) { button ->
		Page(state) {
			item { ListHeader { Text(now.title.ifEmpty { name }, maxLines = 1, overflow = TextOverflow.Ellipsis) } }
			items(now.messages, key = { it.id }) { Bubble(it) }
			if (now.busy) item { Text("Working…", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall) }
			trouble(talk.trouble)
			item { button() }
			item { FilledTonalButton(onClick = { picking = true }, modifier = Modifier.fillMaxWidth()) { Middle("Chats") } }
			updating(talk)
		}
	}
}

@Composable
private fun Bubble(message: Message) {
	val mine = message.who == "you"
	val colors = MaterialTheme.colorScheme
	Box(Modifier.fillMaxWidth().padding(start = if (mine) 20.dp else 0.dp, end = if (mine) 0.dp else 12.dp), if (mine) Alignment.CenterEnd else Alignment.CenterStart) {
		Text(
			message.text,
			Modifier.background(if (mine) colors.primaryContainer else colors.surfaceContainer, RoundedCornerShape(16.dp)).padding(horizontal = 12.dp, vertical = 8.dp),
			color = if (message.who == "error") colors.error else if (mine) colors.onPrimaryContainer else colors.onSurface,
			style = MaterialTheme.typography.bodyMedium,
		)
	}
}

/** A button's words, in the middle: the round screen cuts the sides. */
@Composable
private fun Middle(text: String) = Text(text, Modifier.fillMaxWidth(), textAlign = TextAlign.Center)

/**
 * Words of the owner's, spoken or typed with the watch's own input, and sent only once they were seen, on a
 * screen of their own. `content` places the button that starts it; it stands around the list and not in it, which
 * would drop the words when the button scrolls away. Left without sending, they wait behind the button.
 */
@Composable
private fun Writing(label: String, send: suspend (String) -> Unit, content: @Composable (button: @Composable () -> Unit) -> Unit) {
	var draft by rememberSaveable { mutableStateOf("") }
	var reading by rememberSaveable { mutableStateOf(false) }
	var trouble by remember { mutableStateOf<String?>(null) }
	var sending by remember { mutableStateOf(false) }
	val scope = rememberCoroutineScope()
	val input = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
		if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
		val words = RemoteInput.getResultsFromIntent(result.data)?.getCharSequence(WORDS)?.toString()?.trim()
		if (!words.isNullOrEmpty()) {
			draft = words
			reading = true
		}
	}
	val listen = {
		trouble = null
		input.launch(RemoteInputIntentHelper.createActionRemoteInputIntent().also { RemoteInputIntentHelper.putRemoteInputsExtra(it, listOf(RemoteInput.Builder(WORDS).setLabel(label).build())) })
	}
	content { Button(onClick = { if (draft.isEmpty()) listen() else reading = true }, modifier = Modifier.fillMaxWidth()) { Middle(if (draft.isEmpty()) label else "Draft") } }
	Dialog(visible = reading, onDismissRequest = { reading = false }) {
		val state = rememberLazyListState()
		// For the watch's crown or bezel.
		val focus = remember { FocusRequester() }
		ScreenScaffold(
			state,
			edgeButton = {
				EdgeButton(
					enabled = !sending,
					onClick = {
						sending = true
						trouble = null
						scope.launch {
							try {
								send(draft)
								reading = false
								draft = ""
							} catch (e: Trouble) {
								trouble = e.message
							} finally {
								sending = false
							}
						}
					},
				) { Text(if (sending) "Sending…" else "Send") }
			},
		) { padding ->
			LazyColumn(
				Modifier.fillMaxSize().requestFocusOnHierarchyActive().rotaryScrollable(RotaryScrollableDefaults.behavior(state), focus).padding(horizontal = 12.dp),
				state,
				contentPadding = padding,
				verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically),
				horizontalAlignment = Alignment.CenterHorizontally,
			) {
				item { Text(draft, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyLarge) }
				trouble?.let { item { Text(it, color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall) } }
				item { CompactButton(enabled = !sending, onClick = listen, colors = ButtonDefaults.filledTonalButtonColors()) { Text("Write again") } }
			}

		}
	}
}

private const val WORDS = "words"

@Composable
private fun AskScreen(pine: Pine, ask: Ask, done: () -> Unit) {
	var trouble by remember { mutableStateOf<String?>(null) }
	var sending by remember { mutableStateOf(false) }
	var sure by remember { mutableStateOf(false) }
	var picked by remember { mutableStateOf(emptySet<String>()) }
	val scope = rememberCoroutineScope()
	fun tell(op: String, field: Pair<String, Any>) {
		sending = true
		trouble = null
		scope.launch {
			try {
				pine.ask(op, "id" to ask.id, field)
				done()
			} catch (e: Trouble) {
				trouble = e.message
			} finally {
				sending = false
			}
		}
	}
	val quiet = MaterialTheme.colorScheme.onSurfaceVariant
	val answer: suspend (String) -> Unit = { text ->
		pine.ask("answer", "id" to ask.id, "text" to text)
		done()
	}
	Writing(if (ask.options.isEmpty()) "Answer" else "Something else", answer) { button ->
		Page {
			item { ListHeader { Text(ask.name, maxLines = 1, overflow = TextOverflow.Ellipsis) } }
			// The agent's own words first, then what pine itself says of it.
			ask.said?.let { item { Text(it, Modifier.fillMaxWidth()) } }
			item { Text(ask.text, Modifier.fillMaxWidth(), color = if (ask.said == null) MaterialTheme.colorScheme.onSurface else quiet) }
			ask.does?.let { item { Text(it, Modifier.fillMaxWidth(), color = quiet) } }
			ask.code?.let { code ->
				item {
					Text(
						code,
						Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer, RoundedCornerShape(12.dp)).padding(10.dp),
						style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
					)
				}
			}
			ask.why?.let { item { Text(it, Modifier.fillMaxWidth(), color = if (ask.critical) MaterialTheme.colorScheme.error else quiet, style = MaterialTheme.typography.bodySmall) } }
			if (ask.approval) {
				if (ask.phone) item { Text("Answer this one on your phone or computer.", Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.primary) }
				else item { Button(enabled = !sending, onClick = { if (ask.critical) sure = true else tell("decide", "allow" to true) }, modifier = Modifier.fillMaxWidth()) { Middle("Allow") } }
				item { FilledTonalButton(enabled = !sending, onClick = { tell("decide", "allow" to false) }, modifier = Modifier.fillMaxWidth()) { Middle("Deny") } }
			} else {
				items(ask.options) { option ->
					if (ask.many) CheckboxButton(option in picked, { picked = if (it) picked + option else picked - option }, Modifier.fillMaxWidth()) { Text(option) }
					else FilledTonalButton(enabled = !sending, onClick = { tell("answer", "text" to option) }, modifier = Modifier.fillMaxWidth()) { Middle(option) }
				}
				if (ask.many) item {
					Button(enabled = !sending && picked.isNotEmpty(), onClick = { tell("answer", "text" to ask.options.filter { it in picked }.joinToString(", ")) }, modifier = Modifier.fillMaxWidth()) { Middle("Send") }
				}
				item { button() }
			}
			trouble(trouble)
		}
	}
	AlertDialog(
		visible = sure,
		onDismissRequest = { sure = false },
		title = { Text("Allow this?") },
		text = { Text("It may not be possible to undo it.", textAlign = TextAlign.Center) },
		confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = { sure = false; tell("decide", "allow" to true) }) },
		dismissButton = { AlertDialogDefaults.DismissButton(onClick = { sure = false }) },
	)
}
