/**
 * Pure direction-and-bottom morph state machine for `ComposerDock`.
 *
 * Designed to pair with a 100% GPU compositor overlay (`transform`, `clip-path`, `opacity` only):
 * - While untouched (`manual: false`), scrolling UP by `>= DOCK_MORPH_UP_PX` (`24px`, ignoring
 *   macOS/iOS overscroll bounce) collapses the card to the `38px` single-line dense bar, and
 *   scrolling DOWN by `>= DOCK_MORPH_DOWN_PX` (`24px`, or into the bottom `24px` band) re-expands it.
 * - Once the owner explicitly expands (`expandDockManually`) or collapses (`collapseDockManually`)
 *   the dock, `manual: true` locks out scroll-driven toggling in both directions so scrolling never
 *   overrides the owner's explicit choice.
 */

export const DOCK_MORPH_UP_PX = 24;
export const DOCK_MORPH_DOWN_PX = 24;
export const DOCK_MORPH_REOPEN_PX = 24;
export const DOCK_MORPH_DENSE_HEIGHT_PX = 38;

/** Minimum scrollable overflow required before collapsing, so nearly-fitting chats stay calm. */
export const DOCK_MORPH_MIN_SCROLL_PX = 48;

export interface DockMorphState {
	/** Collapsed to the 38px single-line sticky bar. */
	dense: boolean;
	/** True once the owner explicitly folded or expanded the dock (scroll will not override it). */
	manual: boolean;
	/** Accumulated upward scroll travel (px) since last downward movement. */
	upTravel: number;
	/** Accumulated downward scroll travel (px) since last upward movement. */
	downTravel: number;
}

export const INITIAL_DOCK_MORPH: DockMorphState = {
	dense: false,
	manual: false,
	upTravel: 0,
	downTravel: 0,
};

export interface DockMorphScrollInput {
	scrollTop: number;
	maxScroll: number;
	fromBottom: number;
	prevScrollTop: number;
}

const clampScroll = (v: number, max: number) => (v < 0 ? 0 : v > max ? max : v);

/** Computes the initial morph state when attaching to a viewport (no transition on mount). */
export function initDockMorph(fromBottom: number, maxScroll: number): DockMorphState {
	if (maxScroll >= DOCK_MORPH_MIN_SCROLL_PX && fromBottom >= DOCK_MORPH_MIN_SCROLL_PX) {
		return { dense: true, manual: false, upTravel: 0, downTravel: 0 };
	}
	return INITIAL_DOCK_MORPH;
}

/** Advances the morph state on a viewport scroll event. */
export function stepDockMorphScroll(state: DockMorphState, input: DockMorphScrollInput): DockMorphState {
	if (state.manual) return state;

	const { maxScroll } = input;
	if (maxScroll < DOCK_MORPH_MIN_SCROLL_PX) {
		return !state.dense && state.upTravel === 0 && state.downTravel === 0 ? state : INITIAL_DOCK_MORPH;
	}

	const curTop = clampScroll(input.scrollTop, maxScroll);
	const prevTop = clampScroll(input.prevScrollTop, maxScroll);
	const fromBottom = Math.max(0, maxScroll - curTop);
	const delta = curTop - prevTop;

	if (state.dense) {
		if (delta > 0) {
			const downTravel = state.downTravel + delta;
			if (downTravel >= DOCK_MORPH_DOWN_PX || fromBottom <= DOCK_MORPH_REOPEN_PX) {
				return INITIAL_DOCK_MORPH;
			}
			return { ...state, downTravel, upTravel: 0 };
		}
		if (delta < 0 && state.downTravel !== 0) {
			return { ...state, downTravel: 0 };
		}
		return state;
	}

	if (delta < 0) {
		const upTravel = state.upTravel + -delta;
		if (upTravel >= DOCK_MORPH_UP_PX && fromBottom >= DOCK_MORPH_UP_PX) {
			return { dense: true, manual: false, upTravel: 0, downTravel: 0 };
		}
		return { ...state, upTravel, downTravel: 0 };
	}

	if (delta > 0 && state.upTravel !== 0) {
		return { ...state, upTravel: 0 };
	}

	return state;
}

/** Re-opens an auto-collapsed dense dock when the user wheels downward while already at the bottom edge. */
export function reopenDockOnWheelDown(state: DockMorphState, fromBottom: number, deltaY: number): DockMorphState {
	if (!state.dense || state.manual) return state;
	if (deltaY > 4 && fromBottom <= DOCK_MORPH_REOPEN_PX) {
		return INITIAL_DOCK_MORPH;
	}
	return state;
}

/** Explicitly expands the dock in place (`manual: true` keeps it open across subsequent scrolling). */
export function expandDockManually(): DockMorphState {
	return { dense: false, manual: true, upTravel: 0, downTravel: 0 };
}

/** Expands the dock while clearing any manual lock so subsequent scrolling resumes auto-morphing. */
export function expandDockAuto(): DockMorphState {
	return INITIAL_DOCK_MORPH;
}

/** Explicitly collapses the dock to the 38px dense bar (`manual: true` keeps it collapsed across scrolling). */
export function collapseDockManually(): DockMorphState {
	return { dense: true, manual: true, upTravel: 0, downTravel: 0 };
}
