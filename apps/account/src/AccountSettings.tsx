import * as stylex from "@stylexjs/stylex";
import { MailIcon } from "@vegakey/design-system/icons";
import {
	VegakeyButton,
	VegakeyFormLabel,
	VegakeyInput,
	VegakeyInputShell,
	vegakeyToast,
} from "@vegakey/design-system/react";
import { sameVegakeyAccount, type VegakeyEmailUser } from "@vegakey/widget";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AccountService } from "./account-service";
import { portalStyles as s } from "./account-portal.stylex";

export function ProfileSettings({
	service,
	user,
	onUpdated,
}: {
	service: AccountService;
	user: VegakeyEmailUser;
	onUpdated: (user: VegakeyEmailUser) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [name, setName] = useState(user.name);
	const [pending, setPending] = useState(false);
	const active = useRef(true);
	const busy = useRef(false);
	const input = useRef<HTMLInputElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
		};
	}, []);
	useEffect(() => {
		if (editing) input.current?.focus();
	}, [editing]);

	async function save(event: FormEvent) {
		event.preventDefault();
		if (busy.current || !name.trim()) return;
		busy.current = true;
		setPending(true);
		try {
			const updated = await service.updateProfile({ name: name.trim() });
			if (!active.current) return;
			if (!sameVegakeyAccount(user, updated))
				throw new Error(
					"Your updated profile could not be confirmed. Reload your account and try again.",
				);
			onUpdated(updated);
			setEditing(false);
			vegakeyToast.success("Profile updated.", { id: "account-profile-update" });
			requestAnimationFrame(() => trigger.current?.focus());
		} catch (cause) {
			if (active.current) {
				vegakeyToast.error(
					cause instanceof Error ? cause.message : "Your profile could not be saved. Try again.",
					{ id: "account-profile-update", duration: 4500 },
				);
				requestAnimationFrame(() => {
					if (active.current) input.current?.focus();
				});
			}
		} finally {
			busy.current = false;
			if (active.current) setPending(false);
		}
	}

	return (
		<section {...stylex.props(s.card)} aria-labelledby="profile-title" aria-busy={pending}>
			<div {...stylex.props(s.sectionHeader)}>
				<h2 id="profile-title" {...stylex.props(s.cardHeading)}>
					Profile
				</h2>
				{!editing && (
					<VegakeyButton
						ref={trigger}
						variant="secondary"
						xstyle={[s.button, s.secondary]}
						onClick={() => {
							setName(user.name);
							setEditing(true);
						}}
					>
						Edit profile
					</VegakeyButton>
				)}
			</div>
			{editing ? (
				<form onSubmit={save} {...stylex.props(s.form)}>
					<div {...stylex.props(s.field)}>
						<VegakeyFormLabel htmlFor="profile-name">Name</VegakeyFormLabel>
						<VegakeyInputShell xstyle={s.inputShell}>
							<VegakeyInput
								ref={input}
								id="profile-name"
								autoComplete="name"
								value={name}
								onChange={(event) => setName(event.target.value)}
								required
								disabled={pending}
								xstyle={s.input}
							/>
						</VegakeyInputShell>
					</div>
					<div {...stylex.props(s.actionRow)}>
						<VegakeyButton
							type="submit"
							disabled={pending || !name.trim() || name.trim() === user.name}
							xstyle={[s.button, s.primary]}
						>
							{pending ? "Saving…" : "Save changes"}
						</VegakeyButton>
						<VegakeyButton
							disabled={pending}
							variant="secondary"
							xstyle={[s.button, s.secondary]}
							onClick={() => {
								setEditing(false);
								requestAnimationFrame(() => trigger.current?.focus());
							}}
						>
							Cancel
						</VegakeyButton>
					</div>
				</form>
			) : (
				<dl {...stylex.props(s.details)}>
					<div {...stylex.props(s.detail)}>
						<dt {...stylex.props(s.muted)}>Name</dt>
						<dd {...stylex.props(s.value)}>{user.name || "No name set"}</dd>
					</div>
					<div {...stylex.props(s.detail)}>
						<dt {...stylex.props(s.muted)}>Email address</dt>
						<dd {...stylex.props(s.value)}>{user.email ?? "No email added"}</dd>
					</div>
				</dl>
			)}
		</section>
	);
}

export function PasswordSettings({
	service,
	email,
	onUpdated,
}: {
	service: AccountService;
	email: string;
	onUpdated?: (user: VegakeyEmailUser) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [currentPassword, setCurrentPassword] = useState("");
	const [newPassword, setNewPassword] = useState("");
	const [confirmation, setConfirmation] = useState("");
	const [pending, setPending] = useState(false);
	const active = useRef(true);
	const busy = useRef(false);
	const firstInput = useRef<HTMLInputElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
		};
	}, []);
	useEffect(() => {
		if (editing) firstInput.current?.focus();
	}, [editing]);

	function close() {
		setEditing(false);
		setCurrentPassword("");
		setNewPassword("");
		setConfirmation("");
		requestAnimationFrame(() => trigger.current?.focus());
	}

	async function save(event: FormEvent) {
		event.preventDefault();
		if (busy.current || newPassword !== confirmation) return;
		busy.current = true;
		setPending(true);
		try {
			const updated = await service.changePassword({ currentPassword, newPassword });
			if (!active.current) return;
			if (updated) onUpdated?.(updated);
			close();
			vegakeyToast.success("Password changed. Other sessions have been signed out.", {
				id: "account-password-change",
			});
		} catch (cause) {
			if (active.current) {
				vegakeyToast.error(
					cause instanceof Error ? cause.message : "Your password could not be changed. Try again.",
					{ id: "account-password-change", duration: 4500 },
				);
				requestAnimationFrame(() => {
					if (active.current) firstInput.current?.focus();
				});
			}
		} finally {
			busy.current = false;
			if (active.current) setPending(false);
		}
	}

	return (
		<div {...stylex.props(s.form, s.divider)} aria-busy={pending}>
			<div {...stylex.props(s.row)}>
				<div {...stylex.props(s.stack)}>
					<span>Email and password</span>
					<p {...stylex.props(s.caption)}>{email}</p>
				</div>
				{!editing && (
					<VegakeyButton
						ref={trigger}
						variant="secondary"
						xstyle={[s.button, s.secondary]}
						onClick={() => {
							setEditing(true);
						}}
					>
						Change password
					</VegakeyButton>
				)}
			</div>
			{editing && (
				<form onSubmit={save} {...stylex.props(s.form)} aria-label="Change password">
					<input type="hidden" autoComplete="username" value={email} />
					<div {...stylex.props(s.field)}>
						<VegakeyFormLabel htmlFor="current-password">Current password</VegakeyFormLabel>
						<VegakeyInputShell xstyle={s.inputShell}>
							<VegakeyInput
								ref={firstInput}
								id="current-password"
								type="password"
								autoComplete="current-password"
								required
								disabled={pending}
								value={currentPassword}
								onChange={(event) => setCurrentPassword(event.target.value)}
								xstyle={s.input}
							/>
						</VegakeyInputShell>
					</div>
					<div {...stylex.props(s.field)}>
						<VegakeyFormLabel htmlFor="new-password">New password</VegakeyFormLabel>
						<VegakeyInputShell xstyle={s.inputShell}>
							<VegakeyInput
								id="new-password"
								type="password"
								autoComplete="new-password"
								minLength={8}
								maxLength={128}
								required
								disabled={pending}
								value={newPassword}
								onChange={(event) => setNewPassword(event.target.value)}
								xstyle={s.input}
								aria-describedby="password-help"
							/>
						</VegakeyInputShell>
						<p id="password-help" {...stylex.props(s.caption)}>
							Use 8–128 characters. Changing your password signs out your other sessions.
						</p>
					</div>
					<div {...stylex.props(s.field)}>
						<VegakeyFormLabel htmlFor="confirm-password">Confirm new password</VegakeyFormLabel>
						<VegakeyInputShell xstyle={s.inputShell}>
							<VegakeyInput
								id="confirm-password"
								type="password"
								autoComplete="new-password"
								required
								disabled={pending}
								value={confirmation}
								onChange={(event) => setConfirmation(event.target.value)}
								xstyle={s.input}
								aria-describedby={
									confirmation && confirmation !== newPassword ? "password-mismatch" : undefined
								}
								aria-invalid={Boolean(confirmation && confirmation !== newPassword)}
							/>
						</VegakeyInputShell>
						{confirmation && confirmation !== newPassword && (
							<p id="password-mismatch" {...stylex.props(s.error)}>
								Passwords don’t match.
							</p>
						)}
					</div>
					<div {...stylex.props(s.actionRow)}>
						<VegakeyButton
							type="submit"
							disabled={
								pending ||
								!currentPassword ||
								newPassword.length < 8 ||
								newPassword !== confirmation
							}
							xstyle={[s.button, s.primary]}
						>
							{pending ? "Saving…" : "Save password"}
						</VegakeyButton>
						<VegakeyButton
							disabled={pending}
							variant="secondary"
							xstyle={[s.button, s.secondary]}
							onClick={close}
						>
							Cancel
						</VegakeyButton>
					</div>
				</form>
			)}
		</div>
	);
}

export function EmailSettings({
	service,
	user,
	onUpdated,
}: {
	service: AccountService;
	user: VegakeyEmailUser;
	onUpdated: (user: VegakeyEmailUser) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [sent, setSent] = useState(false);
	const [email, setEmail] = useState("");
	const [otp, setOtp] = useState("");
	const [pending, setPending] = useState(false);
	const busy = useRef(false);
	const active = useRef(true);
	const field = useRef<HTMLInputElement>(null);
	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
		};
	}, []);
	useEffect(() => {
		if (editing) field.current?.focus();
	}, [editing, sent]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (busy.current || !service.startEmailLink || !service.verifyEmailLink) return;
		busy.current = true;
		setPending(true);
		const normalized = email.trim().toLowerCase();
		try {
			if (sent) {
				const updated = await service.verifyEmailLink({
					email: normalized,
					otp,
					...(user.id ? { expectedAccountId: user.id } : {}),
				});
				if (!active.current) return;
				if (!sameVegakeyAccount(user, updated) || updated.email !== normalized)
					throw new Error("Your account changed. Reload and try again.");
				onUpdated(updated);
				vegakeyToast.success("Email added.", { id: "account-email-verify" });
				setEditing(false);
				setOtp("");
			} else {
				await service.startEmailLink({
					email: normalized,
					...(user.id ? { expectedAccountId: user.id } : {}),
				});
				if (active.current) {
					setEmail(normalized);
					setSent(true);
					vegakeyToast.success("Verification code sent.", { id: "account-email-send" });
				}
			}
		} catch (cause) {
			if (active.current) {
				vegakeyToast.error(
					cause instanceof Error ? cause.message : "Your email could not be added. Try again.",
					{ id: sent ? "account-email-verify" : "account-email-send", duration: 4500 },
				);
				requestAnimationFrame(() => {
					if (active.current) field.current?.focus();
				});
			}
		} finally {
			busy.current = false;
			if (active.current) setPending(false);
		}
	}

	return (
		<div {...stylex.props(s.form, s.divider)} aria-busy={pending}>
			<div {...stylex.props(s.row)}>
				<div {...stylex.props(s.identity)}>
					<span {...stylex.props(s.avatar)}>
						<MailIcon size={24} />
					</span>
					<div {...stylex.props(s.stack)}>
						<span>Email</span>
						<p {...stylex.props(s.caption)}>
							{user.email
								? `${user.email} · Sign in with an email code.`
								: "Add an email to sign in with a verification code."}
						</p>
					</div>
				</div>
				{!user.email && !editing && (
					<VegakeyButton
						variant="secondary"
						disabled={!service.startEmailLink || !service.verifyEmailLink}
						xstyle={[s.button, s.secondary]}
						onClick={() => {
							setEditing(true);
							setSent(false);
						}}
					>
						Add email
					</VegakeyButton>
				)}
			</div>
			{editing && !user.email && (
				<form onSubmit={submit} {...stylex.props(s.form)} aria-label="Add email">
					<div {...stylex.props(s.field)}>
						<VegakeyFormLabel htmlFor="link-email">Email address</VegakeyFormLabel>
						<VegakeyInputShell xstyle={s.inputShell}>
							<VegakeyInput
								ref={!sent ? field : undefined}
								id="link-email"
								type="email"
								autoComplete="email"
								required
								disabled={pending || sent}
								value={email}
								onChange={(event) => setEmail(event.target.value)}
								xstyle={s.input}
							/>
						</VegakeyInputShell>
					</div>
					{sent && (
						<div {...stylex.props(s.field)}>
							<VegakeyFormLabel htmlFor="link-email-code">Verification code</VegakeyFormLabel>
							<VegakeyInputShell xstyle={s.inputShell}>
								<VegakeyInput
									ref={field}
									id="link-email-code"
									inputMode="numeric"
									autoComplete="one-time-code"
									pattern="[0-9]{6}"
									maxLength={6}
									required
									disabled={pending}
									value={otp}
									onChange={(event) => setOtp(event.target.value)}
									xstyle={s.input}
									aria-describedby="link-email-help"
								/>
							</VegakeyInputShell>
							<p id="link-email-help" {...stylex.props(s.caption)}>
								Enter the six-digit code sent to {email}.
							</p>
						</div>
					)}
					<div {...stylex.props(s.actionRow)}>
						<VegakeyButton
							type="submit"
							disabled={pending || (sent && otp.length !== 6)}
							xstyle={[s.button, s.primary]}
						>
							{pending ? "Updating…" : sent ? "Verify email" : "Send code"}
						</VegakeyButton>
						<VegakeyButton
							variant="secondary"
							disabled={pending}
							xstyle={[s.button, s.secondary]}
							onClick={() => {
								setEditing(false);
								setOtp("");
							}}
						>
							Cancel
						</VegakeyButton>
					</div>
				</form>
			)}
		</div>
	);
}
