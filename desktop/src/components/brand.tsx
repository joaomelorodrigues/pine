import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";
import { store, useModel } from "../model.ts";

/** The logo the app wears: the owner's where there is one, else pine's mark. Sized by `className` (`size-*`). */
export function BrandLogo({ className }: { className?: string }) {
	const { logo } = useModel(store).brand;
	return logo ? <img src={logo} alt="" draggable={false} data-slot="brand-logo" className={cn("size-4.5 shrink-0 object-contain", className)} /> : <Logo className={className} />;
}
