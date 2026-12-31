// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
export interface VegakeySuperellipseOptions {
	readonly exponent?: number;
	readonly height: number;
	readonly radius: number;
	readonly smoothing: number;
	readonly width: number;
}

export const VEGAKEY_CONTROL_HEIGHT = 36;
export const VEGAKEY_CONTROL_HEIGHT_SMALL = 28;
export const VEGAKEY_SUPERELLIPSE_EXPONENT = 5;
export const VEGAKEY_SUPERELLIPSE_SMOOTHING = 1;

const CORNER: readonly (readonly [
	readonly [number, number],
	readonly [number, number],
	readonly [number, number],
])[] = [
	[
		[0.3, 0],
		[0.473, 0],
		[0.619, 0.039],
	],
	[
		[0.804, 0.088],
		[0.912, 0.196],
		[0.961, 0.381],
	],
	[
		[1, 0.527],
		[1, 0.7],
		[1, 1],
	],
];

function coordinate(value: number): string {
	return value.toFixed(4);
}

function rotate90([x, y]: readonly [number, number], turns: number): [number, number] {
	switch (((turns % 4) + 4) % 4) {
		case 1:
			return [y, -x];
		case 2:
			return [-x, -y];
		case 3:
			return [-y, x];
		default:
			return [x, y];
	}
}

function cornerCubics(startX: number, startY: number, radius: number, turns: number): string {
	const place = (point: readonly [number, number]) => {
		const [x, y] = rotate90(point, turns);
		return `${coordinate(startX + x * radius)} ${coordinate(startY + y * radius)}`;
	};

	return CORNER.map(
		([control1, control2, end]) => `C ${place(control1)} ${place(control2)} ${place(end)}`,
	).join(" ");
}

function sampledCorner(
	startX: number,
	startY: number,
	radius: number,
	turns: number,
	exponent: number,
): string {
	const steps = 32;
	const power = 2 / exponent;
	const points: string[] = [];

	for (let index = 1; index <= steps; index += 1) {
		const theta = (index / steps) * (Math.PI / 2);
		const unitX = Math.sin(theta) ** power;
		const unitY = 1 - Math.cos(theta) ** power;
		const [x, y] = rotate90([unitX, unitY], turns);
		points.push(`L ${coordinate(startX + x * radius)} ${coordinate(startY + y * radius)}`);
	}

	return points.join(" ");
}

export function vegakeyControlRadius(height: number): number {
	return Math.round(height * 0.42);
}

export function vegakeyPillPath(width: number, height: number): string {
	const radius = Math.min(width, height) / 2;
	return [
		`M ${coordinate(radius)} 0`,
		`L ${coordinate(width - radius)} 0`,
		`A ${coordinate(radius)} ${coordinate(radius)} 0 0 1 ${coordinate(width)} ${coordinate(radius)}`,
		`L ${coordinate(width)} ${coordinate(height - radius)}`,
		`A ${coordinate(radius)} ${coordinate(radius)} 0 0 1 ${coordinate(width - radius)} ${coordinate(height)}`,
		`L ${coordinate(radius)} ${coordinate(height)}`,
		`A ${coordinate(radius)} ${coordinate(radius)} 0 0 1 0 ${coordinate(height - radius)}`,
		`L 0 ${coordinate(radius)}`,
		`A ${coordinate(radius)} ${coordinate(radius)} 0 0 1 ${coordinate(radius)} 0`,
		"Z",
	].join(" ");
}

export function vegakeySuperellipsePath({
	exponent = VEGAKEY_SUPERELLIPSE_EXPONENT,
	height,
	radius,
	smoothing,
	width,
}: VegakeySuperellipseOptions): string {
	const budget = Math.min(width, height) / 2;
	const normalizedSmoothing = Math.max(0, Math.min(1, smoothing));
	const resolvedRadius = Math.max(0, Math.min(radius, budget)) * (0.4 + 0.6 * normalizedSmoothing);

	if (resolvedRadius <= 0) {
		return `M 0 0 L ${coordinate(width)} 0 L ${coordinate(width)} ${coordinate(height)} L 0 ${coordinate(height)} Z`;
	}

	const useBezier = Math.abs(exponent - VEGAKEY_SUPERELLIPSE_EXPONENT) < 0.05;
	const corner = (startX: number, startY: number, turns: number) =>
		useBezier
			? cornerCubics(startX, startY, resolvedRadius, turns)
			: sampledCorner(startX, startY, resolvedRadius, turns, exponent);

	return [
		`M ${coordinate(resolvedRadius)} 0`,
		`L ${coordinate(width - resolvedRadius)} 0`,
		corner(width - resolvedRadius, 0, 0),
		`L ${coordinate(width)} ${coordinate(height - resolvedRadius)}`,
		corner(width, height - resolvedRadius, 3),
		`L ${coordinate(resolvedRadius)} ${coordinate(height)}`,
		corner(resolvedRadius, height, 2),
		`L 0 ${coordinate(resolvedRadius)}`,
		corner(0, resolvedRadius, 1),
		"Z",
	].join(" ");
}
