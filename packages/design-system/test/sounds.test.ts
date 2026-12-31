import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	bindVegakeySounds,
	VEGAKEY_SOUND_NAMES,
	playVegakeySound,
	setVegakeySoundsEnabled,
	setVegakeySoundVolume,
} from "../src";

let buffersStarted = 0;
let oscillatorsStarted = 0;
const originalAudioContext = Object.getOwnPropertyDescriptor(window, "AudioContext");

class AudioNodeStub {
	connect<T>(destination: T): T {
		return destination;
	}

	disconnect() {}
}

const parameter = () => ({
	exponentialRampToValueAtTime() {},
	setValueAtTime() {},
	value: 0,
});

class WorkingAudioContext {
	readonly currentTime = 0;
	readonly destination = new AudioNodeStub();
	readonly sampleRate = 1;
	readonly state = "running";

	createBiquadFilter() {
		return Object.assign(new AudioNodeStub(), {
			frequency: parameter(),
			Q: parameter(),
			type: "lowpass",
		});
	}

	createBuffer() {
		return { getChannelData: () => new Float32Array(1) };
	}

	createBufferSource() {
		return Object.assign(new AudioNodeStub(), {
			buffer: null,
			start() {
				buffersStarted += 1;
			},
			stop() {},
		});
	}

	createDelay() {
		return Object.assign(new AudioNodeStub(), { delayTime: parameter() });
	}

	createGain() {
		return Object.assign(new AudioNodeStub(), { gain: parameter() });
	}

	createOscillator() {
		return Object.assign(new AudioNodeStub(), {
			detune: parameter(),
			frequency: parameter(),
			start() {
				oscillatorsStarted += 1;
			},
			stop() {},
			type: "sine",
		});
	}

	resume() {
		return Promise.resolve();
	}
}

function mediaQuery(matchesReducedMotion = false) {
	return vi.spyOn(window, "matchMedia").mockImplementation(
		(query) =>
			({
				addEventListener() {},
				addListener() {},
				dispatchEvent: () => false,
				matches: query.includes("prefers-reduced-motion")
					? matchesReducedMotion
					: query.includes("hover: hover"),
				media: query,
				onchange: null,
				removeEventListener() {},
				removeListener() {},
			}) as MediaQueryList,
	);
}

beforeAll(() => {
	Object.defineProperty(window, "AudioContext", {
		configurable: true,
		value: WorkingAudioContext,
	});
});

afterAll(() => {
	if (originalAudioContext) Object.defineProperty(window, "AudioContext", originalAudioContext);
	else Reflect.deleteProperty(window, "AudioContext");
});

beforeEach(() => {
	buffersStarted = 0;
	oscillatorsStarted = 0;
	setVegakeySoundsEnabled(true);
	setVegakeySoundVolume(0.8);
	vi.useFakeTimers();
	mediaQuery();
});

afterEach(() => {
	vi.runOnlyPendingTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

describe("Vegakey interaction sounds", () => {
	it("vendors the complete Cuelume palette", () => {
		expect(VEGAKEY_SOUND_NAMES).toEqual([
			"chime",
			"sparkle",
			"droplet",
			"bloom",
			"whisper",
			"tick",
			"press",
			"release",
			"toggle",
			"success",
		]);
	});

	it("synthesizes press and success with the shared audio engine", () => {
		playVegakeySound("press");
		expect(buffersStarted).toBe(1);

		playVegakeySound("success");
		expect(oscillatorsStarted).toBe(3);
	});

	it("binds toggle and press/release attributes once for dynamic controls", () => {
		bindVegakeySounds(document);
		bindVegakeySounds(document);

		const themeButton = document.createElement("button");
		themeButton.setAttribute("data-cuelume-toggle", "");
		document.body.append(themeButton);
		themeButton.click();
		expect(buffersStarted).toBe(2);

		const vegakeyButton = document.createElement("button");
		vegakeyButton.setAttribute("data-cuelume-press", "press");
		vegakeyButton.setAttribute("data-cuelume-release", "release");
		document.body.append(vegakeyButton);
		const pointerDown = new Event("pointerdown", { bubbles: true });
		Object.defineProperty(pointerDown, "pointerType", { value: "mouse" });
		vegakeyButton.dispatchEvent(pointerDown);
		expect(buffersStarted).toBe(3);

		const pointerUp = new Event("pointerup", { bubbles: true });
		Object.defineProperty(pointerUp, "pointerType", { value: "mouse" });
		vegakeyButton.dispatchEvent(pointerUp);
		expect(buffersStarted).toBe(4);
		expect(oscillatorsStarted).toBe(1);
	});

	it("stays silent when sounds are disabled or reduced motion is requested", () => {
		setVegakeySoundsEnabled(false);
		playVegakeySound("success");
		expect(oscillatorsStarted).toBe(0);

		setVegakeySoundsEnabled(true);
		vi.restoreAllMocks();
		mediaQuery(true);
		playVegakeySound("success");
		expect(oscillatorsStarted).toBe(0);
	});
});
