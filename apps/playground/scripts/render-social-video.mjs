import { copyFile, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

// Run from any directory: just playground-render-social-video
// The poster owns every static pixel. Only the capsule's reflection is animated.
const posterPath = new URL("../../docs/public/open-graph.png", import.meta.url);
const outputPath = new URL("../../docs/public/open-graph.mp4", import.meta.url);
const playgroundOutputPath = new URL("../public/open-graph.mp4", import.meta.url);
const accountOutputPath = new URL("../../account/public/open-graph.mp4", import.meta.url);
const poster = `data:image/png;base64,${(await readFile(posterPath)).toString("base64")}`;
const browser = await chromium.launch({
	headless: true,
	args: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
});

try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
	const result = await page.evaluate(async (source) => {
		const width = 1200;
		const height = 630;
		const fps = 30;
		const duration = 12;
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		document.body.append(canvas);
		const context = canvas.getContext("2d", { alpha: false });
		if (!context) throw new Error("Canvas 2D context unavailable");
		const image = new Image();
		image.src = source;
		await image.decode();
		if (image.width !== width || image.height !== height) {
			throw new Error("Expected a 1200×630 poster");
		}

		const pill = { x: 371.96875, y: 219, width: 456.03125, height: 192 };
		const inset = 2;
		const centerY = pill.y + pill.height / 2;
		const draw = (seconds) => {
			context.drawImage(image, 0, 0);
			const phase = (seconds % 6) - 2.5;
			if (phase <= 0 || phase >= 1.3) return;
			const progress = phase / 1.3;
			const strength = Math.sin(progress * Math.PI) ** 2;
			const center = 184 + progress * 832;
			context.save();
			context.beginPath();
			// Keep the reflection inside the rendered component's lit rim.
			context.roundRect(
				pill.x + inset,
				pill.y + inset,
				pill.width - inset * 2,
				pill.height - inset * 2,
				pill.height / 2 - inset,
			);
			context.clip();
			// A broad faint sheen supports one soft, narrow diagonal reflection.
			const gradient = context.createLinearGradient(
				center - 96,
				centerY - 32,
				center + 96,
				centerY + 32,
			);
			for (const [offset, opacity] of [
				[0, 0],
				[0.22, 0.018],
				[0.4, 0.035],
				[0.48, 0.11],
				[0.52, 0.11],
				[0.6, 0.035],
				[0.78, 0.018],
				[1, 0],
			]) {
				gradient.addColorStop(offset, `rgba(255,255,255,${opacity * strength})`);
			}
			context.fillStyle = gradient;
			context.fillRect(
				pill.x + inset,
				pill.y + inset,
				pill.width - inset * 2,
				pill.height - inset * 2,
			);
			context.restore();
		};

		draw(0);
		const mimeType = ["video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1.42E01E"].find((type) =>
			MediaRecorder.isTypeSupported(type),
		);
		if (!mimeType) throw new Error("Chromium H.264 MediaRecorder support is required");
		const stream = canvas.captureStream(0);
		const track = stream.getVideoTracks()[0];
		const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 });
		const chunks = [];
		recorder.addEventListener("dataavailable", (event) => {
			if (event.data.size) chunks.push(event.data);
		});
		const stopped = new Promise((resolve, reject) => {
			recorder.addEventListener("stop", resolve, { once: true });
			recorder.addEventListener(
				"error",
				(event) => reject(event.error ?? new Error("Recording failed")),
				{ once: true },
			);
		});
		recorder.start();
		const start = performance.now();
		// Absolute deadlines avoid accumulating the timer delay over 360 frames.
		for (let frame = 0; frame < duration * fps; frame++) {
			const wait = start + (frame * 1000) / fps - performance.now();
			if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
			draw(frame / fps);
			track.requestFrame();
		}
		const remaining = start + duration * 1000 - performance.now();
		if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
		recorder.stop();
		await stopped;
		track.stop();
		const blob = new Blob(chunks, { type: "video/mp4" });
		const base64 = await new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.addEventListener("load", () => resolve(reader.result.split(",")[1]), { once: true });
			reader.addEventListener("error", reject, { once: true });
			reader.readAsDataURL(blob);
		});
		return { base64, mimeType };
	}, poster);
	const bytes = Buffer.from(result.base64, "base64");
	await writeFile(outputPath, bytes);
	await copyFile(outputPath, playgroundOutputPath);
	await copyFile(outputPath, accountOutputPath);
	console.log(`${fileURLToPath(outputPath)}: ${bytes.length} bytes (${result.mimeType})`);
} finally {
	await browser.close();
}
