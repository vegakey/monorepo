import { mkdir, writeFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import {
	VEGAKEY_BORDERS,
	VEGAKEY_BREAKPOINTS,
	VEGAKEY_GRID,
	VEGAKEY_NEUTRALS,
	VEGAKEY_RADII,
	VEGAKEY_SPACE,
} from "../src";
import { VEGAKEY_ICON_RULES } from "../src/icon-rules";
import { CENTRAL_ICON_NAMES, CENTRAL_ICONS } from "../src/icons";

const output = new URL("../../../output/playwright/vegakey-icons.html", import.meta.url);

const catalog = renderToStaticMarkup(
	<main>
		<header>
			<p>Vegakey design system</p>
			<h1>Central interface icons</h1>
			<span>{CENTRAL_ICON_NAMES.length} glyphs · large corner · line · 2px stroke</span>
		</header>
		<section aria-label="Central icon catalog">
			{CENTRAL_ICON_NAMES.map((name) => {
				const Icon = CENTRAL_ICONS[name];
				return (
					<article key={name}>
						<div className="sizes">
							<span className="icon-well compact">
								<Icon size={VEGAKEY_ICON_RULES.sizes.compact} />
							</span>
							<span className="icon-well">
								<Icon size={VEGAKEY_ICON_RULES.sizes.default} />
							</span>
							<span className="icon-well feature">
								<Icon size={VEGAKEY_ICON_RULES.sizes.feature} />
							</span>
						</div>
						<code>{name}</code>
					</article>
				);
			})}
		</section>
	</main>,
);

const html = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>Central icon catalog</title>
		<style>
			:root { color-scheme: light; font-family: Allo, "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif; }
			* { box-sizing: border-box; }
			body { margin: 0; background: ${VEGAKEY_NEUTRALS[0]}; color: ${VEGAKEY_NEUTRALS[1000]}; }
			main { max-width: calc(${VEGAKEY_SPACE[16]} * 10); margin: 0 auto; padding: ${VEGAKEY_SPACE[6]} ${VEGAKEY_SPACE[4]} ${VEGAKEY_SPACE[8]}; }
			header { display: grid; gap: ${VEGAKEY_SPACE[1]}; margin-bottom: ${VEGAKEY_SPACE[4]}; }
			header p, header h1, header span { margin: 0; }
			header p { color: ${VEGAKEY_NEUTRALS[600]}; font-size: 13px; font-weight: 500; letter-spacing: normal; text-transform: none; }
			header h1 { font-size: ${VEGAKEY_SPACE[4]}; line-height: ${VEGAKEY_SPACE[5]}; letter-spacing: -.03em; }
			header span { color: ${VEGAKEY_NEUTRALS[600]}; font-size: 15px; }
			section { display: grid; grid-template-columns: repeat(auto-fill, minmax(calc(${VEGAKEY_SPACE[3]} * 7 + ${VEGAKEY_SPACE[2]}), 1fr)); gap: ${VEGAKEY_SPACE[2]}; }
			article { display: grid; gap: ${VEGAKEY_SPACE[2]}; padding: ${VEGAKEY_SPACE[2]}; border: ${VEGAKEY_BORDERS.width} solid ${VEGAKEY_BORDERS.subtleOnLight}; border-radius: ${VEGAKEY_RADII.md}; background: white; }
			.sizes { display: grid; grid-template-columns: ${VEGAKEY_SPACE[5]} ${VEGAKEY_SPACE[6]} ${VEGAKEY_SPACE[7]}; align-items: center; justify-content: center; gap: ${VEGAKEY_SPACE[1]}; min-height: ${VEGAKEY_SPACE[8]}; }
			.icon-well { display: inline-grid; width: ${VEGAKEY_SPACE[6]}; height: ${VEGAKEY_SPACE[6]}; place-items: center; border-radius: ${VEGAKEY_RADII.md}; background: color-mix(in srgb, ${VEGAKEY_NEUTRALS[200]} 24%, transparent); }
			.icon-well.compact { width: ${VEGAKEY_SPACE[5]}; height: ${VEGAKEY_SPACE[5]}; border-radius: ${VEGAKEY_RADII.sm}; }
			.icon-well.feature { width: ${VEGAKEY_SPACE[7]}; height: ${VEGAKEY_SPACE[7]}; border-radius: ${VEGAKEY_RADII.lg}; background: ${VEGAKEY_NEUTRALS[1000]}; color: ${VEGAKEY_NEUTRALS[0]}; }
			code { color: ${VEGAKEY_NEUTRALS[600]}; font: 12px/${VEGAKEY_SPACE[2]} Allo, "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif; text-align: center; }
			@media (max-width: ${VEGAKEY_BREAKPOINTS.sdk}px) { main { padding: ${VEGAKEY_SPACE[4]} ${VEGAKEY_SPACE[2]} ${VEGAKEY_SPACE[6]}; } section { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: ${VEGAKEY_SPACE[1]}; } article { padding: calc(${VEGAKEY_SPACE[1]} + ${VEGAKEY_GRID.half}) ${VEGAKEY_SPACE[1]}; } .sizes { grid-template-columns: ${VEGAKEY_SPACE[5]} ${VEGAKEY_SPACE[6]}; } .feature { display: none; } }
		</style>
	</head>
	<body>${catalog}</body>
</html>
`;

await mkdir(new URL(".", output), { recursive: true });
await writeFile(output, html, "utf8");
console.log(output.pathname);
