#!/usr/bin/env bash
set -euo pipefail

LOCKFILE="/run/signalrgb-keychron-reconnect.lock"
exec 9>"$LOCKFILE"
if ! flock -n 9; then
    exit 0
fi

# Give SignalRGB time to detect the USB reconnect natively first
sleep 4

USER_NAME="raulkong878"
USER_UID=$(id -u "$USER_NAME")

# Only act if user has an active graphical session
if [ ! -S "/run/user/$USER_UID/bus" ]; then
    exit 0
fi

PID=$(pgrep -u "$USER_UID" -x SignalRgb | head -n 1 || true)
if [ -z "$PID" ]; then
    exit 0
fi

# Find the current hidraw node for Keychron J2 HE 8K interface 1 (Raw HID / VIA)
TARGET_HIDRAW=""
for h in /sys/class/hidraw/hidraw*; do
    [ -e "$h/device/uevent" ] || continue
    if grep -q "HID_ID=0003:00003434:00000416" "$h/device/uevent" 2>/dev/null && \
       grep -q "/input1$" "$h/device/uevent" 2>/dev/null; then
        TARGET_HIDRAW="/dev/$(basename "$h")"
        break
    fi
done

if [ -z "$TARGET_HIDRAW" ]; then
    exit 0
fi

# Check if SignalRGB already has the new hidraw node open
if ls -l "/proc/$PID/fd" 2>/dev/null | grep -Fq " -> $TARGET_HIDRAW"; then
    logger -t signalrgb-keychron "SignalRGB (PID $PID) already connected to $TARGET_HIDRAW."
    exit 0
fi

logger -t signalrgb-keychron "SignalRGB (PID $PID) missed reconnect on $TARGET_HIDRAW; restarting cleanly..."

# Graceful stop
kill -TERM "$PID" 2>/dev/null || true
for _ in $(seq 1 20); do
    if ! kill -0 "$PID" 2>/dev/null; then
        break
    fi
    sleep 0.25
done
if kill -0 "$PID" 2>/dev/null; then
    kill -KILL "$PID" 2>/dev/null || true
    sleep 0.5
fi

# Clean stale Qt single-instance lock files if process exited uncleanly
rm -f /tmp/qipc_*VortxEngine* /tmp/*VortxEngine* 2>/dev/null || true

# Relaunch cleanly inside the user systemd session (independent cgroup, full Wayland/X11/DBus env)
systemd-run --user --machine="${USER_NAME}@.host" \
    --unit="signalrgb-relaunch-$(date +%s)" \
    --description="SignalRGB (auto-reconnected)" \
    --collect \
    /usr/bin/signalrgb --silent

logger -t signalrgb-keychron "SignalRGB relaunched cleanly in user session for $USER_NAME."
