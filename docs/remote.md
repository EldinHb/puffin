# Puffin from another device

The user reaches the engine on their Mac from a browser (phone, tablet, computer) or from the Puffin app on another Mac. Decided by the user: only through Tailscale; a paired device may do everything that the window on the Mac can, also safeguards, trust and devices; plugins from outside are not drawn from afar, but agents keep them.

## How it goes

```
phone ── https, wss ──> Tailscale on the Mac ── http ──> 127.0.0.1:<port> ──> engine
```

- **The door** (`src/engine/remote/door.ts`) is an HTTP and WebSocket server in the engine. It listens only on 127.0.0.1, and only while the user has it on.
- **The way** (`tailscale.ts`) is one entry that Puffin makes with `tailscale serve`. Tailscale gives the address, the certificate and the encryption. Devices that are not in the user's network cannot reach it at all.
- **A connection** from afar is the same as one of a window (`EngineServer.accept`): hello, a snapshot or what was missed, numbered changes, requests. The limits on size, waiting data and the time to say hello are the same. The number of connections has a limit of its own (32, and 8 for one device), so they never lock out the window.
- **It stays on.** `isOn` is stored. While it is on the engine does not stop by itself, and the next engine turns it on again. The Mac has to be awake and Puffin has to have been opened once since it started.

## Tailscale

The list of what `tailscale serve` serves belongs to the user, and `serve` writes over what is on a port without a word. So Puffin:

1. reads `status --json` and `serve status --json` before each change. A list that it cannot read is not an empty one: then it changes nothing;
2. takes a port on which nothing is, 443 first, then 8443, 10000 and 8444 to 8463. It stays on the port that it had, because the devices know that address;
3. writes the entry down in the database, runs `tailscale serve --bg --https=<port> http://127.0.0.1:<port>`, and looks whether it is there;
4. takes away only an entry that is exactly as it made it, with `tailscale serve --https=<port> --set-path=/ off`. What the user put on another path of that port stays.

That command takes what is under the name that the Mac has **now**, in the list of the account that is signed in **now**, whoever put it there. So Puffin writes down the name and the id of the Mac with each entry, and runs it only when exactly that entry is there. After the Mac got another name, the old entry can stay in the list. Mostly it leads nowhere, because Tailscale closes the port when the new one goes. What you put on another path under the old name keeps its port: Puffin takes another one for itself, because Tailscale would close the port for both. When it still can lead to Puffin, or belongs to another account, the state says “not-undone” with what helps, and Puffin takes it away once the name or account is back. It is never forgotten.

Tailscale only gets the certificate when somebody comes, and the first time that took longer than a browser waits. So Puffin opens a connection to the address itself, and is “starting” until it answers, for 90 seconds at most (`firstVisit`).

It never runs `reset`, `up`, `down`, `login` or `set`, and never changes Funnel. It looks again every minute, and every 5 seconds while something is wrong and a window is open, so that signing in later is enough. What can be wrong has a code (`RemoteProblem`): not installed, not running, signed out, not approved, no certificates, no names, every port in use, opened to all with Funnel, or something else with the words of Tailscale.

When the port of the engine is taken at a start, it takes another and corrects its entry. When it is turned off, or Puffin quits for good, or makes room for another version, the entry goes. After a crash it stays until the next engine corrects it. When Tailscale does not answer at turning off, the state is off with the problem “not-undone”, and the entry goes as soon as it can, also after a restart. **Until it is gone, the engine keeps the port and refuses everybody there** (status 503), also without a window, so that no other program can take the port and hear the devices. That goes for quitting too, for 8 seconds at most.

### By hand

With the fake agent Tailscale is played: the address is `http://127.0.0.1:<port>`. A file `tailscale` in the data folder plays a state until it is deleted: one of the codes, such as `signed-out`; `other https://…` for a network that does not allow Serve yet; `starting`; `elsewhere` for another address than before; or `not-undone` before Remote is turned off. The words of each are in `src/engine/remote/problems.ts`. Browsers on this computer take the cookie of such an address, except Safari and WebKit.

`PUFFIN_TAILSCALE=real` gives the real one beside the fake agent. It changes the real list of this Mac, so tests never set it:

```sh
PUFFIN_HOME=$(mktemp -d) PUFFIN_TAILSCALE=real npm start
```

Turn it off in Puffin before you delete that folder. If something crashed, this shows what is left, and takes away the one entry of Puffin. Look first: it is the one that leads to `http://127.0.0.1:` with a port on which nothing answers, or answers “No.”. Put its https port in the second command:

```sh
tailscale serve status
tailscale serve --https=443 --set-path=/ off
```

Do not use `tailscale serve reset`: that takes away what you serve yourself too. If the program is not on your path, it is `/Applications/Tailscale.app/Contents/MacOS/Tailscale`.

## Pairing and signing in

1. `startPairing` gives a code of 10 letters and digits (50 bits, from the system's secure source) and a link, `<address>/#pair=<code>`. A browser never sends what is behind the `#`.
2. The device sends the code with a name to `POST /pair`. The code counts once, for 5 minutes, and ends after 10 wrong tries. All tries together are held to 30 in a minute.
3. It gets a random token of 256 bits. The database only has its SHA-256.
   - A page gets it as a cookie, `__Host-puffin-<id>`, HttpOnly, Secure, SameSite=Strict. The page itself never sees it. It also gets a **proof**, which it keeps in the storage of its address (next part).
   - Another client asks with `wantsToken` and gets it once, in the answer. It belongs in the safe of its system.

A token of a page does not count as one of a program, nor the other way round. No code or token is ever in a change, a snapshot, an address or a log. Removing a device deletes its hash and ends its connections, uploads and downloads at once, and the code that counts then, because the device can know it. Turning remote use off ends everybody; the devices stay paired.

**A code is of the connection that asked for it.** It ends with that one: when the window or page closes, loads again or loses its connection. `cancelPairing` only ends a code of the same connection, and with `code` only that one, so a dialog that closes late leaves the next code alone. It also ends when the address changes, because its link leads to the one of before, where something else can be by then.

**A device is of the address where it was added.** Puffin keeps that address. When it gets another one, also over a restart or after a problem, it removes every device and ends their connections: a page that is still open would go on sending its cookie and proof to whoever is at the old address. At the same address nothing changes.

 Puffin looks at once when a code is made, and every 5 seconds while it counts.

**Why a page needs more than its cookie.** A browser sends a cookie to every port of a computer, so also to something else that the user serves there with Tailscale. Whoever is there could use it. So the WebSocket and sending a file need the proof too: an HMAC of the cookie, with a key that only Puffin has. Another port can neither read the storage of our address nor make the proof out of the cookie. The cookie alone still gives the names of the device and the Mac, a file of which somebody knows the random id, and `DELETE /me`, which only takes the device out. When a browser empties its storage, the page asks for a code again and gets the place of before in the list. Safari does that after seven days of use without a visit to Puffin, by its own rules; a page on the home screen is not in that. That was not tried.

## For whoever writes a client

The types are in `src/protocol/remote.ts` and `src/protocol/messages.ts`. All JSON answers have the form of a `Reply`: `{ok: true, value}` or `{ok: false, problem: {code, message, fix}}`.

| | |
| --- | --- |
| `POST /pair` | `{code, name, kind: 'browser' or 'app' or 'other', wantsToken}` as `application/json`. Gives `{deviceId, name, token, proof}`: the token for a client that wants it, the proof for a page. A page has to send its `Origin`, as browsers do. With the cookie of a device that is paired already, the new one takes its place |
| `GET /me` | `{deviceId, name, computer, protocol, build}`, or 401 with “not-paired”. For a page it makes the cookie last longer |
| `DELETE /me` | Takes this device from the list there, as if the user removed it. Gives `{deviceId}`, its own. A page has to send its `Origin`. Use it when the user forgets that Mac |
| `GET /files/<id>` | The file, also in parts with `Range` |
| `POST /files` | The bytes, as `application/octet-stream`, with `x-file-name: encodeURIComponent(name)`. Up to 500 MB, 4 at once. Gives what `addFile` gives |
| `/socket` | The WebSocket |
| All else | The web client, from `out/web` |

**A client that is no page** sends `Authorization: Bearer <token>` with every request, and with the one that opens the WebSocket. It sends no `Origin`.

**A page** sends its proof in the header `x-puffin-proof` with `/me` and `POST /files`, and opens the WebSocket with `new WebSocket(address, ['puffin', proof])`. A wrong one is “not-paired” everywhere, so `/me` says whether the page has to pair again.

**On the WebSocket** each text frame is one JSON message, up to 32 MB. A binary frame ends the connection.

1. Send `{"type":"hello","protocol":9,"build":"…","since":null}` within 5 seconds. A page sends the build that it was made with; for another client any text will do.
2. `welcome` comes, with a snapshot. With `since`, the number of the last change that you saw, only the changes after it come, unless there were too many.
3. Send `{"type":"request","id":1,"method":"…","params":{…}}`. The `reply` has the same id. Changes come in between. After a break, send a message of the user again with the same `messageId`: the engine carries it out once.
4. Answer pings, as every WebSocket library does by itself. Who is silent for about 100 seconds is cut off.

`refused` with a problem ends the connection:

| Code | What to do |
| --- | --- |
| `page-outdated` | Load the page again. Once: when it stays, say so |
| `other-version` | One of the two has to be updated. Nobody from afar can end the engine for that |
| `not-paired` | The device was removed. Offer to pair again |
| `remote-off` | It was turned off on the Mac, or Puffin stopped there. Try again now and then |

A request can be refused with `only-there`: it belongs to the app on the Mac. The list is `src/engine/remote/allowed.ts`, and the types want an answer in it for each method.

## The web client

`src/web` is the page that other devices get: the interface of `src/ui`, with a `window.puffin` of its own. `npm run build`, `npm run dev` and the packaged app have it in `out/web`.

- `main.ts` asks `GET /me` first. A paired device gets the bridge and then the interface; any other the pairing page (`pair.ts`), which takes the code out of the address.
- `link.ts` is the WebSocket: it comes back by itself with growing pauses, asks whether the other side is still there, and does not wait when the page comes back in view or the network returns. It loads the page again once for another build.
- `window.puffin.here` says what can be done at this place, and `window.puffin.afar` what only a page from afar has (upload, the address of a file, notifications). The interface asks these, never which system it is on. Both are set in `src/app/preload.ts` for the window.
- Plugins that the user added are not drawn there (`bare: 'afar'`). They stay on, because agents use them.
- While there is no connection, the buttons that answer a question or change work are off (`components/Waits.tsx`). An answer that was on its way is sent again.
- A device keeps drafts, the layout and other choices in the `localStorage` of its browser, and of what it signs in with only the proof (`proof.ts`): the cookie cannot be read by the page, and neither is enough alone. Each name there begins with `puffin:`, and the proof is `puffin-proof`, as the address can have been that of something else before. A removed device clears those names at once, and no others. The proof is there from pairing until a removal, so a page that is not paired and has none says nothing of a removal: its browser emptied the storage.

`window.puffin.browse`, `onBrowser` and `afar.followPage` reach the browser of the Mac (`browser.ts`, and the next part). The Browser tab draws the pictures in `src/ui/plugins/browser/FarPage.tsx`.

Tried by `tests/web-link.test.ts` (the connection, with a played socket and clock), `tests/web-browser.test.ts` (the browser over it) and `npm run test:app -- web` (a real Chromium against the app and the fake agent; Playwright's Chromium has to be installed: `npx playwright install chromium`).

## The screens

- **Settings, Remote** (`src/ui/settings/Remote.tsx`): the switch, how it is with Tailscale, the address, the devices, adding one (`src/ui/remote/AddDevice.tsx`: QR code of our own making with `qrcode-generator`, link and code, which end when the dialog closes) and, in the app, the other Puffins. A new device is said in every window and on every device (`remote/came.ts`).
- **The pairing page** (`src/web/pair.ts`), also for a removed device. `public/old.js` is a script of the old kind, which says when a browser cannot run Puffin.
- The first time that Puffin is quit while Remote is on, a notification says that it goes on (`src/app/first-quit.ts`).
- `Remote.set` with what it is already looks again how it is: that is “Look again” on the page.

Tried by `npm run test:app -- remote` (the screens, with a browser as the device) and `tests/qr.test.ts`.

## Phones and tablets

The layout is set on `<html>` by `src/ui/theme/screen.ts`, only on a page from another device, so the window on the Mac
never changes: `data-screen` (`phone`, `tablet`, `wide`), `data-touch`, `data-turned`, `data-keyboard`. The styles are in
`src/ui/styles/touch.css` and `phone.css`. A phone shows the focused tab or a list, over one tree of panes
(`src/ui/shell/phone.ts`), and the Back of the browser closes what is on top (`src/ui/lib/back.ts`). The editor and the
terminal come when they are first needed (`src/ui/lib/later.tsx`), and text goes compressed.

Of all that look at one terminal, the one that typed last decides its size and answers what a program asks the terminal.

## The browser of the Mac

The pages of the Browser tab are in the app on the Mac, and a device uses the same ones: the same tabs of a chat, the same sign-ins. Nothing of a page runs on the device. It gets pictures of the page, and sends what the user does there.

```
device ── browse, followPage, inputPage … ──> engine ── app-ask ──> app ──> page
device <── browser, picture ── engine <── tellFar ── app
```

The engine only passes on (`src/engine/remote/browser.ts`). In the app `viewers.ts` decides who gets which picture, `far-hand.ts` draws a page and does what the user did, and both are played by `fake.ts` beside the fake agent.

### The client half

Everything is a request of the engine (`src/protocol/messages.ts`), with the shapes in `src/protocol/remote.ts`. `src/web/browser.ts` does this for the web client, and another client does the same:

- **`browse(method, params)`**: ask `browse {method, params}` and give `{ok: true, value: reply.value.value}`, or the reply as it is when it was refused. That goes for all of `browserRequests`, except `place`, `focus` and `keys`, which the engine does not take from afar. The bridge answers those itself with `{}`, and does nothing.
- **`onBrowser(listener)`**: ask `followBrowser` after **each** `welcome`, and pass on the `event` of each message `browser`. A connection that breaks ends everything that it followed, so ask `pages` again and follow again what is in view. The bridge gives an event `app` after each `welcome`, and that is when `src/ui/plugins/browser/pages.ts` asks for the pages.
- **`afar.followPage(pageId, size, draw, refused)`**: the pictures of one page. It does the steps below, also after a break: `draw` returns a promise that is settled once the picture is on the screen, and only then it asks `drewPicture`. It gives back `resize(size)` and `end()`. The rest goes with `request`, such as `inputPage`.

**Is the app open there?** `followBrowser` says `isThere`, and the event `app` says when that changes. While it is not there every request is refused with `app-closed`. Show that in place of the page, with a button that asks `openApp`. After `app` with `isThere: true` ask `pages` again: the pages of before are gone when the app was closed. `openApp` opens an installed Puffin behind what is on the screen there. One that runs from its source answers `only-there`.

**Pictures.** Ask `followPage {pageId, width, height, scale}` for what is in view, and again when that size changes. `scale` is `devicePixelRatio`, or less to save data. Then:

1. A message `picture {pageId, number, picture, width, height, sizedBy}` comes at once. `picture` is the address of a JPEG (of an SVG when the browser is played).
2. Draw it: `await image.decode()`, then put it on the screen with the shape of `width` and `height`, which can be another one than you asked for.
3. Ask `drewPicture {pageId, number}`. Only then the next one comes, and only when something changed. What changed meanwhile is skipped, and the last state always comes. Without this step the picture stands still.
4. `leavePage` when the page goes out of view. Eight pages at the same time for one connection is the most.

**What the user does** goes with `inputPage {pageId, input}`. Places count in `width` and `height` of the last picture, from its top left. Do not wait for the answer before you send the next: they are done in their order, and moves and scrolls that wait are taken together.

| The user | `input` |
| --- | --- |
| taps or clicks, or holds a finger | `click`, each one as it happens: the second of two quick ones with `count: 2`. A held finger with `button: 'right'` |
| drags with a mouse, to select or to move something | `mouse` with `does`: `down`, `move` (with the `button` that is held), `up` |
| moves a mouse over the page | `mouse` with `move` and `button: null`. Once for each frame of the screen is enough |
| scrolls with a finger or a wheel | `scroll`: `down` is how far the page goes down, so for a finger that goes up it is positive |
| presses a key of a real keyboard | `key` with `key` and `code` of the `KeyboardEvent`. On what is no Mac send Control as `command` |
| types on a phone | `compose` while the keyboard is composing (`compositionupdate`), and `text` when it is ready. With `replaces` so many characters before it go first, for a correction |
| pastes | `text` |
| copies or cuts | ask `copyInPage {pageId, isCut}` and put the text on the clipboard of the device |

- **The event `field`** says which kind of field has the focus, or null. Show a keyboard with its `inputmode`. For `password` do not show what is typed, and do not keep it.
- **`choices` in the answer** of a click, key or press is a list, colour or date. On the Mac the system would show a menu for it, which is in no picture. So nothing opens there. Show it yourself, and answer with `choose`.
- **`outdated`** means that the page got another size, by another device or on the Mac, and that you did not say `drewPicture` of that size yet. The click was not done. Wait for the next picture. Say nothing.
- **Files.** `asks-file` comes when a page wants one after something that was done on this connection. Send the file with `POST /files`, then `givePageFiles {pageId, askId, fileIds}`, with none when the user gives none. **A download** after a click of this connection comes as `downloaded {pageId, file}`: get it with `GET /files/<id>`. It goes after two days.
- **As text**, for a screen reader: `readPage` gives lines with a number, and `press` presses one.
- **`page.dialog`, `page.refused`, `page.agent` and Point** work as in the window. `opened` and `pointed` come only to the connection where it was done. A page that came otherwise is in an event `page`, and needs no tab. What opens in the user's own browser on the Mac is refused with `only-there`, and the problem names the address. Passkeys work nowhere in this browser; the line in the page says what helps.

### When both look

- **The screen of the Mac goes first.** While the page is on the screen there, it keeps its size, and devices see it at that size. `sizedBy` is null then.
- Otherwise it has the size of the device on which the user clicked or typed last. Another one sees it at that size. Looking and scrolling change nothing. When that device leaves, the next one counts.
- When the page comes on the screen of the Mac again, it first gets its own size back and is shown after that, so nobody there sees it change.
- Out of sight on the Mac it goes on: with the tab closed, the window hidden or closed, or the screen locked. Only when the app quits the pages are gone.
- Both use the same page: one mouse, one focus, one place where it is scrolled. What is typed at both at the same moment comes through each other.
- After the app was closed, each tab brings its page back when somebody looks at it. The Mac and a device that had the same page get the same one again (`instead` of `open`).
- When a chat was removed, the window on the Mac closes its pages, once that cannot be undone there. A device never does.
- A page that was opened on a device gets no tab on the Mac. Opening the browser of that chat there shows it. It stays until somebody closes it, its chat goes or the app quits.

### Safety

What is done from afar is done by the user. It takes the page from the agent like a click on the Mac, and counts for sign-ins, downloads and new pages. The rule about a click just after one of the agent holds here too ([browser-and-schedules.md](browser-and-schedules.md), section 1).

- **Only a paired connection can use this way.** The engine refuses these requests for everybody on the Mac itself, also for who has the key of its socket. An agent and a plugin have no such connection. From afar nobody reaches the topics `work` and `did`, with which agents use the browser.
- **Only the app answers.** `serveBrowser` and `tellFar` are refused from afar, and `tellFar` for every window but the one that has the browser.
- **Who is gone gets nothing.** A device that is removed, or whose connection breaks, ends its pictures at once. When nobody follows a page, it is not drawn for anybody.
- **A picture shows what the page shows,** also a name or an amount on it. It goes only to who follows that page. It is not stored, and is in no log. The text of a password is never given by `copyInPage` or `readPage`, nor of what the page masks in the same way (`-webkit-text-security`).

## The window for another Puffin

The app opens the Puffin on another Mac in a window of its own (`src/app/others`). That window shows the page which the other Puffin serves, so the two can be of different versions. Pairing is on that page too: the app only puts the code of the link behind the `#`.

| File | Does |
| --- | --- |
| `address.ts` | Reads a link or address. Only https and names under `.ts.net`, and this computer itself with the fake agent |
| `list.ts` | Keeps the list in `others.json` in the data folder: name, address, last used, open or not. No code, and nothing to sign in with |
| `door-to.ts`, `route.ts` | The way there: a small proxy of its own that looks up the name of that one Mac, and only connects to addresses inside of Tailscale |
| `window.ts` | One window: who answers there, the page or our own, and what that page may not |
| `others.ts` | All of them, and the channels for their pages |
| `preload.ts` | What their page gets |

**Our own window** has the list: `others`, `addOther`, `openOther`, `renameOther` and `forgetOther` in `src/protocol/bridge.ts`. The menu Window has “Connect to Another Puffin…”, the known ones, and “This Mac” while another one is in front. A command of the menu bar goes to the window in front.

**How a window finds its Mac.** It asks `GET /me` with its own cookie before it loads anything. When nobody answers, our own page (`src/ui/away.html`) says so, and the window tries again after 1, 2, 4, 8 and then each 15 seconds, and when this Mac wakes. That page also says it when the certificate is wrong, which nobody can click away, and when something answers that is no Puffin: only the exact answer of `/me` counts, so another service gets no code. While the page of the other Mac is there, it says itself that the connection is gone.

**Closing and quitting.** The red button hides our own window, as before, and closes one of another Mac. Those that were open when Puffin quit come back at the next start, behind our own; after a login they stay off the screen until the user opens Puffin. A Mac where this one was never connected goes from the list when its window closes.

**Forgetting** asks the other Mac with `DELETE /me` to take this one from its devices, for 5 seconds at most, and clears the cookie, storage and cache here. The empty folder goes at the next start. Only the answer of a Puffin counts: the id of this device, or that it is not paired (any more). Without that, without the cookie while this Mac can be in the list there, or when its page asked to add this Mac and never heard what came of it, the user hears that it can still be there and can be removed there. Here all is cleared in any case. A Mac whose page asked to add this one and got no answer stays in the list for the same reason.

### What its page gets

To this Mac that page is a stranger. It is in a sandbox, without Node, and with a lasting session of its own, `persist:other-<id>`. It has none of the channels of our own window, which look whether our own page asks. What it gets is `window.puffinApp`, the type `InApp` in `src/protocol/others.ts`: the name of this Mac, one notification, commands of the menu bar, links, zoom, and that this Mac woke. **It is a contract between versions:** only add to it, never change or remove something, and let the page look whether a newer part is there.

- **It stays at its own address.** Each request to another one is refused in the session, each navigation, redirect, frame and new window too.
- **It gets no permission** but copying text. Its notifications go through the app, which puts the name of the other Mac before them.
- **One click or key is for one thing:** a link (http, https or mailto) that opens in the user's own browser, or a file to save. Without one in the last 5 seconds nothing happens. A download asks where to, and is marked as from the internet.
- **The title bar is the one of the system,** with the address first and then the name from our own list: “studio-mac.example.ts.net – Studio Mac – Puffin”. The name is what the other side says until the user gives one, the address is not. The page cannot change either, nor keep the window from closing. A notification has the address too.

Chromium in the app looks up no names at all ([browser-and-schedules.md](browser-and-schedules.md)), so `door-to.ts` does it for these windows, in the same way as for the browser. Of what it finds only addresses that Tailscale gives to computers count (100.64.0.0/10 and fd7a:115c:a1e0::/48). So a name that leads to the internet, as with Funnel, or to something in a network at home is not connected to, whatever certificate is there. It goes past the proxy of a company, which does not know the names of Tailscale.

Tried by `tests/other-macs.test.ts` (addresses and the list) and `npm run test:app -- others` (two Puffins on one computer).

## What could go wrong, and what stands against it

Every program on the Mac can reach the port, an agent in its sandbox too, and so can every web page that is open in a browser there. A page on another computer of the same network counts for a browser as the same site.

| Threat | Against it |
| --- | --- |
| Something else that the user serves on another port of the same Mac gets the cookie | It is not enough: the proof is only in the storage of our own address |
| A page of someone else asks in the name of the user (cross-site, also over a WebSocket) | `Origin` has to be exactly our address, `Sec-Fetch-Site` may not be another site or computer, a cookie that changes something needs an `Origin`, SameSite=Strict, no CORS, JSON and bytes only with types that a page cannot send unasked |
| Another name that leads to 127.0.0.1 (DNS rebinding) | `Host` has to be exactly our address |
| A program on the Mac that says it is Tailscale | `Tailscale-User-*` headers count for nothing. Only the cookie or token does |
| Someone from the internet, over Funnel | A request with `Tailscale-Funnel-Request` is refused, and the state says that it is open to all |
| Someone else in the same Tailscale network | They see the page and can try codes. Without one they get nothing |
| Guessing a code | 50 bits, 5 minutes, 10 tries, compared in constant time |
| A stolen database | It has hashes only |
| Our page in a frame, or a script in it | `frame-ancestors 'none'`, and a policy without inline scripts |
| A file that is a page or a script | Given as bytes to download, `nosniff`, in a sandbox. Only PNG, JPEG, GIF, WebP and AVIF are shown, and a PDF, by the reader of the browser |
| A client of another version that wants the engine to make room | It is refused, and the engine goes on |
| An agent or plugin that wants to use the browser as the user | These requests are only for connections from afar, which need a cookie or token |
| The page of another Mac wants something of this one | The part above: no channel of our own window, no other address, no permission, and one thing for each click |
| Something else answers at the address of another Mac | It has to be inside of Tailscale, its certificate has to be right, and it has to answer `/me` as Puffin does. Otherwise it gets no code and its page is not loaded |
| A client that sends or reads too much or nothing | The limits of a window, a limit for each device, a heartbeat |

## What remains

1. **A paired device is as good as the Mac itself.** Who holds an unlocked phone that is paired can do all that the user can, such as turn off safeguards. Remove a device that is lost.
2. **Whoever can read as the user on the Mac can get in anyway:** the key of the engine is in the data folder. That is no different from before ([architecture.md](architecture.md), section 6).
3. **What the user puts on another path of Puffin's own address counts as our page.** It can read the proof and do all that the page can. So put nothing there that you do not trust. Another port is no danger to what Puffin can do.
4. **After a crash** the entry in Tailscale leads to a port on which nobody listens. Until Puffin starts again, another program on the Mac could take that port and hear what a device sends, with its cookie and proof or its token. The same when Puffin quits and Tailscale does not take the entry away within 8 seconds.
5. **When somebody else gives Puffin's address to another program** while a code counts, it can take 5 seconds until Puffin sees that and ends the code. Who opens the link in that moment gives the code to that program. Without a code it can take a minute, and a page that connects again in that time gives its cookie and proof, which count until then.
6. **A program on the Mac can be a nuisance:** use up the tries of a code, or fill the 200 connections of the port. The window goes on.
7. **The Mac has to be awake,** and Puffin does not keep it awake.
8. macOS can ask at the screen whether Puffin may look in a folder such as Documents. From afar nobody sees that, and the list of folders says so after 10 seconds.
9. **The browser needs the app.** With the app closed there are no pages. One that runs from its source cannot be opened from afar.
10. **No sound and no video to speak of:** a page is drawn as pictures, about 20 a second when the connection is fast. What plays sound plays it on the Mac.
11. A list in a frame of another site opens with a click, not with a key.
12. **What signs this Mac in at another one** is a cookie in `Partitions/other-<id>` in the data folder, as readable text. A program that runs as the user can take it, as with the sign-ins of the browser.
13. **A Mac whose window is closed says nothing here:** its notifications come only while its window is open, also hidden behind others.
14. Phones and tablets were only tried in a desktop browser that plays touch: not Safari, a screen keyboard, safe areas or a screen reader on one.
15. Tried by tests with a played Tailscale, and the web client with Chromium against the built app. Not yet over the real network, nor in Safari or on a phone.
