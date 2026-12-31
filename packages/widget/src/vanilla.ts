import { createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
	VegakeyAccountButton,
	VegakeyAccountSurface,
	type VegakeyAccountSurfaceProps,
} from "./accounts";

export type VegakeyAccountSurfaceMountOptions = VegakeyAccountSurfaceProps;
export type VegakeyAccountButtonMountOptions = ComponentProps<typeof VegakeyAccountButton>;

export interface MountedVegakeyAccountSurface {
	destroy(): void;
	update(options: VegakeyAccountSurfaceMountOptions): void;
}

export interface MountedVegakeyAccountButton {
	destroy(): void;
	update(options: VegakeyAccountButtonMountOptions): void;
}

const mountedRoots = new WeakMap<Element, Root>();

/** Mounts the shared account surface. The host retains ownership of its client. */
export function mountVegakeyAccountSurface(
	target: Element | string,
	options: VegakeyAccountSurfaceMountOptions,
): MountedVegakeyAccountSurface {
	return mount(target, options, (props) => createElement(VegakeyAccountSurface, props));
}

/** Mounts the shared account launcher without requiring a React host application. */
export function mountVegakeyAccountButton(
	target: Element | string,
	options: VegakeyAccountButtonMountOptions,
): MountedVegakeyAccountButton {
	return mount(target, options, (props) => createElement(VegakeyAccountButton, props));
}

function mount<Options>(
	target: Element | string,
	options: Options,
	renderOptions: (options: Options) => ReactNode,
): { destroy(): void; update(options: Options): void } {
	const element = resolveTarget(target);
	if (mountedRoots.has(element)) {
		throw new Error("A Vegakey account control is already mounted on this element.");
	}

	const root = createRoot(element);
	mountedRoots.set(element, root);
	let destroyed = false;

	const render = (nextOptions: Options) => {
		if (destroyed) throw new Error("This Vegakey account mount has been destroyed.");
		root.render(renderOptions(nextOptions));
	};

	render(options);

	return {
		destroy() {
			if (destroyed) return;
			destroyed = true;
			root.unmount();
			mountedRoots.delete(element);
		},
		update(nextOptions) {
			render(nextOptions);
		},
	};
}

function resolveTarget(target: Element | string): Element {
	if (typeof target !== "string") return target;
	const element = document.querySelector(target);
	if (!element) throw new Error(`Vegakey mount target ${JSON.stringify(target)} was not found.`);
	return element;
}
