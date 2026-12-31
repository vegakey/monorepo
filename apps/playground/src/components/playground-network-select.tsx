import { VegakeyPillSwitcher, VegakeySelect } from "@vegakey/design-system/react";
import type { PlaygroundNetwork } from "../../network-environment";
import { playgroundNetwork } from "../localnet-config";
import { playgroundNetworkSelectStyles as styles } from "./playground-network-select.stylex";

export function PlaygroundNetworkSelect({
	placement,
	onNetworkChange,
}: {
	placement: "header" | "sidebar";
	onNetworkChange(network: PlaygroundNetwork): void;
}) {
	if (playgroundNetwork !== "localnet" && playgroundNetwork !== "devnet") return null;
	const options = [
		{ value: "devnet", label: "Devnet" },
		{ value: "localnet", label: "Localnet" },
	] as const;
	if (placement === "sidebar")
		return (
			<VegakeyPillSwitcher
				ariaLabel="Playground network"
				xstyle={styles.sidebar}
				optionXstyle={styles.sidebarOption}
				value={playgroundNetwork}
				options={options}
				onValueChange={onNetworkChange}
			/>
		);
	return (
		<VegakeySelect
			id={`playground-network-${placement}`}
			aria-label="Playground network"
			size="compact"
			chevronSize={14}
			xstyle={[styles.trigger, styles.header]}
			popupXstyle={styles.popup}
			value={playgroundNetwork}
			options={options}
			onValueChange={onNetworkChange}
		/>
	);
}
