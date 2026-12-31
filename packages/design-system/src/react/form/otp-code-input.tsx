// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import { useControlStyles } from "../theme";
import * as stylex from "@stylexjs/stylex";
import {
	type ClipboardEvent,
	type KeyboardEvent,
	type Ref,
	Fragment,
	useEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import {
	VegakeyControlSurface,
	type VegakeyControlShape,
} from "../control-surface/vegakey-control-surface";
import { otpCodeInputStyles as styles } from "./otp-code-input.stylex";

const OTP_LENGTH = 6;
const OTP_DIGITS = "0123456789";
const OTP_CONTROL_RADIUS = 16;
export interface VegakeyOtpCodeInputProps {
	readonly allowedCharacters?: string | undefined;
	readonly ariaDescribedBy?: string | undefined;
	readonly autoFocus?: boolean | undefined;
	readonly controlContinuousRadius?: number | undefined;
	readonly controlShape?: VegakeyControlShape | undefined;
	readonly controlSurface?: boolean | undefined;
	readonly disabled: boolean;
	readonly firstInputId?: string | undefined;
	readonly firstInputRef?: Ref<HTMLInputElement> | undefined;
	readonly invalid?: boolean | undefined;
	readonly label?: string | undefined;
	readonly length?: number | undefined;
	readonly onChange?: ((code: string) => void) | undefined;
	readonly onComplete?: ((code: string) => void) | undefined;
	readonly separatorAfter?: number | undefined;
}

export function VegakeyOtpCodeInput({
	allowedCharacters = OTP_DIGITS,
	ariaDescribedBy,
	autoFocus = true,
	controlContinuousRadius,
	controlSurface = false,
	disabled,
	firstInputId,
	firstInputRef,
	invalid = false,
	label = "Verification code",
	length = OTP_LENGTH,
	onChange,
	onComplete,
	separatorAfter,
}: VegakeyOtpCodeInputProps) {
	const controls = useControlStyles();
	const measured = controlSurface || controlContinuousRadius !== undefined;
	const [slots] = useState(() =>
		Array.from({ length }, (_, index) => ({ id: `character-${index + 1}` })),
	);
	const [digits, setDigits] = useState(() => slots.map(() => ""));
	const numeric = allowedCharacters === OTP_DIGITS;
	const hasSeparator =
		separatorAfter !== undefined && separatorAfter > 0 && separatorAfter < length;
	const columns = hasSeparator
		? `repeat(${separatorAfter}, minmax(0, 1fr)) var(--vegakey-space-1, 8px) repeat(${length - separatorAfter}, minmax(0, 1fr))`
		: `repeat(${length}, minmax(0, 1fr))`;
	const maxWidth = `calc(${length} * var(--vegakey-space-6, 48px) + ${length - 1 + (hasSeparator ? 2 : 0)} * var(--vegakey-space-1, 8px))`;
	const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
	const inputs = useRef<Array<HTMLInputElement | null>>([]);
	const submitted = useRef("");

	useEffect(() => {
		if (!invalid) return;
		submitted.current = "";
		setDigits(Array<string>(length).fill(""));
		inputs.current[0]?.focus();
	}, [invalid, length]);

	function notify(next: string[]) {
		const code = next.join("");
		onChange?.(code);
		if (code.length < length) {
			submitted.current = "";
		} else if (code !== submitted.current) {
			submitted.current = code;
			onComplete?.(code);
		}
	}

	function update(next: string[]) {
		setDigits(next);
		notify(next);
	}

	function characters(value: string) {
		return Array.from(value.toUpperCase()).filter((character) =>
			allowedCharacters.includes(character),
		);
	}

	function distribute(index: number, value: string) {
		if (!value) {
			const next = [...digits];
			next[index] = "";
			update(next);
			return;
		}
		const values = characters(value).slice(0, length - index);
		if (!values.length) return;

		const next = [...digits];
		values.forEach((digit, offset) => {
			next[index + offset] = digit;
		});
		const nextEmpty = next.findIndex((digit, nextIndex) => nextIndex > index && !digit);
		const nextFocus = nextEmpty === -1 ? Math.min(length - 1, index + values.length) : nextEmpty;
		flushSync(() => setDigits(next));
		inputs.current[nextFocus]?.focus();
		inputs.current[nextFocus]?.select();
		notify(next);
	}

	return (
		<div
			{...stylex.props(styles.root, styles.layout(columns, maxWidth))}
			aria-label={label}
			data-vegakey-control-surface={measured ? "" : undefined}
			role="group"
		>
			{slots.map((slot, index) => {
				const digit = digits[index] ?? "";
				const focused = focusedIndex === index;
				return (
					<Fragment key={slot.id}>
						{hasSeparator && index === separatorAfter ? (
							<span {...stylex.props(styles.separator)} aria-hidden="true">
								-
							</span>
						) : null}
						<label
							{...stylex.props(
								measured && controls.host,
								styles.cell,
								measured && styles.cellMeasured,
								invalid && !measured && styles.cellInvalid,
								invalid && measured && styles.surfaceInvalid,
							)}
							data-vegakey-control-host={measured ? "" : undefined}
							data-vegakey-control-recessed-host={measured ? "" : undefined}
							data-vegakey-otp-focused={focused ? "" : undefined}
						>
							{measured ? (
								<VegakeyControlSurface
									key="surface"
									material="recessed"
									continuousRadius={OTP_CONTROL_RADIUS}
									shape="continuous"
									strokeWidth={1}
								/>
							) : null}
							<input
								{...stylex.props(controls.input, styles.input)}
								aria-describedby={ariaDescribedBy}
								aria-invalid={invalid ? "true" : undefined}
								aria-label={`${numeric ? "Digit" : "Character"} ${index + 1}`}
								autoCapitalize={numeric ? undefined : "characters"}
								autoComplete={index === 0 ? "one-time-code" : "off"}
								autoCorrect={numeric ? undefined : "off"}
								autoFocus={autoFocus && index === 0}
								disabled={disabled}
								id={index === 0 ? firstInputId : undefined}
								inputMode={numeric ? "numeric" : "text"}
								key="input"
								maxLength={1}
								onChange={(event) => distribute(index, event.target.value)}
								onClick={(event) => event.currentTarget.select()}
								onBlur={() => setFocusedIndex((current) => (current === index ? null : current))}
								onFocus={(event) => {
									setFocusedIndex(index);
									event.currentTarget.select();
								}}
								onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
									if (event.key === "Backspace" || event.key === "Delete") {
										event.preventDefault();
										const next = [...digits];
										next[index] = "";
										update(next);
										if (event.key === "Backspace") {
											inputs.current[Math.max(0, index - (digit ? 0 : 1))]?.focus();
										}
									} else if (event.key === "ArrowLeft") {
										event.preventDefault();
										inputs.current[Math.max(0, index - 1)]?.focus();
									} else if (event.key === "ArrowRight") {
										event.preventDefault();
										inputs.current[Math.min(length - 1, index + 1)]?.focus();
									}
								}}
								onPaste={(event: ClipboardEvent<HTMLInputElement>) => {
									event.preventDefault();
									const value = event.clipboardData.getData("text");
									if (value) {
										const start = hasSeparator && characters(value).length === length ? 0 : index;
										distribute(start, value);
									}
								}}
								ref={(node) => {
									inputs.current[index] = node;
									if (index === 0) setReactRef(firstInputRef, node);
								}}
								spellCheck={false}
								type="text"
								value={digit}
							/>
							{digit ? (
								<span
									{...stylex.props(styles.digit, controlSurface && styles.digitControlSurface)}
									key="digit"
								>
									{digit}
								</span>
							) : null}
						</label>
					</Fragment>
				);
			})}
		</div>
	);
}

function setReactRef<T>(ref: Ref<T> | undefined, value: T | null) {
	if (typeof ref === "function") ref(value);
	else if (ref) ref.current = value;
}
