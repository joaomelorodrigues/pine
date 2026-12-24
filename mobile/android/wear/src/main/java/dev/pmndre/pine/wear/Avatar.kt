package dev.pmndre.pine.wear

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text

/** An agent's avatar, as the app draws it (desktop/src/components/agent-avatar.tsx): initials, or pine's mark, on the agent's color. */
@Composable
fun Avatar(agent: Agent) {
	val own = agent.color?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() }
	val on = if (own == null) MaterialTheme.colorScheme.onSurface else if (own.luminance() > 0.195f) Color(0xFF141414) else Color.White
	Box(Modifier.size(28.dp).background(own ?: MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(7.dp)), Alignment.Center) {
		if (agent.initials != null) Text(agent.initials, color = on, fontSize = 13.sp, maxLines = 1)
		else Canvas(Modifier.size(13.dp)) {
			// desktop/src/components/logo.tsx
			val arm = size.width * 240 / 520
			drawRect(on, size = Size(size.width, arm))
			drawRect(on, Offset(size.width - arm, 0f), Size(arm, size.height))
		}
	}
}
