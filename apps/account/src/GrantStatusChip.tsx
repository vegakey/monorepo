import * as stylex from "@stylexjs/stylex";
import { approvalsStyles as s } from "./account-approvals.stylex";
import { statusLabels } from "./program-grant-format";
import type { ProgramGrantStatus } from "./program-grants-service";

export function GrantStatusChip({ status }: { status: ProgramGrantStatus }) {
	return (
		<span
			data-grant-status={status}
			{...stylex.props(s.statusChip, status === "active" && s.activeStatus)}
		>
			{statusLabels[status]}
		</span>
	);
}
