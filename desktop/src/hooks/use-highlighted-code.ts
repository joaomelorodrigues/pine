import * as React from "react"
import type { GrammarState } from "shiki/core"
import { getLoadedHighlighter, loadHighlighter, type LineHighlighter } from "@/lib/highlighter"

export function useHighlightedCode(value: string, language: string) {
  // Trailing newlines would render as extra empty lines.
  const code = value.replace(/\r\n?/g, "\n").replace(/\n+$/, "")
  const syncHighlighter = getLoadedHighlighter(language)
  const [loaded, setLoaded] = React.useState<{
    language: string
    highlighter: LineHighlighter | null
  } | null>(null)
  const highlighter = syncHighlighter ?? (loaded?.language === language ? loaded.highlighter : null)

  React.useEffect(() => {
    if (syncHighlighter) return
    let cancelled = false
    loadHighlighter(language)
      .then((next) => {
        if (!cancelled) {
          setLoaded({ language, highlighter: next })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [language, syncHighlighter])

  // Keep committed complete lines in a ref so streaming only tokenizes newly completed lines + tail,
  // avoiding extra render passes from setState-during-render.
  const committedRef = React.useRef<{
    highlighter: LineHighlighter | null
    text: string
    lines: React.ReactNode[]
    state?: GrammarState
  }>({ highlighter: null, text: "", lines: [] })

  return React.useMemo(() => {
    if (!highlighter) {
      return code.split("\n")
    }
    let state = committedRef.current
    if (state.highlighter !== highlighter || !code.startsWith(state.text)) {
      state = { highlighter, text: "", lines: [] }
    }
    const end = code.lastIndexOf("\n") + 1
    if (end > state.text.length) {
      const result = highlighter.highlight(code.slice(state.text.length, end - 1), state.state)
      state = {
        highlighter,
        text: code.slice(0, end),
        lines: [...state.lines, ...result.lines],
        state: result.state,
      }
    }
    committedRef.current = state
    const tail = code.slice(end)
    return [...state.lines, highlighter.highlight(tail, state.state).lines[0]]
  }, [code, highlighter])
}
