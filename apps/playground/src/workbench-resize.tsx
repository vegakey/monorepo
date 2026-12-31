import * as stylex from "@stylexjs/stylex";
import { accountStyles as s } from "./accounts.stylex";
import type { useWorkbenchResize } from "./use-workbench-resize";
type Pane = "configuration" | "integration";
type WorkbenchResize = ReturnType<typeof useWorkbenchResize>;

export function WorkbenchSeparator({ side, resizing }: { side: Pane; resizing: WorkbenchResize }) {
	return (
		<div
			title="Drag to resize. Double-click to reset. Use arrow keys for precise changes."
			role="separator"
			aria-orientation="vertical"
			aria-label={
				side === "configuration" ? "Resize configuration panel" : "Resize integration panel"
			}
			aria-controls={`${side}-panel`}
			data-testid={`resize-${side}-panel`}
			tabIndex={0}
			{...resizing.separator(side)}
			{...stylex.props(
				s.resizeHandle,
				side === "configuration" ? s.resizeConfiguration : s.resizeIntegration,
				resizing.dragSide === side && s.resizeActive,
			)}
		>
			<span aria-hidden="true" {...stylex.props(s.resizeGrip)} />
		</div>
	);
}
