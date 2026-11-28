FROM debian:trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium xvfb fluxbox x11vnc novnc websockify socat \
    fonts-liberation fonts-noto-color-emoji ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY start.sh /start.sh
RUN chmod +x /start.sh

EXPOSE 9223 6080
CMD ["/start.sh"]
