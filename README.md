# Shadow Browser

A browser that Claude Code can control without it ever appearing on your screen.
Chromium runs inside a Docker container on a fake screen, so it cannot steal
focus from your mouse and keyboard.

## What is here

| File | What it does |
| --- | --- |
| `Dockerfile` | Recipe for the container: Chromium plus the helper programs |
| `start.sh` | Starts the fake screen, the live view, the control port and the browser |
| `server.mjs` | Small helper that serves the control page, runs its buttons, and lets the website connect |
| `public/index.html` | The control page |
| `website/` | A showcase site that explains the project, with an animated demo |

## Build and start

```bash
docker build -t shadow-browser .

docker run -d --name shadow-browser --hostname shadow-browser --init \
  -p 127.0.0.1:9223:9223 -p 127.0.0.1:6080:6080 \
  --shm-size=1g -v shadow-profile:/data \
  --restart unless-stopped shadow-browser
```

## Connect from the website

The website can show and steer the hidden browser on your own computer.
Nothing passes through the website's server: the page talks straight to the
helper on your Mac.

1. Install the helper once. It runs in the background and starts at login:

   ```bash
   node server.mjs install
   ```

2. Open the website and click **Connect my Docker**.
3. Type the 6-digit pairing code from the control page
   (`http://localhost:6090`, under "Connect the website"). Each code works once.

After that, one click starts the hidden browser and shows it live on the
website. If Docker Desktop is closed, the helper opens it. If the image is
missing, it downloads the free public image `ghcr.io/madhav1811/shadow-browser`
(Apple Silicon and Intel), and if that fails it builds it from this folder.
Set `SHADOW_IMAGE=none` to always build locally.

To remove the background helper: `node server.mjs uninstall`. To disconnect
every website: "Disconnect all websites" on the control page.

The website is published at https://madhav1811.github.io/shadow-browser/ and https://shadow-browser-website.vercel.app/.
Websites allowed to ask for pairing are set with `SHADOW_SITE_ORIGINS`
(default `https://madhav1811.github.io,https://shadow-browser-website.vercel.app,http://localhost:6100,http://127.0.0.1:6100`). This works in Chrome
and Edge; Safari blocks websites from reaching your own computer, so use the
control page there.

## Free, automatic publishing

Two GitHub Actions workflows run on every change to `main`, free because the
repository is public:

| Workflow | What it does |
| --- | --- |
| `image.yml` | Builds the Docker image for Apple Silicon and Intel and publishes it to `ghcr.io/madhav1811/shadow-browser`. It refuses to publish unless that package is public, so private storage is never used. |
| `pages.yml` | Publishes `website/` to GitHub Pages. |

## Control page

A page for watching and steering the hidden browser from your normal browser.

```bash
node server.mjs
```

Then open `http://localhost:6090`. It gives you:

- the live view, with a "Take over" switch for sign-ins and codes
- a tab row, so several pages can stay open at once: click to switch, close,
  or open a new one
- an address bar that sends the tab you are looking at to any link you type
  or paste
- a list of named sandbox links you can add, edit and remove, plus "Save current
  page" (they are saved in `config.local.json`, which stays on your Mac and
  is not part of this repository)
- Start, Stop and Restart buttons, and a "Wipe saved logins" reset

It needs Node.js 22 or newer and listens on this Mac only.

## Showcase website

A static site in `website/` that explains the project. To preview it:

```bash
cd website && python3 -m http.server 6100 --bind 127.0.0.1
```

Then open `http://localhost:6100`. The animation is made with Motion Canvas;
its source is in `website/animation/`, and the built files in `website/demo/`
are what the page loads. After changing the animation, rebuild it with
`npm install && npm run build` inside `website/animation/`.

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
- [x] Control page
- [x] Connect from the website (pairing code, live view, background helper)
