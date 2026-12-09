"use client";

import { Glass } from "glisse";
import { useCallback, useRef, type CSSProperties } from "react";

const underlayStyle: CSSProperties & { cornerShape: "inherit" } = {
	position: "absolute",
	inset: 0,
	borderRadius: "inherit",
	cornerShape: "inherit",
	pointerEvents: "none",
	zIndex: -1,
};

const shadowFilters = new WeakMap<ShadowRoot, { svg: SVGSVGElement; users: number }>();

function installShadowGlass(element: HTMLDivElement) {
	const root = element.getRootNode();
	// Glisse installs its CSS in the document. Embedded widgets need it in their own tree too.
	if (root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return undefined;
	const boundary = root as ShadowRoot;
	if (!boundary.querySelector("#glisse-styles")) {
		const stylesheet = element.ownerDocument.getElementById("glisse-styles");
		if (stylesheet) boundary.prepend(stylesheet.cloneNode(true));
	}
	let registry = shadowFilters.get(boundary);
	if (!registry) {
		const svg = element.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("width", "0");
		svg.setAttribute("height", "0");
		svg.setAttribute("aria-hidden", "true");
		svg.setAttribute("data-vegakey-glisse-filters", "");
		svg.style.position = "absolute";
		svg.style.pointerEvents = "none";
		registry = { svg, users: 0 };
		shadowFilters.set(boundary, registry);
		boundary.prepend(svg);
	}
	registry.users += 1;
	const { svg } = registry;
	const syncFilters = () => {
		// Glisse creates a new immutable filter before setting this variable, including on resize.
		const filter = element.style.getPropertyValue("--lg-filter");
		for (const match of filter.matchAll(/url\(["']?#(glisse-[^"')]+)["']?\)/g)) {
			const id = match[1];
			if (!id || boundary.getElementById(id)) continue;
			const source = element.ownerDocument.getElementById(id);
			if (source?.localName === "filter") svg.append(source.cloneNode(true));
		}
	};
	const observer = new MutationObserver(syncFilters);
	observer.observe(element, { attributes: true, attributeFilter: ["style"] });
	syncFilters();
	return () => {
		observer.disconnect();
		registry.users -= 1;
		if (registry.users === 0) {
			svg.remove();
			shadowFilters.delete(boundary);
		}
	};
}

/** Glisse's decorative material beneath a Vegakey control. The host owns input and focus. */
export function VegakeyLiquidGlass() {
	const cleanup = useRef<(() => void) | undefined>(undefined);
	const mountGlass = useCallback((element: HTMLDivElement | null) => {
		cleanup.current?.();
		cleanup.current = element ? installShadowGlass(element) : undefined;
	}, []);
	return (
		<Glass
			aria-hidden="true"
			data-vegakey-liquid-glass=""
			interactive={false}
			ref={mountGlass}
			variant="clear"
			style={underlayStyle}
		/>
	);
}
