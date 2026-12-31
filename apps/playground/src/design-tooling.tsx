import { Agentation } from "agentation";
import { DialRoot, useDialKit } from "dialkit";
import "dialkit/styles.css";
import { useEffect } from "react";

export interface PlaygroundDials {
	readonly desktopHeight: number;
	readonly dotOpacity: number;
	readonly panelRadius: number;
	readonly phoneWidth: number;
	readonly previewInset: number;
}

export interface DesignToolingProps {
	readonly onChange: (dials: PlaygroundDials) => void;
}

export default function DesignTooling({ onChange }: DesignToolingProps) {
	const dials = useDialKit(
		"Playground preview",
		{
			desktopHeight: [1200, 560, 1200, 8],
			dotOpacity: [0.12, 0, 0.28, 0.01],
			panelRadius: [16, 0, 32, 8],
			phoneWidth: [480, 400, 520, 8],
			previewInset: [16, 0, 48, 8],
		},
		{
			id: "vegakey-playground-workbench-v3",
			persist: true,
		},
	);
	const { desktopHeight, dotOpacity, panelRadius, phoneWidth, previewInset } = dials;

	useEffect(() => {
		onChange({ desktopHeight, dotOpacity, panelRadius, phoneWidth, previewInset });
	}, [desktopHeight, dotOpacity, onChange, panelRadius, phoneWidth, previewInset]);

	return (
		<>
			<DialRoot defaultOpen={false} position="bottom-left" theme="dark" />
			<Agentation />
		</>
	);
}
