import { vegakeyToast } from "@vegakey/design-system/react";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { useEffect, useRef, useState } from "react";
import { cacheProgramGrantsSnapshot, getProgramGrantsSnapshot } from "./program-grants-cache";
import type {
	ProgramGrant,
	ProgramGrantsResult,
	ProgramGrantsService,
} from "./program-grants-service";

/** Retain display hints only; every authority field comes from the new finalized snapshot. */
function withDisplayMetadata(
	previous: ProgramGrantsResult | undefined,
	next: ProgramGrantsResult,
): ProgramGrantsResult {
	if (
		previous?.state !== "available" ||
		next.state !== "available" ||
		previous.wallet.walletAddress !== next.wallet.walletAddress ||
		previous.wallet.programAddress !== next.wallet.programAddress ||
		previous.wallet.genesisHash !== next.wallet.genesisHash
	)
		return next;
	const metadata = new Map(previous.grants.map((grant) => [grant.policyAddress, grant]));
	return {
		...next,
		grants: next.grants.map((grant) => {
			const before = metadata.get(grant.policyAddress);
			if (
				!before ||
				before.signerAddress !== grant.signerAddress ||
				before.grantId !== grant.grantId ||
				before.policyHash !== grant.policyHash
			)
				return grant;
			return {
				...grant,
				createdAt: grant.createdAt ?? before.createdAt ?? null,
				...(grant.tokenDecimals || before.tokenDecimals
					? {
							tokenDecimals: (grant.tokenDecimals ?? before.tokenDecimals!).map(
								(value, index) => value ?? before.tokenDecimals?.[index] ?? null,
							),
						}
					: {}),
			};
		}),
	};
}

/** One wallet mutation at a time. A dismissed owner cannot publish a late result. */
export function useGrantRevocation({
	service,
	user,
	onStart,
	onRevoked,
}: {
	service: ProgramGrantsService;
	user: VegakeyEmailUser;
	onStart: () => void;
	onRevoked: (result: ProgramGrantsResult) => void;
}) {
	const operation = useRef<AbortController | null>(null);
	const [pending, setPending] = useState<{
		service: ProgramGrantsService;
		user: VegakeyEmailUser;
		policyAddress: string;
	} | null>(null);
	useEffect(
		() => () => {
			const controller = operation.current;
			operation.current = null;
			controller?.abort();
		},
		[service, user],
	);
	const pendingAddress =
		pending?.service === service && pending.user === user ? pending.policyAddress : null;
	async function revoke(grant: ProgramGrant) {
		if (!service.revoke || operation.current || grant.status === "revoked") return;
		const controller = new AbortController();
		operation.current = controller;
		onStart();
		setPending({ service, user, policyAddress: grant.policyAddress });
		const toastId = "account-grant-revocation";
		vegakeyToast.dismiss(toastId);
		try {
			const result = await service.revoke({
				expectedIdentity: user,
				grant,
				signal: controller.signal,
			});
			if (controller.signal.aborted) return;
			const display = withDisplayMetadata(getProgramGrantsSnapshot(service, user), result);
			cacheProgramGrantsSnapshot(service, user, display);
			onRevoked(display);
			vegakeyToast.success("Grant revoked.", { id: toastId });
		} catch (cause) {
			if (controller.signal.aborted) return;
			const knownError = cause instanceof Error || cause instanceof DOMException;
			const message =
				knownError && cause.name === "NotAllowedError"
					? "Grant revocation was cancelled."
					: knownError
						? cause.message
						: "The grant could not be revoked. Try again.";
			vegakeyToast.error(message, { id: toastId });
		} finally {
			if (operation.current === controller) operation.current = null;
			if (!controller.signal.aborted) setPending(null);
		}
	}
	return { revoke, pendingAddress, operation };
}
