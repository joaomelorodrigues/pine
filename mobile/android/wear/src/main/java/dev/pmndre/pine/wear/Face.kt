package dev.pmndre.pine.wear

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser

private class Shape(val d: String, val x: Float, val y: Float, val gap: Float)

/** `FACES` of desktop/src/components/agent-face.tsx, on the same 100 by 100 grid. */
private val FACES = mapOf(
	"pine" to Shape("M50 13 72 42H63L84 80H16L37 42H28Z", 50f, 63f, 17f),
	"acorn" to Shape("M14 42C14 24 30 15 50 15S86 24 86 42ZM22 57H78C77 74 63 82 50 90 37 82 23 74 22 57Z", 50f, 67f, 20f),
	"mushroom" to Shape("M12 52C12 28 30 14 50 14S88 28 88 52ZM36 52H64V86H36Z", 50f, 38f, 22f),
	"leaf" to Shape("M18 82C12 42 40 16 84 16 88 58 60 88 18 82Z", 51f, 49f, 20f),
	"owl" to Shape("M20 15 38 25H62L80 15V60C80 78 67 87 50 87S20 78 20 60Z", 50f, 48f, 26f),
	"sprout" to Shape("M50 46C38.4 46 29 55.4 29 67 29 78.6 38.4 88 50 88 61.6 88 71 78.6 71 67 71 55.4 61.6 46 50 46ZM50 40C49 25 37 16 21 17 22 32 34 41 50 40ZM50 40C51 25 63 16 79 17 78 32 66 41 50 40Z", 50f, 66f, 17f),
	"log" to Shape("M14 42H56V22H70V42H86V80H14Z", 48f, 61f, 22f),
	"stone" to Shape("M24 80C10 76 10 52 24 37 40 21 66 21 79 39 92 58 88 80 73 81Z", 51f, 56f, 22f),
	"mountain" to Shape("M12 80 38 27 55 56 66 42 88 80Z", 42f, 64f, 17f),
	"cabin" to Shape("M50 16 85 47V84H15V47Z", 50f, 61f, 22f),
)

/** An agent's avatar, as the app draws it: a shape in the agent's color, with two eyes. */
@Composable
fun Face(face: String, color: Color, modifier: Modifier) {
	val shape = FACES[face] ?: FACES.getValue("pine")
	val path = remember(shape) { PathParser().parsePathString(shape.d).toPath() }
	Canvas(modifier) {
		scale(size.minDimension / 100f, Offset.Zero) {
			drawPath(path, color)
			drawPath(path, color, style = Stroke(10f, join = StrokeJoin.Round))
			for (side in listOf(-0.5f, 0.5f)) drawCircle(Color(0xFF141414), 6f, Offset(shape.x + side * shape.gap, shape.y))
		}
	}
}
