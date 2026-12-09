/** Shared viewport breakpoints. Container queries should use the same values. */
export {
	bindVegakeySounds,
	VEGAKEY_SOUND_NAMES,
	VEGAKEY_SOUND_RECIPES,
	isVegakeySoundName,
	playVegakeySound,
	setVegakeySoundsEnabled,
	setVegakeySoundVolume,
} from "./sounds";
export type { VegakeySoundName } from "./sounds";
export { VEGAKEY_ICON_RULES } from "./icon-rules";

export const VEGAKEY_BREAKPOINTS = {
	marketing: 768,
	checkoutPage: 768,
	navigation: 720,
	featureGrid: 640,
	marketingCompact: 580,
	sdk: 560,
	marketingSmall: 420,
} as const;

/** The canonical soft grid. Half-steps are reserved for tight or optical adjustments. */
export const VEGAKEY_GRID = {
	unit: "8px",
	half: "4px",
} as const;

/** An 8px-based spacing scale with one explicit 4px half-step exception. */
export const VEGAKEY_SPACE = {
	0: "0px",
	half: VEGAKEY_GRID.half,
	1: "8px",
	2: "16px",
	3: "24px",
	4: "32px",
	5: "40px",
	6: "48px",
	7: "56px",
	8: "64px",
	10: "80px",
	12: "96px",
	16: "128px",
} as const;

/**
 * Vegakey's absolute neutral ramp, ordered from lightest to darkest.
 *
 * Unlike the theme-relative `--vegakey-gray-*` widget tokens, these values never
 * reverse between light and dark modes.
 */
export const VEGAKEY_NEUTRALS = {
	0: "#f9f8f6",
	200: "#d5d9e2",
	400: "#999999",
	600: "#6c6c6c",
	800: "#262626",
	1000: "#0a0a0a",
} as const;

/** Halfspan semantic light roles under Vegakey names. */
const LIGHT_SELECTED_FILL = "#f4f4f5";
const LIGHT_MUTED_TEXT = VEGAKEY_NEUTRALS[600];
export const VEGAKEY_LIGHT_COLORS = {
	bg: "#ffffff",
	card: "#ffffff",
	primary: { background: VEGAKEY_NEUTRALS[1000], text: VEGAKEY_NEUTRALS[0], hover: "#202329" },
	control: {
		subduedFill: "#f4f4f5",
	},
	surface: VEGAKEY_NEUTRALS[0],
	text: VEGAKEY_NEUTRALS[1000],
	muted: LIGHT_MUTED_TEXT,
	sidebar: {
		background: "#ffffff",
		hover: VEGAKEY_NEUTRALS[0],
		selected: LIGHT_SELECTED_FILL,
		text: LIGHT_MUTED_TEXT,
	},
	selected: {
		background: LIGHT_SELECTED_FILL,
		text: VEGAKEY_NEUTRALS[1000],
	},
	textSelection: {
		background: LIGHT_SELECTED_FILL,
		text: VEGAKEY_NEUTRALS[1000],
	},
	menu: "#ffffff",
	menuHover: LIGHT_SELECTED_FILL,
} as const;

/** Soft merchant accents with a shared lightness and a dark accessible foreground. */
export const VEGAKEY_ACCENTS = {
	sand: "oklch(0.65 0.075 80)",
	mint: "oklch(0.65 0.08 160)",
	aqua: "oklch(0.65 0.085 205)",
	sky: "oklch(0.65 0.09 245)",
	iris: "oklch(0.65 0.095 285)",
	lilac: "oklch(0.65 0.105 315)",
	rose: "oklch(0.65 0.105 355)",
	coral: "oklch(0.65 0.1 35)",
} as const;

/** Low-contrast hairlines for quiet surface separation. */
export const VEGAKEY_BORDERS = {
	width: "0.5px",
	controlWidth: "1px",
	highContrastWidth: "1px",
	subtleOnLight: "#d5d9e28c",
	strongOnLight: "rgb(10 10 10 / 15%)",
	subtleOnDark: "#24272b99",
	strongOnDark: "#363738",
} as const;

/**
 * Soft elevation recipes. Menu shadows provide elevation only; menus own their single hairline
 * border. Other elevated recipes include their edge as the first shadow layer.
 */
export const VEGAKEY_SHADOWS = {
	controlRaised:
		"drop-shadow(0 0 0.5px rgb(10 10 10 / 12%)) drop-shadow(0 1px 2px rgb(10 10 10 / 10%))",
	controlRaisedDark:
		"drop-shadow(0 0 0.5px rgb(250 250 250 / 18%)) drop-shadow(0 1px 2px rgb(0 0 0 / 28%))",
	glass: "drop-shadow(0 0 0.5px rgb(10 10 10 / 10%)) drop-shadow(0 8px 24px rgb(10 10 10 / 10%))",
	glassDark:
		"drop-shadow(0 0 0.5px rgb(250 250 250 / 18%)) drop-shadow(0 8px 24px rgb(0 0 0 / 32%))",
	surface:
		"0 0 0 1px rgb(10 10 10 / 5%), 0 4px 12px rgb(10 10 10 / 6%), 0 16px 40px rgb(10 10 10 / 8%)",
	surfaceDark:
		"inset 0 1px 0 rgb(250 250 250 / 16%), 0 4px 12px rgb(0 0 0 / 20%), 0 16px 40px rgb(0 0 0 / 28%)",
	menu: "0 4px 12px rgb(10 10 10 / 6%), 0 16px 40px rgb(10 10 10 / 8%)",
	menuDark: "0 4px 12px rgb(0 0 0 / 20%), 0 16px 40px rgb(0 0 0 / 28%)",
} as const;

/** Vegakey radius scale. Inner surfaces derive their radius from the containing shell. */
export const VEGAKEY_RADII = {
	xs: "4px",
	sm: "8px",
	md: "16px",
	menu: "16px",
	menuRow: "max(0px, calc(var(--vegakey-radius-menu) - var(--vegakey-radius-menu-gap)))",
	lg: "24px",
	xl: "32px",
	xxl: "32px",
	cap: "9999px",
	pill: "9999px",
} as const;

/** Shared Allo UI typography for product surfaces, menus, and numeric data. */
export const VEGAKEY_TYPOGRAPHY = {
	fontFamily:
		'Allo, "Inter Variable", Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
	fontSize: {
		compact: 15,
		base: 16,
	},
	fontVariationSettings: '"ROND" 50',
	fontWeight: {
		regular: 400,
		medium: 500,
	},
	lineHeight: 20,
} as const;

/** Motion values sourced from the project's transitions.dev skill. */
export const VEGAKEY_MOTION = {
	duration: {
		stagger: "40ms",
		micro: "80ms",
		quick: "150ms",
		fast: "250ms",
		medium: "350ms",
		slow: "400ms",
		verySlow: "500ms",
	},
	easing: {
		smoothOut: "cubic-bezier(0.22, 1, 0.36, 1)",
		inOut: "ease-in-out",
		out: "ease-out",
		linear: "linear",
		bounce: "cubic-bezier(0.34, 1.36, 0.64, 1)",
		bounceStrong: "cubic-bezier(0.34, 3.85, 0.64, 1)",
	},
	/** Motion's tuple form of the shared CSS smooth-out curve. */
	curve: {
		smoothOut: [0.22, 1, 0.36, 1],
	},
	distance: {
		micro: "4px",
		small: "8px",
		base: "16px",
		medium: "24px",
		large: "32px",
	},
	scale: {
		large: "0.96",
		medium: "0.97",
		small: "0.98",
		tiny: "0.99",
	},
	blur: {
		small: "2px",
		medium: "3px",
		large: "8px",
	},
	spring: {
		websiteReveal: {
			type: "spring",
			stiffness: 600,
			damping: 50,
		},
		buttonSlide: {
			type: "spring",
			stiffness: 520,
			damping: 38,
		},
	},
} as const;

/** Canonical Vegakey brand color and flower mark geometry. */
export const VEGAKEY_BRAND = {
	color: "#0735B5",
	accent: "#0735B5",
	onAccent: "#ffffff",
	mark: {
		paths: [
			"M48.2 24.1 C48.2 10.8 37.4 0 24.1 0 C10.8 0 0 10.8 0 24.1 C0 37.4 10.8 48.2 24.1 48.2 H40.4 V39.4 H48.2 Z",
			"M51.8 24.1 C51.8 10.8 62.6 0 75.9 0 C89.2 0 100 10.8 100 24.1 C100 37.4 89.2 48.2 75.9 48.2 H59.6 V39.4 H51.8 Z",
			"M48.2 75.9 C48.2 89.2 37.4 100 24.1 100 C10.8 100 0 89.2 0 75.9 C0 62.6 10.8 51.8 24.1 51.8 H40.4 V60.6 H48.2 Z",
			"M51.8 75.9 C51.8 89.2 62.6 100 75.9 100 C89.2 100 100 89.2 100 75.9 C100 62.6 89.2 51.8 75.9 51.8 H59.6 V60.6 H51.8 Z",
		],
		viewBox: "0 0 100 100",
	},
} as const;

/** Canonical Vegakey mark geometry used by framework adapters. */
export const VEGAKEY_WORLD_MARK = {
	...VEGAKEY_BRAND.mark,
	/** Solid petals for rotation beneath the stationary center cutout. */
	petalPaths: [
		"M48.2 24.1 C48.2 10.8 37.4 0 24.1 0 C10.8 0 0 10.8 0 24.1 C0 37.4 10.8 48.2 24.1 48.2 H48.2 Z",
		"M51.8 24.1 C51.8 10.8 62.6 0 75.9 0 C89.2 0 100 10.8 100 24.1 C100 37.4 89.2 48.2 75.9 48.2 H51.8 Z",
		"M48.2 75.9 C48.2 89.2 37.4 100 24.1 100 C10.8 100 0 89.2 0 75.9 C0 62.6 10.8 51.8 24.1 51.8 H48.2 Z",
		"M51.8 75.9 C51.8 89.2 62.6 100 75.9 100 C89.2 100 100 89.2 100 75.9 C100 62.6 89.2 51.8 75.9 51.8 H51.8 Z",
	],
	centerCutout: { x: 40.4, y: 39.4, width: 19.2, height: 21.2 },
} as const;

/** Outlined “Vegakey” from fonts/AlloVariable.woff2 in Allo Medium.
 * Generated with hb-view (CoreText face loader), wght=500, opsz=14 and ROND=50.
 * HarfBuzz preserves kerning; glyph coordinates are translated to positive SVG bounds.
 * Outlines keep the complete name visible without depending on a host font load.
 */
export const VEGAKEY_WORDMARK = {
	paths: [
		"M 602 1555.5 C 574.668 1555.5 553.418 1553.418 538.25 1549.25 C 523.082 1545.082 510.918 1536.582 501.75 1523.75 C 492.582 1510.918 483.5 1491.5 474.5 1465.5 L 10.5 152.5 C 2.5 129.832 0 110.668 3 95 C 6 79.332 14.332 67.582 28 59.75 C 41.668 51.918 60.668 48 85 48 C 91 48 96.5 48 101.5 48 C 106.5 48 111.418 48 116.25 48 C 121.082 48 125.668 48 130 48 C 134.332 48 138.5 48 142.5 48 C 146.5 48 150.5 48 154.5 48 C 179.832 48 198.082 51.918 209.25 59.75 C 220.418 67.582 229.832 83.5 237.5 107.5 L 502.5 885 C 522.168 943.668 544.5 1012.332 569.5 1091 C 594.5 1169.668 619.668 1253.332 645 1342 C 669 1254.668 693.168 1172 717.5 1094 C 741.832 1016 764 946.332 784 885 L 1042 107.5 C 1049.668 83.5 1059.082 67.582 1070.25 59.75 C 1081.418 51.918 1099.668 48 1125 48 C 1129 48 1133.082 48 1137.25 48 C 1141.418 48 1145.668 48 1150 48 C 1154.332 48 1158.832 48 1163.5 48 C 1168.168 48 1173.168 48 1178.5 48 C 1183.832 48 1189.332 48 1195 48 C 1219.332 48 1238.332 51.832 1252 59.5 C 1265.668 67.168 1274 78.832 1277 94.5 C 1280 110.168 1277.5 129.5 1269.5 152.5 L 813 1464.5 C 804 1490.832 794.918 1510.5 785.75 1523.5 C 776.582 1536.5 764.418 1545.082 749.25 1549.25 C 734.082 1553.418 712.5 1555.5 684.5 1555.5 C 678.5 1555.5 673.168 1555.5 668.5 1555.5 C 663.832 1555.5 659.418 1555.5 655.25 1555.5 C 651.082 1555.5 647.082 1555.5 643.25 1555.5 C 639.418 1555.5 635.582 1555.5 631.75 1555.5 C 627.918 1555.5 623.582 1555.5 618.75 1555.5 C 613.918 1555.5 608.332 1555.5 602 1555.5 Z M 602 1555.5",
		"M 2269.5 1350 C 2239.168 1399 2201.168 1439.75 2155.5 1472.25 C 2109.832 1504.75 2059.75 1529.082 2005.25 1545.25 C 1950.75 1561.418 1895.332 1569.5 1839 1569.5 C 1735 1569.5 1643.25 1544.918 1563.75 1495.75 C 1484.25 1446.582 1422.168 1378.668 1377.5 1292 C 1332.832 1205.332 1310.5 1106.332 1310.5 995 C 1310.5 883.668 1332.25 784.25 1375.75 696.75 C 1419.25 609.25 1479.418 540.25 1556.25 489.75 C 1633.082 439.25 1721 414 1820 414 C 1908 414 1989.832 435.332 2065.5 478 C 2141.168 520.668 2202.25 583.25 2248.75 665.75 C 2295.25 748.25 2319 849.5 2320 969.5 L 2320 974.5 C 2320.332 1003.832 2314.5 1024.418 2302.5 1036.25 C 2290.5 1048.082 2269.832 1054 2240.5 1054 L 1528.5 1054 C 1531.5 1121.668 1546.75 1180.5 1574.25 1230.5 C 1601.75 1280.5 1638.5 1319.168 1684.5 1346.5 C 1730.5 1373.832 1782.668 1387.5 1841 1387.5 C 1875.332 1387.5 1909.332 1382.75 1943 1373.25 C 1976.668 1363.75 2007.832 1349.5 2036.5 1330.5 C 2065.168 1311.5 2089.332 1287.5 2109 1258.5 C 2115.332 1249.168 2123.25 1240.168 2132.75 1231.5 C 2142.25 1222.832 2153.25 1217.418 2165.75 1215.25 C 2178.25 1213.082 2192.168 1217 2207.5 1227 C 2213.5 1231.332 2218.332 1234.75 2222 1237.25 C 2225.668 1239.75 2229.082 1242 2232.25 1244 C 2235.418 1246 2238.582 1248.168 2241.75 1250.5 C 2244.918 1252.832 2249 1255.5 2254 1258.5 C 2266.332 1266.832 2274.582 1276.082 2278.75 1286.25 C 2282.918 1296.418 2284 1307 2282 1318 C 2280 1329 2275.832 1339.668 2269.5 1350 Z M 1820.5 596 C 1765.832 596 1717.332 609.168 1675 635.5 C 1632.668 661.832 1598.832 697.168 1573.5 741.5 C 1548.168 785.832 1533.5 835.168 1529.5 889.5 L 2103.5 889.5 C 2097.5 832.5 2082.168 781.918 2057.5 737.75 C 2032.832 693.582 2000.5 658.918 1960.5 633.75 C 1920.5 608.582 1873.832 596 1820.5 596 Z M 1820.5 596",
		"M 3520.5 1562 C 3520.5 1624.668 3507.668 1680.5 3482 1729.5 C 3456.332 1778.5 3420.418 1820 3374.25 1854 C 3328.082 1888 3274.25 1913.832 3212.75 1931.5 C 3151.25 1949.168 3084.668 1958 3013 1958 C 2964 1958 2915.5 1953.25 2867.5 1943.75 C 2819.5 1934.25 2773.75 1918.918 2730.25 1897.75 C 2686.75 1876.582 2646.668 1848.832 2610 1814.5 C 2597.668 1802.5 2590.082 1790.25 2587.25 1777.75 C 2584.418 1765.25 2586.168 1753.418 2592.5 1742.25 C 2598.832 1731.082 2609.5 1721.668 2624.5 1714 C 2629.5 1711.668 2633.582 1709.668 2636.75 1708 C 2639.918 1706.332 2642.832 1704.832 2645.5 1703.5 C 2648.168 1702.168 2650.918 1700.668 2653.75 1699 C 2656.582 1697.332 2660 1695.5 2664 1693.5 C 2682.668 1683.5 2699.168 1679.832 2713.5 1682.5 C 2727.832 1685.168 2745.168 1695 2765.5 1712 C 2788.832 1731.332 2813.832 1747.168 2840.5 1759.5 C 2867.168 1771.832 2895.082 1780.75 2924.25 1786.25 C 2953.418 1791.75 2983 1794.5 3013 1794.5 C 3065 1794.5 3113.168 1785.75 3157.5 1768.25 C 3201.832 1750.75 3237.332 1724.75 3264 1690.25 C 3290.668 1655.75 3304 1612.668 3304 1561 L 3304 1328.5 C 3288 1357.832 3263.668 1388 3231 1419 C 3198.332 1450 3159.082 1476 3113.25 1497 C 3067.418 1518 3016 1528.5 2959 1528.5 C 2871.332 1528.5 2792.168 1506 2721.5 1461 C 2650.832 1416 2594.832 1352.582 2553.5 1270.75 C 2512.168 1188.918 2491.5 1093 2491.5 983 C 2491.5 898.668 2503.418 821.75 2527.25 752.25 C 2551.082 682.75 2584.25 622.668 2626.75 572 C 2669.25 521.332 2719.082 482.332 2776.25 455 C 2833.418 427.668 2895.332 414 2962 414 C 3019.668 414 3071.5 424.332 3117.5 445 C 3163.5 465.668 3202.668 491.168 3235 521.5 C 3267.332 551.832 3291.5 581.332 3307.5 610 L 3307.5 497 C 3307.5 470.668 3313.418 451.582 3325.25 439.75 C 3337.082 427.918 3356.168 422 3382.5 422 C 3388.168 422 3393.082 422 3397.25 422 C 3401.418 422 3405.332 422 3409 422 C 3412.668 422 3416.168 422 3419.5 422 C 3422.832 422 3426.582 422 3430.75 422 C 3434.918 422 3439.832 422 3445.5 422 C 3471.832 422 3490.918 427.918 3502.75 439.75 C 3514.582 451.582 3520.5 470.668 3520.5 497 Z M 2713.5 980 C 2713.5 1050 2725.832 1112.668 2750.5 1168 C 2775.168 1223.332 2809.918 1266.832 2854.75 1298.5 C 2899.582 1330.168 2951.832 1346 3011.5 1346 C 3070.168 1346 3121.5 1330.5 3165.5 1299.5 C 3209.5 1268.5 3243.832 1225.5 3268.5 1170.5 C 3293.168 1115.5 3305.5 1052 3305.5 980 C 3305.5 907.332 3293.332 842.5 3269 785.5 C 3244.668 728.5 3210.418 683.582 3166.25 650.75 C 3122.082 617.918 3070.5 601.5 3011.5 601.5 C 2951.5 601.5 2899.168 618.332 2854.5 652 C 2809.832 685.668 2775.168 731.082 2750.5 788.25 C 2725.832 845.418 2713.5 909.332 2713.5 980 Z M 2713.5 980",
		"M 4461.5 1326 C 4443.5 1376.332 4417.25 1419.918 4382.75 1456.75 C 4348.25 1493.582 4307.668 1521.75 4261 1541.25 C 4214.332 1560.75 4163.832 1570.5 4109.5 1570.5 C 4039.168 1570.5 3975.582 1556.418 3918.75 1528.25 C 3861.918 1500.082 3816.75 1460.5 3783.25 1409.5 C 3749.75 1358.5 3733 1298.668 3733 1230 C 3733 1159 3753.332 1100.5 3794 1054.5 C 3834.668 1008.5 3887.668 972.918 3953 947.75 C 4018.332 922.582 4088 905.832 4162 897.5 C 4222.332 890.168 4273.582 881.582 4315.75 871.75 C 4357.918 861.918 4390.082 849.5 4412.25 834.5 C 4434.418 819.5 4445.5 801.168 4445.5 779.5 C 4445.5 742.832 4436.332 710.418 4418 682.25 C 4399.668 654.082 4374.25 632.168 4341.75 616.5 C 4309.25 600.832 4271.832 593 4229.5 593 C 4197.168 593 4165.25 596.25 4133.75 602.75 C 4102.25 609.25 4072.082 619.418 4043.25 633.25 C 4014.418 647.082 3987.832 664.832 3963.5 686.5 C 3953.5 695.5 3945.168 701.5 3938.5 704.5 C 3931.832 707.5 3924.5 708.082 3916.5 706.25 C 3908.5 704.418 3897.668 700.668 3884 695 C 3880.668 693.332 3877.5 691.918 3874.5 690.75 C 3871.5 689.582 3868.582 688.418 3865.75 687.25 C 3862.918 686.082 3859.832 684.75 3856.5 683.25 C 3853.168 681.75 3849.332 680.332 3845 679 C 3828 671.332 3815.832 662.668 3808.5 653 C 3801.168 643.332 3798.75 632.082 3801.25 619.25 C 3803.75 606.418 3811.168 592 3823.5 576 C 3854.832 535.332 3892.918 503.168 3937.75 479.5 C 3982.582 455.832 4030.418 439 4081.25 429 C 4132.082 419 4182.168 414 4231.5 414 C 4282.5 414 4333.582 421.918 4384.75 437.75 C 4435.918 453.582 4482.418 477.5 4524.25 509.5 C 4566.082 541.5 4599.668 582 4625 631 C 4650.332 680 4663 737.668 4663 804 L 4663 1497.5 C 4663 1517.832 4658.332 1532.668 4649 1542 C 4639.668 1551.332 4624.832 1556 4604.5 1556 C 4599.832 1556 4594.668 1556 4589 1556 C 4583.332 1556 4577.5 1556 4571.5 1556 C 4565.5 1556 4559.418 1556 4553.25 1556 C 4547.082 1556 4541.168 1556 4535.5 1556 C 4529.832 1556 4524.668 1556 4520 1556 C 4499.668 1556 4484.832 1551.332 4475.5 1542 C 4466.168 1532.668 4461.5 1517.832 4461.5 1497.5 Z M 3950 1233 C 3950 1266 3959.082 1294.582 3977.25 1318.75 C 3995.418 1342.918 4020.25 1361.582 4051.75 1374.75 C 4083.25 1387.918 4118.832 1394.5 4158.5 1394.5 C 4215.832 1394.5 4266.082 1382.918 4309.25 1359.75 C 4352.418 1336.582 4386 1305.918 4410 1267.75 C 4434 1229.582 4446 1188.168 4446 1143.5 L 4446 993.5 C 4433.332 1002.832 4411.168 1011.75 4379.5 1020.25 C 4347.832 1028.75 4313.418 1036.082 4276.25 1042.25 C 4239.082 1048.418 4205 1053.668 4174 1058 C 4111.668 1066.332 4058.75 1085 4015.25 1114 C 3971.75 1143 3950 1182.668 3950 1233 Z M 3950 1233",
		"M 5016 1555.5 C 4989 1555.5 4969.418 1549.5 4957.25 1537.5 C 4945.082 1525.5 4939 1506 4939 1479 L 4939 77 C 4939 50 4945.082 30.418 4957.25 18.25 C 4969.418 6.082 4989 0 5016 0 C 5022 0 5027.168 0 5031.5 0 C 5035.832 0 5039.832 0 5043.5 0 C 5047.168 0 5050.832 0 5054.5 0 C 5058.168 0 5062.082 0 5066.25 0 C 5070.418 0 5075.332 0 5081 0 C 5108 0 5127.5 5.918 5139.5 17.75 C 5151.5 29.582 5157.668 48.832 5158 75.5 L 5177.5 900 L 5554.5 488 C 5570.5 469.668 5584.332 455.832 5596 446.5 C 5607.668 437.168 5619.668 430.75 5632 427.25 C 5644.332 423.75 5659.168 422 5676.5 422 C 5678.168 422 5680.25 422 5682.75 422 C 5685.25 422 5687.918 422 5690.75 422 C 5693.582 422 5696.5 422 5699.5 422 C 5702.5 422 5705.5 422 5708.5 422 C 5711.5 422 5714.332 422 5717 422 C 5744.332 422 5764.918 427.5 5778.75 438.5 C 5792.582 449.5 5799 463.918 5798 481.75 C 5797 499.582 5787.5 518.832 5769.5 539.5 L 5427.5 910 L 5816 1432.5 C 5832.332 1455.5 5840.5 1476.332 5840.5 1495 C 5840.5 1513.668 5833 1528.418 5818 1539.25 C 5803 1550.082 5781.332 1555.5 5753 1555.5 C 5748.332 1555.5 5744 1555.5 5740 1555.5 C 5736 1555.5 5732.168 1555.5 5728.5 1555.5 C 5724.832 1555.5 5721.25 1555.5 5717.75 1555.5 C 5714.25 1555.5 5711 1555.5 5708 1555.5 C 5705 1555.5 5702.168 1555.5 5699.5 1555.5 C 5672.168 1555.5 5651.082 1550.668 5636.25 1541 C 5621.418 1531.332 5603.332 1511.332 5582 1481 L 5263.5 1046 L 5156.5 1140 L 5156.5 1479 C 5156.5 1506 5150.5 1525.5 5138.5 1537.5 C 5126.5 1549.5 5107 1555.5 5080 1555.5 C 5074.332 1555.5 5069.5 1555.5 5065.5 1555.5 C 5061.5 1555.5 5057.582 1555.5 5053.75 1555.5 C 5049.918 1555.5 5046.082 1555.5 5042.25 1555.5 C 5038.418 1555.5 5034.418 1555.5 5030.25 1555.5 C 5026.082 1555.5 5021.332 1555.5 5016 1555.5 Z M 5016 1555.5",
		"M 6854.5 1350 C 6824.168 1399 6786.168 1439.75 6740.5 1472.25 C 6694.832 1504.75 6644.75 1529.082 6590.25 1545.25 C 6535.75 1561.418 6480.332 1569.5 6424 1569.5 C 6320 1569.5 6228.25 1544.918 6148.75 1495.75 C 6069.25 1446.582 6007.168 1378.668 5962.5 1292 C 5917.832 1205.332 5895.5 1106.332 5895.5 995 C 5895.5 883.668 5917.25 784.25 5960.75 696.75 C 6004.25 609.25 6064.418 540.25 6141.25 489.75 C 6218.082 439.25 6306 414 6405 414 C 6493 414 6574.832 435.332 6650.5 478 C 6726.168 520.668 6787.25 583.25 6833.75 665.75 C 6880.25 748.25 6904 849.5 6905 969.5 L 6905 974.5 C 6905.332 1003.832 6899.5 1024.418 6887.5 1036.25 C 6875.5 1048.082 6854.832 1054 6825.5 1054 L 6113.5 1054 C 6116.5 1121.668 6131.75 1180.5 6159.25 1230.5 C 6186.75 1280.5 6223.5 1319.168 6269.5 1346.5 C 6315.5 1373.832 6367.668 1387.5 6426 1387.5 C 6460.332 1387.5 6494.332 1382.75 6528 1373.25 C 6561.668 1363.75 6592.832 1349.5 6621.5 1330.5 C 6650.168 1311.5 6674.332 1287.5 6694 1258.5 C 6700.332 1249.168 6708.25 1240.168 6717.75 1231.5 C 6727.25 1222.832 6738.25 1217.418 6750.75 1215.25 C 6763.25 1213.082 6777.168 1217 6792.5 1227 C 6798.5 1231.332 6803.332 1234.75 6807 1237.25 C 6810.668 1239.75 6814.082 1242 6817.25 1244 C 6820.418 1246 6823.582 1248.168 6826.75 1250.5 C 6829.918 1252.832 6834 1255.5 6839 1258.5 C 6851.332 1266.832 6859.582 1276.082 6863.75 1286.25 C 6867.918 1296.418 6869 1307 6867 1318 C 6865 1329 6860.832 1339.668 6854.5 1350 Z M 6405.5 596 C 6350.832 596 6302.332 609.168 6260 635.5 C 6217.668 661.832 6183.832 697.168 6158.5 741.5 C 6133.168 785.832 6118.5 835.168 6114.5 889.5 L 6688.5 889.5 C 6682.5 832.5 6667.168 781.918 6642.5 737.75 C 6617.832 693.582 6585.5 658.918 6545.5 633.75 C 6505.5 608.582 6458.832 596 6405.5 596 Z M 6405.5 596",
		"M 7354.5 1945.5 C 7329.832 1945.5 7310.668 1941.5 7297 1933.5 C 7283.332 1925.5 7275.168 1913.582 7272.5 1897.75 C 7269.832 1881.918 7272.5 1862.5 7280.5 1839.5 L 7386.5 1547.5 L 7008 528.5 C 6999.332 505.5 6996.418 486.082 6999.25 470.25 C 7002.082 454.418 7010.418 442.418 7024.25 434.25 C 7038.082 426.082 7057.168 422 7081.5 422 C 7086.168 422 7090.668 422 7095 422 C 7099.332 422 7103.582 422 7107.75 422 C 7111.918 422 7115.75 422 7119.25 422 C 7122.75 422 7126.25 422 7129.75 422 C 7133.25 422 7136.5 422 7139.5 422 C 7164.832 422 7183.082 426 7194.25 434 C 7205.418 442 7214.832 458 7222.5 482 L 7422.5 1063.5 C 7435.832 1102.832 7449.168 1144.25 7462.5 1187.75 C 7475.832 1231.25 7489.168 1276.668 7502.5 1324 C 7515.5 1279.332 7529.082 1235.082 7543.25 1191.25 C 7557.418 1147.418 7571.668 1104.832 7586 1063.5 L 7789.5 482 C 7797.5 457.668 7807.082 441.582 7818.25 433.75 C 7829.418 425.918 7847.668 422 7873 422 C 7876.332 422 7879.582 422 7882.75 422 C 7885.918 422 7889.25 422 7892.75 422 C 7896.25 422 7899.832 422 7903.5 422 C 7907.168 422 7911.082 422 7915.25 422 C 7919.418 422 7924 422 7929 422 C 7953.668 422 7972.918 426.082 7986.75 434.25 C 8000.582 442.418 8008.832 454.418 8011.5 470.25 C 8014.168 486.082 8011.168 505.5 8002.5 528.5 L 7496 1887 C 7487 1910.668 7476.918 1926.332 7465.75 1934 C 7454.582 1941.668 7436.168 1945.5 7410.5 1945.5 C 7407.168 1945.5 7403.918 1945.5 7400.75 1945.5 C 7397.582 1945.5 7394.25 1945.5 7390.75 1945.5 C 7387.25 1945.5 7383.668 1945.5 7380 1945.5 C 7376.332 1945.5 7372.332 1945.5 7368 1945.5 C 7363.668 1945.5 7359.168 1945.5 7354.5 1945.5 Z M 7354.5 1945.5",
	],
	viewBox: "0 0 8014.168 1958",
} as const;

/** Standalone SVG artifact generated into the published design-system package. */
export const VEGAKEY_WORLD_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="${VEGAKEY_WORLD_MARK.viewBox}" fill="none">
${VEGAKEY_WORLD_MARK.paths.map((path) => `  <path d="${path}" fill="${VEGAKEY_BRAND.color}"/>`).join("\n")}
</svg>
`;

/** Shared medium-weight button typography. */
export const VEGAKEY_TYPE_RULES = {
	button: {
		fontSize: 16,
		fontWeight: VEGAKEY_TYPOGRAPHY.fontWeight.medium,
		lineHeight: 20,
	},
	launcher: {
		fontSize: 16,
		fontWeight: VEGAKEY_TYPOGRAPHY.fontWeight.medium,
		lineHeight: 20,
	},
} as const;

export const VEGAKEY_COPY = {
	actions: {
		addToCart: "Add to Cart",
		approveInWallet: "Approve in Wallet",
		buyNow: "Buy Now",
		cart: "Cart",
		chooseWallet: "Choose Wallet",
		completeOrder: "Complete order",
		findCheckoutWindow: "Press to find window",
		getStarted: "Get Started",
		payNow: "Pay Now",
		signIn: "Sign In",
		tipNow: "Tip Now",
		tryItOut: "Try It Out",
	},
	states: {
		awaitingConfirmation: "Awaiting Confirmation",
		connectionFailed: "Connection Failed",
		loadingCheckoutDetails: "Loading the latest checkout details…",
		openingAuth: "Opening auth",
		openingCheckout: "Opening checkout",
		preparingSecureSignIn: "Preparing secure sign-in…",
		processingPayment: "Processing payment…",
		requestingConnection: "Requesting Connection",
	},
	tutorialConfirmation: "That’s it.",
} as const;

export interface VegakeyRecoveryCopy {
	detail: string;
	title: string;
}

/** Keep recovery states to two direct lines: what happened, then what to do. */
export function createRecoveryCopy(title: string, nextAction: string): VegakeyRecoveryCopy {
	return { detail: nextAction, title };
}

export const VEGAKEY_MESH = {
	cell: {
		coarse: "64px",
		standard: "32px",
		fine: "16px",
		micro: "8px",
	},
	line: "0.5px",
} as const;

const DARK_SELECTED_FILL = "#212121";
export const VEGAKEY_DARK_COLORS = {
	bg: "#0a0a0a",
	card: "#121212",
	primary: { background: "#ffffff", text: VEGAKEY_NEUTRALS[1000], hover: VEGAKEY_NEUTRALS[0] },
	control: {
		subduedFill: "#212121",
	},
	surface: "#1a1a1a",
	text: "#fafafa",
	muted: VEGAKEY_NEUTRALS[400],
	sidebar: {
		background: "#0a0a0a",
		hover: DARK_SELECTED_FILL,
		selected: DARK_SELECTED_FILL,
		text: VEGAKEY_NEUTRALS[400],
	},
	selected: {
		background: DARK_SELECTED_FILL,
		text: "#fafafa",
	},
	textSelection: {
		background: DARK_SELECTED_FILL,
		text: VEGAKEY_NEUTRALS[0],
	},
	menu: "#121212",
	menuHover: DARK_SELECTED_FILL,
} as const;

export const VEGAKEY_INTERACTION_OVERLAYS = {
	light: {
		hover: VEGAKEY_LIGHT_COLORS.selected.background,
		pressed: "#e5e7eb",
	},
	dark: {
		hover: DARK_SELECTED_FILL,
		pressed: "#2d2d2d",
	},
} as const;

export const VEGAKEY_GLASS = {
	filter: "blur(12px) saturate(125%)",
	strongFilter: "blur(16px) saturate(125%)",
	light: {
		fill: "rgb(255 255 255 / 30%)",
		strongFill: "rgb(255 255 255 / 52%)",
		solid: VEGAKEY_LIGHT_COLORS.bg,
		border: "rgb(255 255 255 / 30%)",
		shadow:
			"inset 0 1px 0 rgb(255 255 255 / 50%), inset 0 -1px 0 rgb(10 10 10 / 7%), 0 12px 36px rgb(10 10 10 / 10%)",
		sheen:
			"linear-gradient(135deg, rgb(255 255 255 / 32%), rgb(255 255 255 / 3%) 42%, rgb(255 255 255 / 0%) 62%, rgb(255 255 255 / 12%))",
		rim: "linear-gradient(135deg, rgb(255 255 255 / 95%), rgb(255 255 255 / 15%) 32%, rgb(255 255 255 / 5%) 54%, rgb(255 255 255 / 65%) 77%, rgb(255 255 255 / 15%))",
	},
	dark: {
		fill: "rgb(26 26 26 / 22%)",
		strongFill: "rgb(26 26 26 / 38%)",
		solid: VEGAKEY_DARK_COLORS.surface,
		border: "rgb(250 250 250 / 12%)",
		shadow:
			"inset 0 1px 0 rgb(255 255 255 / 12%), inset 0 -1px 0 rgb(0 0 0 / 18%), 0 16px 48px rgb(0 0 0 / 22%)",
		sheen:
			"linear-gradient(135deg, rgb(255 255 255 / 10%), rgb(255 255 255 / 2%) 36%, rgb(255 255 255 / 0%) 62%, rgb(255 255 255 / 4%))",
		rim: "linear-gradient(135deg, rgb(255 255 255 / 50%), rgb(255 255 255 / 7%) 32%, rgb(255 255 255 / 2%) 54%, rgb(255 255 255 / 30%) 77%, rgb(255 255 255 / 8%))",
	},
} as const;

export const VEGAKEY_TOKEN_VALUES = {
	"--vegakey-grid": VEGAKEY_GRID.unit,
	"--vegakey-grid-half": VEGAKEY_GRID.half,
	"--vegakey-mesh-cell-coarse": VEGAKEY_MESH.cell.coarse,
	"--vegakey-mesh-cell-standard": VEGAKEY_MESH.cell.standard,
	"--vegakey-mesh-cell-fine": VEGAKEY_MESH.cell.fine,
	"--vegakey-mesh-cell-micro": VEGAKEY_MESH.cell.micro,
	"--vegakey-mesh-line-width": VEGAKEY_MESH.line,
	"--vegakey-mesh-line": VEGAKEY_BORDERS.subtleOnLight,
	"--vegakey-mesh-line-strong": VEGAKEY_BORDERS.strongOnLight,
	"--vegakey-neutral-0": VEGAKEY_NEUTRALS[0],
	"--vegakey-neutral-200": VEGAKEY_NEUTRALS[200],
	"--vegakey-neutral-400": VEGAKEY_NEUTRALS[400],
	"--vegakey-neutral-600": VEGAKEY_NEUTRALS[600],
	"--vegakey-neutral-800": VEGAKEY_NEUTRALS[800],
	"--vegakey-neutral-1000": VEGAKEY_NEUTRALS[1000],
	"--vegakey-bg": VEGAKEY_LIGHT_COLORS.bg,
	"--vegakey-card": VEGAKEY_LIGHT_COLORS.card,
	"--vegakey-primary": VEGAKEY_LIGHT_COLORS.primary.background,
	"--vegakey-primary-text": VEGAKEY_LIGHT_COLORS.primary.text,
	"--vegakey-primary-hover": VEGAKEY_LIGHT_COLORS.primary.hover,
	"--vegakey-accent": VEGAKEY_BRAND.accent,
	"--vegakey-on-accent": VEGAKEY_BRAND.onAccent,
	"--vegakey-action-background": "var(--vegakey-primary)",
	"--vegakey-action-background-hover": "var(--vegakey-primary-hover)",
	"--vegakey-action-text": "var(--vegakey-primary-text)",
	"--vegakey-secondary-background": "transparent",
	"--vegakey-secondary-background-hover": "var(--vegakey-sidebar-hover)",
	"--vegakey-button-primary-overlay": "none",
	"--vegakey-button-primary-edge": "0 0 0 0 transparent",
	"--vegakey-button-secondary-edge": "inset 0 0 0 1px var(--vegakey-menu-border)",
	"--vegakey-control-subdued-fill": VEGAKEY_LIGHT_COLORS.control.subduedFill,
	"--vegakey-surface": VEGAKEY_LIGHT_COLORS.surface,
	"--vegakey-text": VEGAKEY_LIGHT_COLORS.text,
	"--vegakey-muted": VEGAKEY_LIGHT_COLORS.muted,
	"--vegakey-sidebar-bg": VEGAKEY_LIGHT_COLORS.sidebar.background,
	"--vegakey-sidebar-hover": VEGAKEY_LIGHT_COLORS.sidebar.hover,
	"--vegakey-sidebar-selected": VEGAKEY_LIGHT_COLORS.sidebar.selected,
	"--vegakey-sidebar-text": VEGAKEY_LIGHT_COLORS.sidebar.text,
	"--vegakey-selected-bg": VEGAKEY_LIGHT_COLORS.selected.background,
	"--vegakey-selected-text": VEGAKEY_LIGHT_COLORS.selected.text,
	"--vegakey-text-selection-bg": VEGAKEY_LIGHT_COLORS.textSelection.background,
	"--vegakey-text-selection-text": VEGAKEY_LIGHT_COLORS.textSelection.text,
	"--vegakey-menu": VEGAKEY_LIGHT_COLORS.menu,
	"--vegakey-menu-border": VEGAKEY_BORDERS.strongOnLight,
	"--vegakey-menu-hover": VEGAKEY_LIGHT_COLORS.menuHover,
	"--vegakey-menu-item-hover": VEGAKEY_INTERACTION_OVERLAYS.light.hover,
	"--vegakey-menu-item-selected": VEGAKEY_INTERACTION_OVERLAYS.light.pressed,
	"--vegakey-interaction-overlay": VEGAKEY_INTERACTION_OVERLAYS.light.hover,
	"--vegakey-interaction-overlay-pressed": VEGAKEY_INTERACTION_OVERLAYS.light.pressed,
	"--vegakey-interaction-overlay-light": VEGAKEY_INTERACTION_OVERLAYS.light.hover,
	"--vegakey-interaction-overlay-light-pressed": VEGAKEY_INTERACTION_OVERLAYS.light.pressed,
	"--vegakey-interaction-overlay-dark": VEGAKEY_INTERACTION_OVERLAYS.dark.hover,
	"--vegakey-interaction-overlay-dark-pressed": VEGAKEY_INTERACTION_OVERLAYS.dark.pressed,
	"--vegakey-accent-sand": VEGAKEY_ACCENTS.sand,
	"--vegakey-accent-mint": VEGAKEY_ACCENTS.mint,
	"--vegakey-accent-aqua": VEGAKEY_ACCENTS.aqua,
	"--vegakey-accent-sky": VEGAKEY_ACCENTS.sky,
	"--vegakey-accent-iris": VEGAKEY_ACCENTS.iris,
	"--vegakey-accent-lilac": VEGAKEY_ACCENTS.lilac,
	"--vegakey-accent-rose": VEGAKEY_ACCENTS.rose,
	"--vegakey-accent-coral": VEGAKEY_ACCENTS.coral,
	"--vegakey-border-width": VEGAKEY_BORDERS.width,
	"--vegakey-control-border-width": VEGAKEY_BORDERS.controlWidth,
	"--vegakey-border-subtle-on-light": VEGAKEY_BORDERS.subtleOnLight,
	"--vegakey-border-strong-on-light": VEGAKEY_BORDERS.strongOnLight,
	"--vegakey-border-subtle-on-dark": VEGAKEY_BORDERS.subtleOnDark,
	"--vegakey-border-strong-on-dark": VEGAKEY_BORDERS.strongOnDark,
	"--vegakey-shadow-control-raised": VEGAKEY_SHADOWS.controlRaised,
	"--vegakey-shadow-control-raised-dark": VEGAKEY_SHADOWS.controlRaisedDark,
	"--vegakey-shadow-glass": VEGAKEY_SHADOWS.glass,
	"--vegakey-shadow-glass-dark": VEGAKEY_SHADOWS.glassDark,
	"--vegakey-glass-filter": VEGAKEY_GLASS.filter,
	"--vegakey-glass-strong-filter": VEGAKEY_GLASS.strongFilter,
	"--vegakey-glass-fill": VEGAKEY_GLASS.light.fill,
	"--vegakey-glass-strong-fill": VEGAKEY_GLASS.light.strongFill,
	"--vegakey-glass-solid": VEGAKEY_GLASS.light.solid,
	"--vegakey-glass-border": VEGAKEY_GLASS.light.border,
	"--vegakey-glass-shadow": VEGAKEY_GLASS.light.shadow,
	"--vegakey-glass-sheen": VEGAKEY_GLASS.light.sheen,
	"--vegakey-glass-rim": VEGAKEY_GLASS.light.rim,
	"--vegakey-shadow-surface": VEGAKEY_SHADOWS.surface,
	"--vegakey-shadow-surface-dark": VEGAKEY_SHADOWS.surfaceDark,
	"--vegakey-shadow-menu": VEGAKEY_SHADOWS.menu,
	"--vegakey-space-0": VEGAKEY_SPACE[0],
	"--vegakey-space-half": VEGAKEY_SPACE.half,
	"--vegakey-space-1": VEGAKEY_SPACE[1],
	"--vegakey-space-2": VEGAKEY_SPACE[2],
	"--vegakey-space-3": VEGAKEY_SPACE[3],
	"--vegakey-space-4": VEGAKEY_SPACE[4],
	"--vegakey-space-5": VEGAKEY_SPACE[5],
	"--vegakey-space-6": VEGAKEY_SPACE[6],
	"--vegakey-space-7": VEGAKEY_SPACE[7],
	"--vegakey-space-8": VEGAKEY_SPACE[8],
	"--vegakey-space-10": VEGAKEY_SPACE[10],
	"--vegakey-space-12": VEGAKEY_SPACE[12],
	"--vegakey-space-16": VEGAKEY_SPACE[16],
	"--vegakey-radius-xs": VEGAKEY_RADII.xs,
	"--vegakey-radius-sm": VEGAKEY_RADII.sm,
	"--vegakey-radius-md": VEGAKEY_RADII.md,
	"--vegakey-radius-menu": VEGAKEY_RADII.menu,
	"--vegakey-radius-menu-row": VEGAKEY_RADII.menuRow,
	"--vegakey-radius-menu-gap": "6px",
	"--vegakey-radius-card-gap": "16px",
	"--vegakey-radius-card-inner":
		"max(0px, calc(var(--vegakey-card-radius, var(--vegakey-radius-xl)) - var(--vegakey-radius-card-gap)))",
	"--vegakey-radius-control": "var(--vegakey-radius-menu-row)",
	"--vegakey-radius-lg": VEGAKEY_RADII.lg,
	"--vegakey-radius-xl": VEGAKEY_RADII.xl,
	"--vegakey-radius-xxl": VEGAKEY_RADII.xxl,
	"--vegakey-radius-cap": VEGAKEY_RADII.cap,
	"--vegakey-radius-pill": VEGAKEY_RADII.pill,
	"--vegakey-font-family": VEGAKEY_TYPOGRAPHY.fontFamily,
	"--vegakey-font-size-compact": `${VEGAKEY_TYPOGRAPHY.fontSize.compact}px`,
	"--vegakey-font-size-base": `${VEGAKEY_TYPOGRAPHY.fontSize.base}px`,
	"--vegakey-font-weight-regular": `${VEGAKEY_TYPOGRAPHY.fontWeight.regular}`,
	"--vegakey-font-weight-medium": `${VEGAKEY_TYPOGRAPHY.fontWeight.medium}`,
	"--vegakey-line-height-base": `${VEGAKEY_TYPOGRAPHY.lineHeight}px`,
	"--duration-stagger": VEGAKEY_MOTION.duration.stagger,
	"--duration-micro": VEGAKEY_MOTION.duration.micro,
	"--duration-quick": VEGAKEY_MOTION.duration.quick,
	"--duration-fast": VEGAKEY_MOTION.duration.fast,
	"--duration-medium": VEGAKEY_MOTION.duration.medium,
	"--duration-slow": VEGAKEY_MOTION.duration.slow,
	"--duration-very-slow": VEGAKEY_MOTION.duration.verySlow,
	"--ease-smooth-out": VEGAKEY_MOTION.easing.smoothOut,
	"--ease-in-out": VEGAKEY_MOTION.easing.inOut,
	"--ease-out": VEGAKEY_MOTION.easing.out,
	"--ease-linear": VEGAKEY_MOTION.easing.linear,
	"--ease-bounce": VEGAKEY_MOTION.easing.bounce,
	"--ease-bounce-strong": VEGAKEY_MOTION.easing.bounceStrong,
	"--distance-micro": VEGAKEY_MOTION.distance.micro,
	"--distance-small": VEGAKEY_MOTION.distance.small,
	"--distance-base": VEGAKEY_MOTION.distance.base,
	"--distance-medium": VEGAKEY_MOTION.distance.medium,
	"--distance-large": VEGAKEY_MOTION.distance.large,
	"--scale-large": VEGAKEY_MOTION.scale.large,
	"--scale-medium": VEGAKEY_MOTION.scale.medium,
	"--scale-small": VEGAKEY_MOTION.scale.small,
	"--scale-tiny": VEGAKEY_MOTION.scale.tiny,
	"--blur-small": VEGAKEY_MOTION.blur.small,
	"--blur-medium": VEGAKEY_MOTION.blur.medium,
	"--blur-large": VEGAKEY_MOTION.blur.large,
	"--modal-open-dur": VEGAKEY_MOTION.duration.fast,
	"--modal-close-dur": VEGAKEY_MOTION.duration.quick,
	"--modal-scale": VEGAKEY_MOTION.scale.large,
	"--modal-scale-close": VEGAKEY_MOTION.scale.large,
	"--modal-ease": VEGAKEY_MOTION.easing.smoothOut,
	"--page-slide-dur": VEGAKEY_MOTION.duration.fast,
	"--page-fade-dur": VEGAKEY_MOTION.duration.fast,
	"--page-slide-distance": VEGAKEY_MOTION.distance.base,
	"--page-blur": VEGAKEY_MOTION.blur.medium,
	"--page-stagger": "0ms",
	"--page-exit-enabled": "1",
	"--page-slide-ease": VEGAKEY_MOTION.easing.smoothOut,
	"--page-fade-ease": VEGAKEY_MOTION.easing.smoothOut,
} as const;

/** Styled-components and shadow-root consumers can inject the same declarations as the CSS entrypoint. */
export const VEGAKEY_TOKEN_DECLARATIONS = Object.entries(VEGAKEY_TOKEN_VALUES)
	.map(([property, value]) => `${property}: ${value};`)
	.join("\n");

/** Compiled design-system StyleX rules for shadow-root and portal delivery. */
export { VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES } from "./stylex-styles.generated";
