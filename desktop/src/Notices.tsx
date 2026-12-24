// The app's passing notices, at the top of the window: the stock toaster (components/ui/toast.tsx)
// stands at the bottom, over the composer. Same parts, turned over: a notice comes in from above,
// the pile grows downwards, and it is swiped away up or to the right.
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Toast, ToastAction, ToastClose, ToastContent, ToastDescription, ToastPortal, ToastProvider, ToastTitle, ToastViewport, toast, useToastManager } from "@/components/ui/toast";
import { cn } from "cn";

const ICONS: Record<string, ReactNode> = {
	success: <CircleCheckIcon aria-hidden="true" />,
	info: <InfoIcon aria-hidden="true" />,
	warning: <TriangleAlertIcon aria-hidden="true" />,
	error: <OctagonXIcon className="text-destructive" aria-hidden="true" />,
	loading: <Loader2Icon className="animate-spin" aria-hidden="true" />,
};

const FROM_TOP = cn(
	"top-0 bottom-auto origin-top",
	"[--offset-y:calc(var(--toast-offset-y)+calc(var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))]",
	"[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--peek))+(var(--shrink)*var(--height))))_scale(var(--scale))]",
	"data-starting-style:[transform:translateY(-150%)]",
	"[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(-150%)]",
);

function NoticeList() {
	const { toasts } = useToastManager();
	return toasts.map((t) => {
		const icon = t.type ? ICONS[t.type] : undefined;
		return (
			<Toast key={t.id} toast={t} swipeDirection={["up", "right"]} className={FROM_TOP}>
				<ToastContent>
					{icon ? <span data-slot="toast-icon" className="shrink-0 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4">{icon}</span> : null}
					<div className="flex min-w-0 flex-1 flex-col gap-1">
						<ToastTitle />
						<ToastDescription />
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
