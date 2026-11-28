# Shadow Browser

A browser that Claude Code can control without it ever appearing on your screen.
Chromium runs inside a Docker container on a fake screen, so it cannot steal
focus from your mouse and keyboard.

## What is here

| File | What it does |
| --- | --- |
| `Dockerfile` | Recipe for the container: Chromium plus the helper programs |
| `start.sh` | Starts the fake screen, the live view, the control port and the browser |

## Build and start

```bash
docker build -t shadow-browser .

docker run -d --name shadow-browser --hostname shadow-browser --init \
  -p 127.0.0.1:9223:9223 -p 127.0.0.1:6080:6080 \
  --shm-size=1g -v shadow-profile:/data \
  --restart unless-stopped shadow-browser
```

## Two doors, both open only to your own Mac

| Port | For | Try it |
| --- | --- | --- |
| 6080 | You, to watch the browser | Open `http://localhost:6080/vnc.html` and click Connect |
| 9223 | Claude, to control the browser | `curl http://localhost:9223/json/version` |

Neither door has a password, so keep the `127.0.0.1` part in the run command.

## Handy commands

| What you want | Command |
| --- | --- |
| Is it running? | `docker ps` |
| See its messages | `docker logs shadow-browser` |
| Stop it | `docker stop shadow-browser` |
| Start it again | `docker start shadow-browser` |
| Rebuild after changing a file | `docker rm -f shadow-browser`, then build and start again |
| Wipe everything, including saved logins | `docker rm -f shadow-browser && docker volume rm shadow-profile` |

Saved logins live in the `shadow-profile` Docker volume, not in this folder,
so they are never part of this repository.

## Status

- [x] Step 1: hidden browser running in Docker
- [ ] Step 2: connect Claude Code to it
- [ ] Step 3: sandbox login
- [ ] Control page
