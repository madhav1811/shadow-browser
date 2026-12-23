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
| `chat.mjs` | The prompt box: runs Claude Code with browser tools only |
| `bugs.mjs` | The list of bugs Claude found |
| `google.mjs`, `upload-guard.mjs` | Uploads reviewed bugs to Google, and nothing else |
| `prompts.mjs` | Saved prompts, with three to start from |
| `sessions.mjs` | Finds earlier Claude Code sessions to continue |
| `public/index.html` | The control page |
| `menubar/` | The menu bar panel, a small Mac app |
| `website/` | A showcase site that explains the project, with two animated demos |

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

1. Install the helper once. It runs in the background and starts at login,
   together with the menu bar panel:

   ```bash
   node server.mjs install
   ```

2. Open the website and click **Connect my Docker**.
3. Type the 6-digit pairing code from the control page
   (`http://localhost:6090`, settings menu at the top right, "Connect the website"). Each code works once.

To send prompts from the website too, turn on **Allow prompts from this website**
in the control page's settings menu, under the connected website. It is off at first, because
Claude can act on every site the hidden browser is signed in to. The website can
then send, stop, continue and clear the chat, and see its text and usage. It never
gets your email, accounts, earlier sessions, images or bug list. Turning the
switch off, or disconnecting, closes the website's view of the chat at once; a
prompt already running continues until you stop it.

After that, one click starts the hidden browser and shows it live on the
website. If Docker Desktop is closed, the helper opens it. If the image is
missing, it downloads the free public image `ghcr.io/madhav1811/shadow-browser`
(Apple Silicon and Intel), and if that fails it builds it from this folder.
Set `SHADOW_IMAGE=none` to always build locally.

To remove both from the background: `node server.mjs uninstall`. After changing
or updating the code, run `node server.mjs install` again. To disconnect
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
- a list of named sandbox links you can switch between, add, edit and remove (they are saved in `config.local.json`, which stays on your Mac and
  is not part of this repository). When one needs a sign-in, the page says so and
  walks you through it
- a prompt box, to tell Claude what to do in the hidden browser
- a separate saved login for each sandbox
- Start, Stop and Restart buttons, and a "Wipe all saved logins" reset

It needs Node.js 22 or newer and listens on this Mac only.

### Prompt box

Press **Connect Claude** once. It uses the Claude Code on this Mac; if that is
signed out, the official Claude sign-in page opens in your browser. "Disconnect"
turns the box off again and leaves Claude Code signed in.

Then type under the live view and press Enter. You can paste, drop or attach images,
or attach the current view. It needs Claude Code installed and signed in with a
Claude plan; prompts count toward that plan's limits. It never uses an API key,
and stops if Claude reports paid extra usage.

- Claude gets browser tools only: no terminal, no files, no code execution.
- Sending a prompt turns "Take over" off. Turning it on pauses Claude; press
  Continue when you are done.
- A paired website can use it only while you allow it (see "Connect from the
  website"). Images, accounts, sessions and bugs stay on the control page.
- The chat and its images are kept in `~/.shadow-browser` until you press "New
  chat". Claude Code also keeps its own transcript in `~/.claude`.

The dark strip shows the model, how full this chat is (ctx), and how much of the
plan's weekly (wk) and 5-hour (5h) limits is used, with the time each resets.
Claude Code reports the numbers itself. The page asks for them when it opens and
every two minutes, without sending Claude a message, so use elsewhere counts too.

The line under "Ask Claude" shows which account, organization and plan is
connected. At first that is the account Claude Code is signed in to on this
Mac. To use a different one, click **Accounts**, then **Add another account**,
and sign in on the Claude page that opens. If that page is already signed in to
the wrong account, switch there first. Added accounts have their own login in
`~/.shadow-browser/accounts` and the Mac's Keychain, so the account used in
Terminal does not change. Switching starts a new chat.

**Saved prompts** sit above the text box. Click one to run it on the page that
is open, or the pencil to edit or delete it. To keep a prompt that worked, point
at it in the chat and click **Save this prompt**. Three view-only checks are
there to start from: Find broken pages, Check this page and Compare regions.
Saved prompts are kept in `~/.shadow-browser/prompts.json`.

**Bugs found**: when a check finds something that does not work, it appears in a
list under the chat with its steps and two pictures: the site you test (RL) and
the original it copies. Untick what is wrong or private, then click **Upload**.
The buttons above the list show one sandbox's bugs, or all; only what is shown is
uploaded.

- **Original**: give a sandbox its original's link under Edit, and sign in to it
  yourself with "Open original" behind its three dots. Claude is told to only
  look there. That is an instruction and not a lock, so use a read-only user. If
  it cannot get in, the picture says "No access to original". Originals are only
  uploaded when you tick them.
- **Sheet**: the first upload asks where bugs go. Paste the link of a sheet you
  have, pick the tab and check which column gets what, or make a new one. New
  bugs go below the last filled row. If the columns have changed since, nothing
  is uploaded until you choose the sheet again.
- **Images**: choose the Drive folder and how images are named, for example
  `Bug_{n}` and `Bug_{n}_original`. The number goes up by one for each bug, and
  the row links each image by the same name. People who use the sheet need
  access to that folder to open them.

This uses the Google Drive and Google Sheets connectors of the connected Claude
account (claude.ai, Settings, Connectors). The Claude that reads web pages
cannot reach them: the upload is a separate run that may only make the exact
calls it is given.

**Continue a session** lists the Claude Code sessions on this Mac that belong to
the connected account, from Terminal or from earlier chats here. Picking one
carries on a copy: the original is not changed. Claude remembers the
conversation but can use only the browser. Chats from claude.ai and sessions
over 100 MB cannot be continued.

### Menu bar panel

```bash
node server.mjs menubar
```

This builds a small Mac app from `menubar/` and opens it (it needs Apple's free
command line tools: `xcode-select --install`). An eye appears in the menu bar,
with a green dot while Claude works on something you sent from the prompt box.
Click it for a small live view, the steps so far, and Take over and Pause
buttons. With several sandboxes open there is a button for each, saying what
happens there; click one to switch to it. The app is kept in `~/.shadow-browser`; run the command again after an
update.

### Saved logins

Each sandbox you add gets its own login, so two can be signed in as different
users. Each login has its own hidden browser and its own Claude chat, so you can
work in several at once: duplicate the control page's tab and switch sandbox in
one of them. The other tab stays as it is. Up to 3 can be open together; one
that nobody has looked at for 30 minutes, and where Claude is not working, is
closed by itself and keeps its login.

Claude Code in Terminal and the paired website use the first browser. To move
them to another sandbox, choose "Use in Terminal" behind its three dots.

The Google account is shared: sign in to Google in one hidden browser and the
other open ones get the same sign-in, and signing out carries over too. The
cookies go straight from browser to browser on your Mac.

Sandboxes added before separate logins existed keep sharing
the original login. Passwords are never stored, only the browser's own
session, and sites that forget you when the browser closes will ask again.

## Showcase website

A static site in `website/` that explains the project. To preview it:

```bash
cd website && python3 -m http.server 6100 --bind 127.0.0.1
```

Then open `http://localhost:6100`. The animations are made with Motion Canvas;
their source is in `website/animation/`, and the built files in `website/demo/`
are what the page loads. The eye on the control page is made there too, and built into
`public/motion/`. After changing an animation, rebuild them with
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
| Wipe everything, including saved logins | "Wipe all saved logins" on the control page |

Saved logins live in Docker volumes (`shadow-profile`, and `shadow-profile-...`
for each added sandbox), not in this folder, so they are never part of this
repository.

## Status

- [x] Step 1: hidden browser running in Docker
- [x] Step 2: connect Claude Code to it
- [ ] Step 3: sandbox login
- [x] Control page
- [x] Prompt box
- [x] A separate login for each sandbox
- [x] Connect from the website (pairing code, live view, background helper)

## License

MIT, see [LICENSE](LICENSE). Chromium, noVNC and the other programs inside the
container keep their own licenses.
