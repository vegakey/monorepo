import * as QrCode from "cuer/QrCode";

// This cache contains public, deterministic display data only. An entry never
// identifies a signed-in account or grants authority to use its address.
const MAX_RECEIVE_QRS = 16;
const receiveQrs = new Map<string, AccountReceiveQr>();

interface AccountReceiveQr {
	readonly value: string;
	readonly cellsPath: string;
	readonly context: {
		readonly arenaSize: number;
		readonly cellSize: number;
		readonly edgeSize: number;
		readonly finderSize: number;
		readonly qrcode: QrCode.QrCode;
	};
}

/** Prepare the open-amount SOL QR before opening the receive page. */
export function preloadAccountReceive(address: string): void {
	if (!address) return;
	try {
		getAccountReceiveQr(address);
	} catch {
		// Warming display data must not prevent wallet restoration. A receive
		// render can retry generation with its trusted destination later.
	}
}

/** Synchronous lookup also covers hosts that have not preloaded this address. */
export function getAccountReceiveQr(address: string): AccountReceiveQr {
	const cached = receiveQrs.get(address);
	if (cached) return cached;

	const value = `solana:${address}`;
	const qrcode = QrCode.create(value);
	const cellsPath = createDefaultCellsPath(qrcode);
	for (const row of qrcode.grid) Object.freeze(row);
	Object.freeze(qrcode.grid);
	Object.freeze(qrcode);
	const qr = Object.freeze({
		value,
		cellsPath,
		context: Object.freeze({
			arenaSize: 0,
			cellSize: 1,
			edgeSize: qrcode.edgeLength,
			finderSize: qrcode.finderLength / 2,
			qrcode,
		}),
	});
	if (receiveQrs.size >= MAX_RECEIVE_QRS) {
		const oldest = receiveQrs.keys().next().value;
		if (oldest !== undefined) receiveQrs.delete(oldest);
	}
	receiveQrs.set(address, qr);
	return qr;
}

/*!
 * Cell geometry adapted from Cuer 0.0.4 Cuer.Cells.
 *
 * MIT License
 *
 * Copyright (c) 2025-present weth, LLC
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
// Cuer 0.0.4 Cells defaults: cellSize=1, inset=true, radius=1 and no arena.
// Keep the exact path operations and floating-point order from Cuer.Cells;
// parity coverage compares this cached path with the installed renderer.
function createDefaultCellsPath(qrcode: QrCode.QrCode): string {
	const { edgeLength, finderLength, grid } = qrcode;
	let path = "";
	for (let i = 0; i < grid.length; i++) {
		const row = grid[i];
		if (!row) continue;
		for (let j = 0; j < row.length; j++) {
			if (!row[j]) continue;
			const center = edgeLength / 2;
			if (i === center && j === center) continue;
			const topLeftFinder = i < finderLength && j < finderLength;
			const topRightFinder = i < finderLength && j >= edgeLength - finderLength;
			const bottomLeftFinder = i >= edgeLength - finderLength && j < finderLength;
			if (topLeftFinder || topRightFinder || bottomLeftFinder) continue;

			const cellSize = 1;
			const inset = cellSize * 0.1;
			const innerSize = (cellSize - inset * 2) / 2;
			const cx = j * cellSize + cellSize / 2;
			const cy = i * cellSize + cellSize / 2;
			const left = cx - innerSize;
			const right = cx + innerSize;
			const top = cy - innerSize;
			const bottom = cy + innerSize;
			const r = innerSize;
			path += [
				`M ${left + r},${top}`,
				`L ${right - r},${top}`,
				`A ${r},${r} 0 0,1 ${right},${top + r}`,
				`L ${right},${bottom - r}`,
				`A ${r},${r} 0 0,1 ${right - r},${bottom}`,
				`L ${left + r},${bottom}`,
				`A ${r},${r} 0 0,1 ${left},${bottom - r}`,
				`L ${left},${top + r}`,
				`A ${r},${r} 0 0,1 ${left + r},${top}`,
				"z",
			].join(" ");
		}
	}
	return path;
}
