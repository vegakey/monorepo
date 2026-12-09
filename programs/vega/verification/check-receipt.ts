import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const path = process.argv[2];
if (!path) throw new Error("Usage: just program-verify-receipt RECEIPT_PATH");
const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
try {
	const receipt = await Bun.file(path).json();
	if (
		receipt.status !== "selected_unit_verified" ||
		!empty(receipt.taint_reasons) ||
		!empty(receipt.spec_warnings) ||
		!empty(receipt.audit?.specWarnings) ||
		receipt.audit?.replay !== true ||
		receipt.audit?.exactType !== true
	) {
		throw new Error(
			"expected selected_unit_verified, no taints or specification warnings, successful kernel replay, and an exact claim type",
		);
	}
	// A successful historical replay does not certify a subsequently edited module.
	// Resolve the target from its declared crate, rather than the receipt's location:
	// receipts can be copied out of containers or retained in scratch directories.
	let currentRequest;
	let requestDirectory;
	for (const entry of readdirSync(import.meta.dir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const directory = join(import.meta.dir, entry.name);
		const requestFile = Bun.file(join(directory, "request.json"));
		if (!(await requestFile.exists())) continue;
		const request = await requestFile.json();
		if (request.compilation.crate_name !== receipt.configuration?.crate_name)
			continue;
		if (currentRequest) throw new Error("ambiguous verification crate");
		currentRequest = request;
		requestDirectory = directory;
	}
	if (!currentRequest || !requestDirectory)
		throw new Error("no current verification request matches this receipt");
	const sorted = (values: string[]) => JSON.stringify([...values].sort());
	if (
		receipt.scope?.kind !== currentRequest.scope.kind ||
		sorted(receipt.scope.roots) !== sorted(currentRequest.scope.roots) ||
		sorted(receipt.sources.map((source: { relative_path: string }) => source.relative_path)) !==
			sorted(currentRequest.compilation.source_files)
	)
		throw new Error("receipt scope or source set differs from the current request");
	for (const source of receipt.sources) {
		const file = resolve(
			requestDirectory,
			currentRequest.compilation.source_root,
			source.relative_path,
		);
		const digest = createHash("sha256")
			.update(new Uint8Array(await Bun.file(file).arrayBuffer()))
			.digest("hex");
		if (digest !== source.sha256)
			throw new Error(`stale receipt: current Rust differs at ${source.relative_path}; rerun verification`);
	}
	console.log(`Verified for current Rust sources; receipt: ${path}`);
} catch (error) {
	console.error(
		`Invalid verification receipt at ${path}: ${error instanceof Error ? error.message : String(error)}`,
	);
	process.exit(1);
}
