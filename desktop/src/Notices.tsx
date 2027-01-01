// The app's passing notices, at the top of the window: the stock toaster (components/ui/toast.tsx)
// stands at the bottom, over the composer. Same parts, turned over: a notice comes in from the right
// and leaves there, the pile grows downwards, and it is swiped away up or to the right.
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Toast, ToastAction, ToastClose, ToastContent, ToastDescription, ToastPortal, ToastProvider, ToastTitle, ToastViewport, toast, useToastManager } from "@/components/ui/toast";
import { cn } from "cn";

const ICONS: Record<string, ReactNode> = {
	success: <CircleCheckIcon aria-hidden="true" />,
	info: <InfoIcon aria-hidden="true" />,
	warning: <TriangleAlertIcon aria-hidden="true" />,
	error: <OctagonXIcon aria-hidden="true" />,
	loading: <Loader2Icon className="animate-spin" aria-hidden="true" />,
};

const FROM_TOP = cn(
	"top-0 bottom-auto origin-top",
	"[--offset-y:calc(var(--toast-offset-y)+calc(var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))]",
	"[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--peek))+(var(--shrink)*var(--height))))_scale(var(--scale))]",
	// Off the window's right edge, past the margin and the shadow, at the height it has in the pile.
	// Below sm the pile is centred, so half the window is still to cross.
	"[--away:calc(50vw+50%+3rem)] sm:[--away:calc(100%+4rem)]",
	// Its height is not measured yet as it comes in: without the 0px the whole transform is void, and it jumps.
	"[--pile-y:calc((var(--toast-index)*var(--peek))+(var(--shrink)*var(--height,0px)))] data-expanded:[--pile-y:var(--offset-y)]",
	"[&[data-starting-style]:not([data-limited])]:[transform:translateX(var(--away))_translateY(var(--pile-y))]",
	"[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateX(var(--away))_translateY(var(--pile-y))]",
);

/** What a notice is about, by its color: its edge, its icon and a wash of it on the fill. */
const TONES: Record<string, string> = {
	success: "[--tone:var(--positive-ink)]",
	info: "[--tone:var(--hunk-ink)]",
	warning: "[--tone:var(--warn-ink)]",
	error: "[--tone:var(--danger-ink)]",
};
// The stock fill is the panels' own, and its shadow is lost on a black page: in a dark theme a notice came in unseen.
const STANDS_OUT = cn(
	"border-[color-mix(in_oklab,var(--tone)_55%,var(--popover))] bg-[color-mix(in_oklab,var(--tone)_12%,var(--popover))]",
	"shadow-[0_12px_32px_-4px_rgb(0_0_0/0.35),0_4px_12px_-2px_rgb(0_0_0/0.25)]",
);

function NoticeList() {
	const { toasts } = useToastManager();
	return toasts.map((t) => {
		const icon = t.type ? ICONS[t.type] : undefined;
		return (
			<Toast key={t.id} toast={t} swipeDirection={["up", "right"]} className={cn(FROM_TOP, STANDS_OUT, (t.type && TONES[t.type]) || "[--tone:var(--muted-foreground)]")}>
				<ToastContent>
					{icon ? <span data-slot="toast-icon" className="shrink-0 text-(--tone) [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4">{icon}</span> : null}
					<div className="flex min-w-0 flex-1 flex-col gap-1">
						<ToastTitle />
						{/* Alone it is the whole notice, and reads as one. */}
						<ToastDescription className={t.title ? undefined : "text-foreground"} />
					</div>
					<ToastAction />
					<ToastClose />
				</ToastContent>
			</Toast>
		);
	});
}

export function Notices() {
	return (
		<ToastProvider toastManager={toast}>
			<ToastPortal>
				{/* Under the title bar, where the window's buttons are, and under a phone's status bar. */}
				<ToastViewport className="top-[calc(env(safe-area-inset-top)+3rem)] bottom-auto">
					<NoticeList />
				</ToastViewport>
			</ToastPortal>
		</ToastProvider>
	);
}
