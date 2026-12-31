import { useSyncExternalStore } from "react";
import { playgroundNetwork } from "./localnet-config";

/** Local preview state, separate from SDK account or provider authority. */
export type PlaygroundSignInMethod = "passkey" | "email" | null;

const channelName = `vegakey-playground-sign-in:${playgroundNetwork}`;
const listeners = new Set<() => void>();
const externalListeners = new Set<() => void>();
let method: PlaygroundSignInMethod = null;
let revision = 0;
let channel: BroadcastChannel | null = null;

function isMethod(value: unknown): value is PlaygroundSignInMethod {
	return value === null || value === "passkey" || value === "email";
}

function update(next: PlaygroundSignInMethod): void {
	revision++;
	method = next;
	for (const listener of listeners) listener();
}

function receive(event: MessageEvent<unknown>): void {
	if (!isMethod(event.data)) return;
	update(event.data);
	for (const listener of externalListeners) listener();
}

function openChannel(): BroadcastChannel | null {
	if (typeof BroadcastChannel === "undefined") return null;
	return new BroadcastChannel(channelName);
}

function retainChannel() {
	if (!channel) {
		channel = openChannel();
		channel?.addEventListener("message", receive);
	}
}
function releaseChannel() {
	if (listeners.size === 0 && externalListeners.size === 0) {
		channel?.removeEventListener("message", receive);
		channel?.close();
		channel = null;
	}
}

export function subscribePlaygroundSignIn(listener: () => void): () => void {
	listeners.add(listener);
	retainChannel();
	return () => {
		listeners.delete(listener);
		releaseChannel();
	};
}

/** Only other windows trigger this listener, so restoring locally cannot loop. */
export function subscribeExternalPlaygroundSignIn(listener: () => void): () => void {
	externalListeners.add(listener);
	retainChannel();
	return () => {
		externalListeners.delete(listener);
		releaseChannel();
	};
}

export function getPlaygroundSignIn(): PlaygroundSignInMethod {
	return method;
}

export function getPlaygroundSignInRevision(): number {
	return revision;
}

export function setPlaygroundSignIn(next: PlaygroundSignInMethod): void {
	update(next);
	// Popups can complete sign-in without mounting a subscriber of their own.
	const sender = channel ?? openChannel();
	try {
		// BroadcastChannel is scoped to this origin and has no targetOrigin argument.
		// oxlint-disable-next-line unicorn/require-post-message-target-origin
		sender?.postMessage(next);
	} finally {
		if (sender !== channel) sender?.close();
	}
}

const serverSnapshot = (): PlaygroundSignInMethod => null;

export function usePlaygroundSignIn(): PlaygroundSignInMethod {
	return useSyncExternalStore(subscribePlaygroundSignIn, getPlaygroundSignIn, serverSnapshot);
}
