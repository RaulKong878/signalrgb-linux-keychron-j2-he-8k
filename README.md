# Keychron J2 HE 8K (`3434:0416`) — SignalRGB Linux Official Beta Support Request & Working Custom Plugin

This repository provides a **working custom SignalRGB plugin (v2.2.0)** and a **technical bug report** for the **SignalRGB Linux Official Beta** (`2.5.85-7583`, tested on Arch / CachyOS x86_64).

## 1. Hardware Summary

| Field | Value |
| --- | --- |
| **Device** | Keychron J2 HE 8K (Hall Effect, 8000 Hz USB High-Speed) |
| **Vendor ID / Product ID** | `0x3434` / `0x0416` |
| **Control Interface** | Interface `1`, Usage Page `0xFF60` (Raw HID / QMK VIA) |
| **Total LEDs** | 94 (82 keys + 12 auxiliary LEDs) |
| **OS / SignalRGB Version** | CachyOS / Arch Linux, SignalRGB Linux Beta `2.5.85-7583` |
| **Current Status** | **Not officially supported** — works via the custom plugin in [`plugin/Keychron_J2_HE_8K_SignalRGB.js`](plugin/Keychron_J2_HE_8K_SignalRGB.js) |

## 2. Protocol Notes (Stock Keychron Firmware — No Custom Flash Required)

The Keychron J2 HE 8K stock firmware natively supports per-key RGB over QMK/Keychron Raw HID (`interface 1`, `usage_page 0xFF60`) without requiring a third-party firmware flash:

- **Get/Set RGB Mode (VIA):** `0x08 0x03 0x02` / `0x07 0x03 0x02 <mode>` (per-key mode is `last_mode - 1`, fallback `23`)
- **Get/Set Brightness (VIA):** `0x08 0x03 0x01` / `0x07 0x03 0x01 <bri>`
- **Enable Per-Key Solid Type:** `0xA8 0x08 0x00`
- **Set Per-Key HSV Colors:** `0xA8 0x0A <start_idx> <count> <H,S,V...>` (up to 9 LEDs per 32-byte packet)
- **Important Firmware Details:**
  1. The keyboard sends a mandatory **32-byte ACK packet on HID IN** for **every** `0xA8 0x0A` packet written. Reading that ACK synchronously after each `device.write()` (with 1ms pacing and ~10 FPS gentle cap) prevents HID IN buffer overflow and `xhci_hcd` USB resets on 8000 Hz Hall-Effect polling.
  2. When querying the current RGB mode (`0x08 0x03 0x02`), stale `0xA8` ACKs can still sit in the HID IN buffer, so `viaXfer()` drains and filters for the expected command byte before evaluating mode drift and automatically restoring per-key mode (`23`).

The plugin [`plugin/Keychron_J2_HE_8K_SignalRGB.js`](plugin/Keychron_J2_HE_8K_SignalRGB.js) (v2.2.0) implements all of the above cleanly. SignalRGB engineers are welcome to use it as a reference for adding official built-in support for `3434:0416`.

## 3. Linux Beta Bug Report: Stale `/dev/hidraw*` After Fast USB-C Replug

During testing on **SignalRGB Linux Beta `2.5.85-7583`**, we also identified a Linux-specific hotplug bug:

- When a USB HID device disconnects and reconnects quickly (within ~1–3 seconds, faster than SignalRGB's USB poll interval) on the same Bus/Port (e.g., `USB\VID_3434&PID_0416\3_3` at `3-1.3`), the Linux kernel destroys the old `/dev/hidraw7` and assigns a new node (e.g., `/dev/hidraw10`).
- SignalRGB still sees `USB\VID_3434&PID_0416\3_3` present on the next poll, does not detect the disconnect/reconnect, keeps the plugin thread alive without an open `/dev/hidraw` FD, and never opens `/dev/hidraw10` until SignalRGB is restarted.
- **Suggested fix for SignalRGB Linux Beta:** Use `libudev` / netlink `hidraw` add/remove events (or track the active `/dev/hidrawN` path / USB `devnum` in addition to `Bus_Port`), and automatically re-open the endpoint when the underlying `hidraw` node changes or returns `ENODEV`.

A clean `udev` rule for permissions and disabling USB autosuspend is included in [`udev/71-signalrgb-keychron-j2-he-8k.rules`](udev/71-signalrgb-keychron-j2-he-8k.rules).
