export function Name() { return "Keychron J2 HE 8K (QMK Native RGB)"; }
export function Version() { return "2.2.0"; }
export function VendorId() { return 0x3434; }
export function ProductId() { return 0x0416; }
export function Publisher() { return "Antigravity / QMKKeychron Port"; }
export function Documentation() { return "troubleshooting/keychron"; }
export function DeviceType() { return "keyboard"; }
export function Size() { return [16, 7]; }
export function DefaultPosition() { return [10, 100]; }
export function DefaultScale() { return 8.0; }
export function ImageUrl() { return "https://assets.signalrgb.com/devices/default/keyboard-80.png"; }

/* global
shutdownMode:readonly
shutdownColor:readonly
LightingMode:readonly
forcedColor:readonly
*/
export function ControllableParameters() {
	return [
		{ "property": "shutdownMode", "group": "lighting", "label": "Shutdown Mode", "type": "combobox", "values": ["SignalRGB", "Hardware"], "default": "SignalRGB" },
		{ "property": "shutdownColor", "group": "lighting", "label": "Shutdown Color", "min": "0", "max": "360", "type": "color", "default": "#000000" },
		{ "property": "LightingMode", "group": "lighting", "label": "Lighting Mode", "type": "combobox", "values": ["Canvas", "Forced"], "default": "Canvas" },
		{ "property": "forcedColor", "group": "lighting", "label": "Forced Color", "min": "0", "max": "360", "type": "color", "default": "#009bde" },
	];
}

const TOTAL_LEDS = 94;
const LEDS_PER_PACKET = 9;
const PER_KEY_EFFECT_FALLBACK = 23;
const MIN_FRAME_INTERVAL_MS = 100;   // 10 FPS gentle pacing to avoid USB resets on 8K HE MCU
const FULL_SYNC_INTERVAL_MS = 10000; // Gentle full refresh every 10s
const MODE_CHECK_INTERVAL_MS = 30000; // Gentle mode check every 30s

const vKeys = Array.from({ length: TOTAL_LEDS }, (_, i) => i);

const vKeyNames = [
	// Row 0 (0..13)
	"Esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "Del",
	// Row 1 (14..28)
	"`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace", "Home",
	// Row 2 (29..43)
	"Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\", "End",
	// Row 3 (44..57)
	"CapsLock", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "Enter", "Page Up",
	// Row 4 (58..71)
	"Left Shift", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "Right Shift", "Up Arrow", "Page Down",
	// Row 5 (72..81)
	"Left Ctrl", "Left Win", "Left Alt", "Space", "Right Alt", "Fn", "Right Ctrl", "Left Arrow", "Down Arrow", "Right Arrow",
	// Auxiliary LEDs (82..93)
	"Extra LED 1", "Extra LED 2", "Extra LED 3", "Extra LED 4", "Extra LED 5", "Extra LED 6",
	"Extra LED 7", "Extra LED 8", "Extra LED 9", "Extra LED 10", "Extra LED 11", "Extra LED 12",
];

const vKeyPositions = [
	// Row 0
	[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [10, 0], [11, 0], [12, 0], [14, 0],
	// Row 1
	[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1], [9, 1], [10, 1], [11, 1], [12, 1], [13, 1], [15, 1],
	// Row 2
	[0, 2], [1, 2], [2, 2], [3, 2], [4, 2], [5, 2], [6, 2], [7, 2], [8, 2], [9, 2], [10, 2], [11, 2], [12, 2], [13, 2], [15, 2],
	// Row 3
	[0, 3], [1, 3], [2, 3], [3, 3], [4, 3], [5, 3], [6, 3], [7, 3], [8, 3], [9, 3], [10, 3], [11, 3], [13, 3], [15, 3],
	// Row 4
	[0, 4], [2, 4], [3, 4], [4, 4], [5, 4], [6, 4], [7, 4], [8, 4], [9, 4], [10, 4], [11, 4], [12, 4], [14, 4], [15, 4],
	// Row 5
	[0, 5], [1, 5], [2, 5], [6, 5], [10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 5],
	// Aux 82..93
	[2, 6], [3, 6], [4, 6], [5, 6], [6, 6], [7, 6], [8, 6], [9, 6], [10, 6], [11, 6], [12, 6], [13, 6],
];

let savedMode = 1;
let perKeyMode = PER_KEY_EFFECT_FALLBACK;
let lastFrameBrightness = -1;
let lastRenderMs = 0;
let lastModeCheckMs = 0;
let lastFullSyncMs = 0;
let lastHsvData = null;

export function LedNames() { return vKeyNames; }
export function LedPositions() { return vKeyPositions; }

export function Validate(endpoint) {
	return endpoint.interface === 1 && endpoint.usage_page === 0xff60;
}

function drainInput(maxReads = 16) {
	for (let i = 0; i < maxReads; i++) {
		device.read([0x00], 32, 0);
		if (device.getLastReadSize() <= 0) break;
	}
}

function viaXfer(bytes, waitMs = 10) {
	drainInput(8);
	const pkt = [0x00].concat(bytes);
	while (pkt.length < 33) pkt.push(0x00);
	device.write(pkt, 33);
	if (waitMs > 0) device.pause(waitMs);
	const expectedCmd = bytes[0];
	for (let attempt = 0; attempt < 5; attempt++) {
		const resp = device.read([0x00], 32, 25);
		if (!resp || device.getLastReadSize() <= 0) break;
		if ((resp.length >= 5 && resp[1] === expectedCmd) || (resp.length >= 4 && resp[0] === expectedCmd)) {
			return resp;
		}
	}
	return null;
}

function parseViaValue(r, expectedCmd) {
	if (!r) return -1;
	if (r.length >= 5 && r[1] === expectedCmd) return r[4];
	if (r.length >= 4 && r[0] === expectedCmd) return r[3];
	return -1;
}

function cmdGetRgbMode() {
	return parseViaValue(viaXfer([0x08, 0x03, 0x02], 8), 0x08);
}

function cmdGetBrightness() {
	return parseViaValue(viaXfer([0x08, 0x03, 0x01], 8), 0x08);
}

function cmdSetRgbMode(mode) {
	viaXfer([0x07, 0x03, 0x02, mode & 0xff], 8);
}

function cmdSetBrightness(bri) {
	viaXfer([0x07, 0x03, 0x01, bri & 0xff], 6);
}

function enablePerKeySolid() {
	cmdSetRgbMode(perKeyMode);
	viaXfer([0xa8, 0x08, 0x00], 10); // KEYCHRON_RGB_PER_KEY_SET_TYPE = SOLID
}

function probePerKeyEffect() {
	const prior = cmdGetRgbMode();
	if (prior >= 0 && prior < 0xff) {
		savedMode = prior;
	}
	cmdSetRgbMode(0xff);
	let last = cmdGetRgbMode();
	if (prior < 0 || last === prior) {
		cmdSetRgbMode(1);
		cmdSetRgbMode(0xff);
		last = cmdGetRgbMode();
	}
	if (last > 2 && last < 0xff) {
		return last - 1;
	}
	return PER_KEY_EFFECT_FALLBACK;
}

export function Initialize() {
	lastFrameBrightness = -1;
	lastRenderMs = 0;
	lastModeCheckMs = Date.now();
	lastFullSyncMs = 0;
	lastHsvData = null;

	drainInput();
	perKeyMode = probePerKeyEffect();

	const curBri = cmdGetBrightness();
	if (curBri !== 0xff) {
		cmdSetBrightness(0xff);
	}
	enablePerKeySolid();
	device.log(`Keychron J2 HE 8K initialized v2.2.0 (perKeyMode=${perKeyMode}, savedMode=${savedMode}, leds=${TOTAL_LEDS})`);
}

export function Render() {
	const now = Date.now();
	if (now - lastRenderMs < MIN_FRAME_INTERVAL_MS) {
		return;
	}
	lastRenderMs = now;

	let forceFull = (now - lastFullSyncMs >= FULL_SYNC_INTERVAL_MS) || (lastHsvData === null);

	if (now - lastModeCheckMs >= MODE_CHECK_INTERVAL_MS) {
		lastModeCheckMs = now;
		const curMode = cmdGetRgbMode();
		if (curMode >= 0 && curMode !== perKeyMode) {
			device.log(`Keychron J2 HE 8K mode drifted (${curMode} != ${perKeyMode}), restoring per-key RGB mode`);
			enablePerKeySolid();
			lastFrameBrightness = -1;
			forceFull = true;
		}
	}

	sendColors(null, forceFull);
	if (forceFull) {
		lastFullSyncMs = now;
	}
}

export function Shutdown(SystemSuspending) {
	if (SystemSuspending) {
		sendColors("#000000", true);
	} else if (shutdownMode === "SignalRGB") {
		sendColors(shutdownColor, true);
	} else {
		cmdSetRgbMode(savedMode);
	}
}

function rgbToHsvByte(r, g, b) {
	const rn = r / 255.0;
	const gn = g / 255.0;
	const bn = b / 255.0;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const d = max - min;
	let hDeg = 0;
	if (d > 0) {
		if (max === rn) hDeg = 60.0 * (((gn - bn) / d) % 6);
		else if (max === gn) hDeg = 60.0 * ((bn - rn) / d + 2.0);
		else hDeg = 60.0 * ((rn - gn) / d + 4.0);
		if (hDeg < 0) hDeg += 360.0;
	}
	const s = max === 0 ? 0 : Math.round((d / max) * 255.0);
	const v = Math.round(max * 255.0);
	const h = Math.round(hDeg * (256.0 / 360.0)) & 0xff;
	return [h, s, v];
}

function hexToRgb(hex) {
	const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
	if (!result) return [0, 0, 0];
	return [parseInt(result[1], 16), parseInt(result[2], 16), parseInt(result[3], 16)];
}

function sendColors(overrideColor, forceFull = true) {
	const hsvData = new Array(TOTAL_LEDS * 3);
	let maxBright = 0;
	const solid = overrideColor
		? hexToRgb(overrideColor)
		: (LightingMode === "Forced" ? hexToRgb(forcedColor) : null);

	for (let i = 0; i < TOTAL_LEDS; i++) {
		const rgb = solid ? solid : device.color(vKeyPositions[i][0], vKeyPositions[i][1]);
		const m = Math.max(rgb[0], rgb[1], rgb[2]);
		if (m > maxBright) maxBright = m;
		const hsv = rgbToHsvByte(rgb[0], rgb[1], rgb[2]);
		const base = i * 3;
		hsvData[base] = hsv[0];
		hsvData[base + 1] = hsv[1];
		hsvData[base + 2] = hsv[2];
	}

	if (lastFrameBrightness !== maxBright) {
		cmdSetBrightness(maxBright);
		lastFrameBrightness = maxBright;
	}

	if (maxBright === 0) {
		lastHsvData = hsvData;
		return;
	}

	for (let start = 0; start < TOTAL_LEDS; start += LEDS_PER_PACKET) {
		const count = Math.min(LEDS_PER_PACKET, TOTAL_LEDS - start);
		const base = start * 3;
		const len = count * 3;

		if (!forceFull && lastHsvData !== null) {
			let changed = false;
			for (let j = 0; j < len; j++) {
				if (hsvData[base + j] !== lastHsvData[base + j]) {
					changed = true;
					break;
				}
			}
			if (!changed) continue;
		}

		const pkt = [0x00, 0xa8, 0x0a, start, count];
		for (let j = 0; j < len; j++) {
			pkt.push(hsvData[base + j]);
		}
		while (pkt.length < 33) pkt.push(0x00);
		device.write(pkt, 33);
		device.pause(1);
		device.read([0x00], 32, 20);
	}

	lastHsvData = hsvData;
}
