import { ClockIcon, RadarIcon, WaypointsIcon } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { store } from "../model.ts";
import { openThing } from "../things.ts";

export function AutomationItems() {
	const defaultAgent = () => (store.agents.length === 1 ? store.agents[0].id : undefined);
	return (
		<>
			<DropdownMenuItem data-add="source" onClick={() => openThing({ kind: "source", defaultAgent: defaultAgent() })}>
				<RadarIcon />
				New source
			</DropdownMenuItem>
			<DropdownMenuItem data-add="schedule" onClick={() => openThing({ kind: "schedule", defaultAgent: defaultAgent() })}>
				<ClockIcon />
				New schedule
			</DropdownMenuItem>
			<DropdownMenuItem data-add="route" onClick={() => openThing({ kind: "route", defaultAgent: defaultAgent() })}>
				<WaypointsIcon />
				New route
			</DropdownMenuItem>
		</>
	);
}
