import type { VegakeyEmailUser } from "@vegakey/widget";
import { useState, type ReactNode } from "react";
import { AgentWalletGrant } from "./AgentWalletGrant";
import { AgentTable } from "./AgentTable";
import { AgentDeviceConnection } from "./AgentDeviceConnection";
import { clearProgramGrantsSnapshots } from "./program-grants-cache";

export function AgentsPage({
	user,
	heading,
	initialRequest,
	deviceCode = "",
}: {
	user: VegakeyEmailUser;
	heading: (actions: ReactNode) => ReactNode;
	initialRequest: string;
	deviceCode?: string;
}) {
	const [refreshKey, setRefreshKey] = useState(0);
	if (deviceCode)
		return (
			<AgentDeviceConnection
				key={JSON.stringify([user.id, deviceCode])}
				user={user}
				userCode={deviceCode}
				heading={heading}
				onCreated={() => {
					clearProgramGrantsSnapshots();
					setRefreshKey((value) => value + 1);
				}}
			/>
		);
	return (
		<AgentWalletGrant
			user={user}
			heading={heading}
			initialRequest={initialRequest}
			onCreated={() => {
				clearProgramGrantsSnapshots();
				setRefreshKey((value) => value + 1);
			}}
		>
			<AgentTable user={user} refreshKey={refreshKey} />
		</AgentWalletGrant>
	);
}
