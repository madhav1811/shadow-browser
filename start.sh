#!/bin/bash
set -e
export DISPLAY=:99

# 0. Clean up leftovers from a previous run, so restarts always work.
#    - the fake screen's lock file (otherwise Xvfb refuses to start)
#    - Chromium's profile lock (otherwise it says the profile is in use)
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
mkdir -p /data/profile
rm -f /data/profile/Singleton*

# 1. Fake screen
Xvfb :99 -screen 0 1440x900x24 &
for _ in $(seq 1 50); do
  [ -S /tmp/.X11-unix/X99 ] && break
  sleep 0.2
done

# 2. Window manager: no taskbar, and the browser fills the whole screen
mkdir -p ~/.fluxbox
echo 'session.screen0.toolbar.visible: false' > ~/.fluxbox/init
printf '[app] (class=.*)\n  [Deco] {NONE}\n  [Maximized] {yes}\n[end]\n' > ~/.fluxbox/apps
fluxbox >/dev/null 2>&1 &

# 3. Live view for you (port 6080)
x11vnc -display :99 -forever -shared -nopw -rfbport 5900 -quiet &
websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &

# 4. Control door for Claude (port 9223 -> Chromium's 9222)
socat TCP-LISTEN:9223,fork,reuseaddr TCP:127.0.0.1:9222 &

# 5. The browser
exec chromium \
  --no-sandbox --disable-dev-shm-usage --disable-gpu \
  --no-first-run --no-default-browser-check --test-type \
  --hide-crash-restore-bubble \
  --remote-debugging-port=9222 \
  --user-data-dir=/data/profile \
  --window-size=1440,900 --start-maximized \
  about:blank
