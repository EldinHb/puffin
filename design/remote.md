# Puffin from another device

You reach the Puffin on your Mac from a phone, a tablet, another browser, or the Puffin app on another Mac. Sketch: `prototype-remote/index.html`, with every screen in a list and buttons for each size. Pictures: `screenshots/remote/`. Texts between quotation marks are the texts of the app. In them **Studio Mac** stands for the name of the Mac (`computer` in `GET /me`), **studio-mac** for the first part of its address, and other names and numbers are examples.

**One rule.** *It is the same Puffin, on a Mac that is somewhere else.* Everything that can be done there can be done here, in the same words. What differs follows from three things: you do not see the Mac, the connection can go, and a finger is not a mouse.

**What was decided before this design:** browsers and the app are both clients; only through Tailscale Serve, with https; a paired device may do everything; plugins that the user added are not drawn on other devices. That last one the user changed later: see “Plugins that you added”.

**The words.** “Remote” is the page. What connects is a “device”. You “add” and “remove” one; never pair, withdraw, revoke, client, host, session or token on screen. The Mac is called by its name on every device but itself, and there it is “this Mac”.

**Where things go.** CSS: the comments in `prototype-remote/styles.css` say for each group which file it goes into. `touch.css` and `phone.css` are new and come last. New icons are in `prototype-remote/icons.js`, from the same set and version as `src/ui/icons`.

# 1. Settings, Remote

A page in `src/ui/settings/Remote.tsx`, between Notifications and Kept files: `{ id: 'remote', name: 'Remote', icon: 'devices', also: 'phone tablet iphone ipad android tailscale pair device connect another mac qr access' }`. All it shows is `state.remote`.

From top to bottom, which is also the order of focus:

1. Title “Remote”, and dim: “Use this Puffin from your phone, a tablet, a browser or another Mac. It goes through Tailscale, so nothing is open to the internet.”
2. The switch **“Let other devices use this Puffin”**, and below it: “A device that you add can do everything that you can do here: read your code, run commands and agents on this Mac, and change your safeguards.”
3. The state (`.remotestate`), only when there is one to tell.
4. “Devices”, while Remote is on.
5. “When you are away”, while Remote is on.
6. “Other Puffins” (section 3). Only in the app, in the window of its own Mac.

**Turning on asks nothing.** The switch alone lets nobody in: that takes a device that you add. *Doubt: a dialog here would teach people to click it away, before the moment that matters.*

**The switch says what you want, not what works.** It stays on when Tailscale has a problem, and Puffin goes on by itself once that is solved.

## The states

`message` and `fix` come from the engine, ready to show. These are the texts for it. The button opens `link`.

| `state`, `problem.code` | Bold (`message`) | Below it (`fix`) | Button |
| --- | --- | --- | --- |
| `off` | nothing; only 1, 2 and 6 show | | |
| `starting` | “Asking Tailscale for an address”, with the working mark | dim: “The first time this can take a minute.” | |
| `on` | “On. Your devices reach this Mac at”, then the address in code | dim: “Only devices in your Tailscale network can open it, and it lets in only those that you add. Tailscale puts the name of this address in a public list of certificates.” | Copy the address |
| `not-installed` | “Tailscale is not on this Mac” | “Puffin uses it so that only devices in your own network can reach this Mac. Install it and sign in there. It is a program of another company, with its own terms.” | Get Tailscale |
| `not-running` | “Tailscale is not running” | “Open it and choose Connect.” | Open Tailscale, or none without a link |
| `signed-out` | “Tailscale is signed out” | “Open it and sign in, with the same account as on your other devices.” | the same |
| `not-approved` | “This Mac waits to be let into your Tailscale network” | “Whoever manages the network can approve it in the Tailscale admin console, under Machines.” | Open the admin console |
| `dns-off` | “MagicDNS is off in your Tailscale network” | “Without it this Mac has no name that your devices can go to. Whoever manages the network can turn it on in the Tailscale admin console, under DNS.” | Open the admin console |
| `https-off` | “HTTPS is off in your Tailscale network” | “Puffin only goes over an encrypted address. Whoever manages the network can turn it on in the Tailscale admin console, under DNS.” | Open the admin console |
| `port-in-use` | “Every address that Puffin can use is taken” | “Other programs on this Mac use all of them in Tailscale. Take one away there, and Puffin goes on.” | |
| `open-to-all` | “This address is open to the whole internet” | “Tailscale Funnel is on for it, so Puffin stays away from it. Turn Funnel off for this Mac.” | How to turn it off |
| `not-undone` (the switch is off) | “Remote is off, but its address is still in Tailscale” | “Puffin refuses everybody there, and takes the address away as soon as it can.” Then what is in the way, such as “In the way: Tailscale is signed out.” | Try again, which sends `setRemote {isOn: false}` |
| `other`, with a link | “Your Tailscale network does not allow Serve yet” | “Puffin needs it to show itself to your devices. Tailscale has a page where you turn it on.” | Open that page |
| `other`, without one | “Tailscale could not do this” | “It said: “…”.”, word for word, at most 300 characters | Try again |

- Under each problem but `not-undone`, dim: “Your devices cannot reach this Mac until then. Puffin goes on by itself as soon as this is solved.” Without devices only the second sentence.
- Beside the button stands “Look again” (`.text`), which sends `setRemote {isOn: true}` once more. Without a button it is the only one. While it looks, the working mark stands in it and it stays where it is.
- A problem has the icon `error` in `.bad` and `role="alert"`; the others `role="status"`. What the icon tells, the words tell too.
- **It was on and breaks:** the same card. The item “Remote” in the sidebar then has the small text “Cannot be reached”. Usually that text is “2 connected”, or nothing.
- **The address changed,** because the Mac was renamed or another port was free: under the address, until you leave the page: “This address is new. Devices that you added at the one before have to be added again.” They are gone from the list: somebody else can be at the old address, and hear what they sign in with.
- **The switch is refused:** it goes back, and the `Notice` with the message of the engine stands under it.

**Turning off** asks nothing on the Mac: devices stay in the list, and work again when it is on. On another device it asks, because you cut your own branch: “Turn off Remote from here?” “You lose the connection at once, and so do all other devices. You can only turn it on again on Studio Mac itself.” Cancel (focus), Turn off.

## Devices

- **Empty:** “No devices yet. Add one to use this Puffin from there.”
- **A row** (`li.device`): icon, name in bold, small text, then “Rename” and “Remove”. The small text is the kind and when: “Browser · Connected now”, “Puffin app · Last seen today, 14:02”, “Browser · Last seen on 14 December”, “Browser · Added today, not used yet” (`lastSeenAt` is null). Your own says “This device”. Icons: `language` for `browser`, `laptop_mac` for `app`, `devices` for `other`, whose word is “Another program”.
- **Order:** this device, then those that are connected, then by last seen. The list keeps its order while the pointer or focus is in it (`useHeld`).
- **Rename** turns the name into a field in its place, with “Save” and “Cancel”. Enter saves, Escape leaves. At most 40 characters. Empty: Save does nothing and the field keeps the focus. A name that exists: the sentence of the engine under the field. Then the focus is back on Rename.
- **Remove** asks: “Remove “iPhone”?” “It loses the connection at once. What it started goes on. To use it again, add it again.” Cancel (focus), Remove. After it the snack “ “iPhone” is removed”, without Undo, and the focus is on the next Remove, or on “Add a device”.
- **Remove your own device,** from there: “Remove the device that you use now?” “This page then stops at once. To come back you need a new code, from Studio Mac or from another device.”
- **Too many:** at 50 “Add a device” is off (`aria-disabled`), with beside it: “These are 50 devices, the most there can be. Remove one first.”
- **Remote has no address:** “Add a device” is off, with beside it “You can add one as soon as this Mac has its address.”
- **When something fails:** the `Notice` stands in the row that it is about.

## Add a device

A dialog of the kind `palette confirm`, 560 px wide. It asks `startPairing` when it opens and sends `cancelPairing` when it closes, however it closes.

| State | How you know | Shows |
| --- | --- | --- |
| Making a code | no answer yet | the title, and the working mark where the QR code comes; the room is already there |
| Ready | the answer | the QR code, steps, link and warning, as below. Cancel has the focus |
| Over | `endsAt` has passed | “This code is over. It worked for 5 minutes.” Cancel, **New code** (focus) |
| Stopped | `pairingEndsAt` became null before that, and no device is new | “This code stopped: it was typed wrong too often, a device was removed, the address changed, or the connection broke.” Cancel, **New code** (focus) |
| Replaced | `pairingEndsAt` is another time than yours | “A newer code was made in another window.” Cancel, **New code** |
| A device came | there is a new one in `devices` | “ “iPhone” is added” “It can now do everything that you can do here. Is it not yours? Remove it at once.” Remove it, **Done** (focus) |
| It fails | refused | the `Notice`, Cancel, **Try again** |

What it says when it is ready:

1. “Turn on Tailscale there, in the same network as this Mac.”
2. “Scan this with its camera. Or open **studio-mac.fern-lake.ts.net** there and type **7KQ4M-X2R9T**”
3. “Give the device a name there.”

Then the link with “Copy the link” (the snack says “Copied”). Dim: “For Puffin on another Mac: choose “Connect to another Puffin” there, and paste this link. The link and the code work once, until 14:07, and only while this is open.” Last: “**A device that you add can do everything that you can do here: read your code, run commands and agents on this Mac, and change your safeguards.** Keep the link and the code to yourself.”

- **A time, and no countdown.** *“Until 14:07” says the same and does not move, and a screen reader does not have to follow it.*
- The QR code is black on white in every theme, with four modules of white around it, at least 208 px. Its name for a screen reader: “QR code with the link. The link and the code stand beside it as text.”
- The code has the `aria-label` “Code: 7 K Q 4 M, X 2 R 9 T”. The text itself can be selected.
- Removing right after adding goes through the question of Remove, with “Cancel” back to the list.
- **All other windows and devices** get the snack “ “iPhone” can use this Puffin now”, with “Show”, which opens this page. An app that is not in front shows it as a notification.
- Up to 580 px wide the QR code stands above the steps.

## When you are away

“Puffin goes on in the background when you quit it, so that your devices can still reach this Mac. A Mac that sleeps cannot be reached.” Below it the switch that Schedules has, “Open Puffin when I log in”, here with “After a restart nothing can reach this Mac until Puffin is open.” It is not there when `opensAtLogin()` is null, nor on another device.

**The first quit while Remote is on** gives one notification: “Puffin goes on in the background” “So your devices can still reach this Mac. Settings, Remote turns that off.” After that never again.

# 2. The page before Puffin

What a device sees at the address as long as it is not added. It is always in Puffin's own look, light or dark as the device has it, because the theme is not known yet. One column of at most 420 px: the logo, a title, and what follows. Its file is small and loads nothing of the rest.

**The order:** title, code, name, the warning, Connect.

- Title: “Connect to studio-mac”.
- “Code”: a text field with `autocapitalize="characters"`, `autocorrect="off"`, `spellcheck="false"`, `autocomplete="one-time-code"`, placeholder “XXXXX-XXXXX”. Under it: “You find it on studio-mac, in Settings, Remote, “Add a device”.” What is typed is sent as it is. **With a code in the link there is no field**, and the code goes out of the address at once (`history.replaceState`).
- “Name of this device”: filled in with “iPhone”, “iPad”, “Android phone”, “Android tablet”, “Chrome on Windows”, or in the app the name of that Mac. At most 40 characters.
- “This device can then do everything that you can do in Puffin on studio-mac: read your code, run commands and change your safeguards. Only do this on a device of your own.”
- **Connect**, over the whole width.

The focus begins in the code, or in the name when the link has the code. On a touch screen it begins on the title, so that no keyboard opens over the text.

| What happens | Text | Then |
| --- | --- | --- |
| Connecting | “Connecting” with the working mark in the button; both fields keep their text and are `readonly` | |
| Code is empty | “Type the code first.” | focus in the code |
| `wrong-code`, typed | “This code is not right, or it does not work any more. A code works once, and for 5 minutes. Look on studio-mac, and choose “New code” there if it is gone.” | focus in the code, its text selected |
| `wrong-code`, from the link | “This link does not work any more. It works once, and for 5 minutes. On studio-mac, choose “New code”. Then scan that, or type its code here.” | the field for the code is there now |
| `too-many` | “There were too many tries. Wait a minute, then try again.” | the code stays, also that of a link |
| the browser keeps nothing (blocked or full) | “This browser does not let Puffin keep anything for this address, which it needs. Allow site data for it, or free some space, and try again.” | nothing is sent. When it happens only after pairing, the device removes itself and the page adds “You need a new code.” |
| `invalid`, about the name | the sentence of the engine, under the name | focus in the name, the code stays |
| 50 devices | the sentence of the engine, or “Studio-mac has the most devices that there can be. Remove one there first.” | |
| `remote-off` | “Remote was turned off on studio-mac.” | |
| No answer for 15 seconds | “Studio-mac does not answer. It may be asleep, or Tailscale is off on this device. Try it again.” | Connect works again |
| An old browser | instead of all this: “This browser is too old for Puffin” “Update it, or use another one.” | |
| This device is known already | the page is not there: `GET /me` answers, and Puffin opens. A code in the link is not used and stays good | |
| Added | “Opening Studio Mac” “This takes a moment the first time.”, then the Inbox if something waits, and else the list of chats | |

A message stands under its field with the icon `error`, has `role="alert"`, and the field points at it with `aria-describedby` and has `aria-invalid`.

**On the Home Screen of an iPhone** Puffin is a program of its own and does not know what Safari knows. So it asks for a code once more. Under the code, only there: “Added from Safari before? The Home Screen counts as a new device.”

**While it is in use:**

| What | How the page knows | Shows |
| --- | --- | --- |
| This device was removed | the socket closes and `GET /me` says `not-paired` | at once, instead of everything: “This device was removed” “Somebody removed it in Puffin on Studio Mac. What this device kept of it is gone too. To use it again you need a new code.” Button “Type a new code” |
| Remote was turned off | the last `state.remote` said that it is off | “Remote is off on Studio Mac” “Somebody turned it off there. This page goes on by itself when it is on again. What you typed is still here.” |

With the first, the page empties its storage before it draws: drafts, tabs and messages on their way. With the second it keeps all.

# 3. Another Puffin, in the app

**One window for each other Mac.** It shows the interface of that Mac, at the version of that Mac.

| Where | What |
| --- | --- |
| Menu bar, Window | “Connect to Another Puffin…”, then the known ones by name. With one of them in front also “This Mac” |
| Palette | “Connect to another Puffin” (also: remote mac open device), and “Open Greenhouse Mac” for each |
| Settings, Remote | “Other Puffins”: dim “Each opens in a window of its own. What you do there happens on that Mac.” A list with name and address, “Open” and “Forget”. Below it “Connect to another Puffin”. Empty: only the dim line and that button |

Not in the rail: *it is a list that most people open once a day at most, and the rail is for the work of one Mac.* A window of another Mac does not offer these itself, so that nobody goes from one to the next and loses where they are. “This Mac” in the menu brings back the own window.

**The dialog** has one field, “Link or address”, under “On the other Mac, open Settings, Remote, and choose “Add a device”. Copy the link there, and paste it here.” Cancel, Connect. Then the window opens, on the page of section 2 of that Mac, with the code from the link and the name of this Mac filled in. *So everything about codes exists once.*

| Given | Then |
| --- | --- |
| Empty | “Paste the link first.” |
| Not https, or not ending in `.ts.net` | “This is not an address of a Puffin. It ends in .ts.net.” |
| The own address | “This is the address of this Mac. Copy the link on the other one.” |
| A known one | its window comes to the front; a code in the link is not used |
| It does not answer | the window opens and says so, as below |
| Something else answers | in the window: “There is no Puffin at this address” “Look at the link again on the other Mac.” “Close this window” |

**Forget** asks: “Forget “Greenhouse Mac”?” “Its window closes, and this Mac loses what it kept of it, such as messages that you did not send. To use it again you need a new link from there.” Cancel (focus), Forget. It also signs this Mac off there. When that Mac does not confirm it, a message says: ““Greenhouse Mac” did not confirm it, so this Mac can still be in its list. You can remove it there.”

**A window that cannot load** shows a page of the app itself, in the look of section 2: “Greenhouse Mac does not answer” “It may be asleep or off. Or Tailscale is off, there or on this Mac. Puffin keeps trying.” “Try now”, “Close this window”.

## Which Mac is this

Told four times, and never by colour alone:

1. **At the right end of the title bar** a pill with the icon `laptop_mac` and the name of the Mac (`.whichmac`), in every window and browser that shows another Mac. At most 184 px, then “…”; the whole name is in its tip. It is no button. The own window has none and stays as it is.
2. **The title of the window:** “studio-mac.example.ts.net – Studio Mac – Puffin”. The address comes first, because the name is what the other side says. The own window keeps its title.
3. **The title of the tab in a browser:** “(2) Studio Mac: Puffin”. The number is that of the Inbox, and is not there at 0.
4. **On a phone** above each list, and under the title of each tab: “garden-planner on Studio Mac”.

In a window of another Mac, a notification begins with its name: “Studio Mac: Frost warnings needs you”. A theme of that Mac also colours its window; the pill has the colours of that theme.

**“this Mac” and “this computer” in texts** name the Mac on other devices. In `src/ui` a function `here()` gives “this Mac” or the name; the places are `KeyOf.tsx`, `AcceptWays.tsx`, `branch-words.ts`, `CleanUp.tsx`, `Result.tsx`, `FileTab.tsx`, `GitList.tsx`, `PullSettings.tsx` and `ScheduleTab.tsx`. Sentences of the engine always use the name of the computer, because the engine does not know who reads them.

# 4. What differs from afar

## The connection

A line in the title bar, or on a phone under the top bar, where it pushes the content down. `role="status"`, said once. It comes after 2 seconds and not after 800 ms: a phone loses its network at each lift.

| When | Line | Button |
| --- | --- | --- |
| `navigator.onLine` is false | “No network on this device. Puffin goes on when it is back.” | |
| No answer for 2 seconds | “Studio Mac does not answer. Puffin keeps trying.” | Try now |
| … for 30 seconds | “Studio Mac does not answer. It may be asleep, or Tailscale is off on this device.” | Try now |
| Back | the line goes; a screen reader hears “Connected again” if it heard that it was gone | |
| Newer Puffin, and you are typing or a file is on its way | “Studio Mac has a newer Puffin. What you typed stays.” | Load again |
| Newer Puffin, nothing at hand | no line: the page loads again by itself, at the same tab | |
| Loaded again, and still `page-outdated` | “This page does not fit the Puffin on Studio Mac. Close it and open it again.” | |

- **When it tries:** after 1, 2, 4, 8 and then every 15 seconds; at once when the page comes into view, the network is back, or you press “Try now”.
- **You can go on reading** what is there. Each part that has to come from the Mac and is not there yet says “Comes when Studio Mac answers”.
- **Messages wait,** as they do now: “Waits” at the message, sent once when the connection is back.
- **An answer to a question, Accept, Throw away, git, Run and all settings do not wait.** They are off (`aria-disabled`), and under the buttons of an approval stands “You can answer as soon as the connection is back.” *What you allow has to be allowed now, not an hour later.* A press that was on its way when the connection went is sent again with the same id, so it counts once.
- **After the connection is back** early clicks are held as they are for a new question (`arrived`), because the buttons may be about something else by then.
- A page that loads anew while the Mac is away gets the error of the browser. *Puffin keeps no copy of itself on the device: that copy would be the version that does not fit.*

## Choosing a folder of the Mac

`chooseFolder()` opens our own dialog on other devices: `src/ui/shell/Folders.tsx`, 560 px wide, at most 74% of the height. It answers with a path or null, as the system does.

- Title “Open a folder on Studio Mac”. Other uses give their own: “Choose the folder of the plugin on Studio Mac”.
- A row with `arrow_upward` “To the folder above” (off at the top), the path in code, which is cut off at its beginning, and `create_new_folder` “New folder here”.
- A field “Find a folder here, or type a path”, placeholder “Find here, or type a path”. It keeps those with the text in their name. Text that begins with `/` or `~` is a path: Enter goes there.
- The folders by name, each with “Has git” if it is a repository. Names with a dot in front are left out, and can be typed. A click goes into one.
- At the bottom Cancel and **Open “Projects”**, which is about the folder that you are in.

| State | Text |
| --- | --- |
| Loading, after 300 ms | the working mark; the old list stays until then |
| Nothing in it | “No folders in here. You can still open this one.” |
| Nothing found | “No folder here has that in its name.” |
| No such path | “There is no folder at this path.” |
| Not allowed | “macOS does not let Puffin read this folder. Allow it on Studio Mac, in System Settings, Privacy & Security, Files and Folders.” |
| No answer for 10 seconds | “Studio Mac may be asking there whether Puffin can read this folder. Somebody has to answer it on its screen.” |
| More than 500 | the first 500, then “Only the first 500 are here. Type a part of the name to find another.” |
| New folder | a field in the list, “Name of the new folder”, with Make and Cancel. Then you are in it. A name that exists or is not allowed: the sentence of the engine |

It begins at the folder above the project that you used last, else at home. Focus: the field, and on a touch screen the title. Arrows go through the list, Enter goes into a folder, Backspace in an empty field goes up, Escape cancels. After going somewhere the name of the folder is said, with the number: “Projects, 4 folders”.

## Files from the device

- “Files…” in the menu of `attach_file` is “Files from this device…”, with “Photos, videos or other files”. The device opens its own chooser. Dropping and pasting works as it does now.
- The file is in the row above the text at once, with its name and “42% of 180 MB”. × stops it. Send is off until all are there: “A file is still on its way.”
- The connection goes: “Waits for the connection”, and then it begins again by itself. After three failures: “Did not arrive” with “Try again”.
- Larger than 500 MB: “slugs at night.mov is larger than 500 MB, so it cannot go along.” An empty file: the sentence of the engine.
- Stills of a video are made by the page itself. When it cannot read the video there are none, and the file goes along without them, as it does now.

## Looking at a file, and keeping one

There is no Finder here, so `previewFile` and `showInFinder` become a dialog with the name as its title: a picture, or otherwise its icon; “Picture, 2.4 MB, 3024 × 4032”; the buttons “Download” and **Close** (focus). Video and sound play in it. PDF, code and all other kinds only have the download, which always comes as an attachment and never opens in the address of Puffin.

| On the Mac | On another device |
| --- | --- |
| Show in Finder, of a file | “Download” |
| Show in Finder, of a folder | “Copy the path” (snack “Copied”) |
| Kept files, “Show in Finder” | “Download” for a file, “Copy the path” for a folder |
| Solve it yourself | opens a terminal in that copy, beside the chat |
| The file is gone | “This file is not on Studio Mac any more.” |

## Keys and sign-ins of plugins

They stay on the page of the plugin, with their state. Instead of the field: `laptop_mac` and “You can only give it on Studio Mac itself. There it goes straight into the keychain.” For an account: “You can only sign in on Studio Mac itself, because the sign-in ends in a browser there.” Remove and Sign out work from here. The same goes for the answer `only-there` anywhere else: “Only the Puffin app on Studio Mac can do this.”

## Plugins that you added

Badges, lines, commands, themes and fonts of them show on other devices as on the Mac. So do their categories and tabs. Only their panels, where their own code runs, wait for you to trust the plugin there, plugin by plugin. Plugin Studio’s preview stays on the Mac.

**The switch** is on the page of a plugin that has a panel, on the Mac and on devices: “Show on your other devices”, off as it begins. Below it: “Its panels then run in the browser there. Only turn this on for a plugin that you trust: a bad one could read what you type in Puffin on that device, and send it out from some browsers, such as Safari.” When an update turned it off: “An update changed what it may do or what it says, so this was turned off.” Keys and sign-ins stay on the Mac.

**Not switched on.** In the place of the panel, below its bar: “Garden notes does not show on this device yet” “Turn this on if you trust the plugin.” Button **Go to the switch**, which opens the page of the plugin with the focus on the switch. The page Plugins lists such a plugin with “Not drawn here”.

**Switched on.** The panel is as on the Mac: the same bar, colours, fonts and keys, and on a touch screen larger buttons and fields (the kit). A question to an agent is asked in its place. A menu lies over it. It begins again after the connection was lost. On a touch screen the first tap on a panel, while you were typing elsewhere, only goes to it.

| State | Text |
| --- | --- |
| The browser does not take the copy | a notice: “Garden notes wants to copy text” with **Copy** |
| No answer for 5 seconds | “This panel did not answer any more, so Puffin ended it.” |
| It loaded itself again | “This panel loaded itself again, so Puffin ended it.” |
| It kept taking the keyboard | “This panel kept taking the keyboard while you typed, so Puffin took it away.” |

Under each of the last three: “Open it again, or turn the plugin off.” with Reload and Turn off.

## The Browser tab

The page runs on the Mac. You see a live picture of it, and what you do goes there.

- **Finger:** a tap is a click. One finger scrolls the page, two make the picture larger, and then one finger moves it. A long press is a right click. With a mouse and keyboard it works as on the Mac.
- **Typing:** when a text field in the page has the focus, a field “Type in the page” comes under the picture, with “Enter” and “Done typing”. A tap in it opens the keyboard. *An iPhone only opens its keyboard for a field that you tap yourself.* Each letter goes at once. For a password the field hides it, and it is not kept.
- **The bar on a phone:** Back, the address, and “More for this page”: Forward, Load again, Point at something to change it, Show the page as text, Open here (not for localhost), Open on this device (only for localhost).
- **The size** of the page is that of the device that touched it last. On the others the picture keeps its shape, with a line under it: “Shown at the size of iPhone”. A click or key there takes it over. A terminal does the same.
- **Take over:** as on the Mac, a tap or a key takes the page from an agent and scrolling does not. The bars of the page and the agent stand above the picture.
- **Links** in chats open in the browser of the device, where you are signed in. A link to localhost opens in the Browser tab, because only the Mac has it. So Settings, Browser is not there on other devices.

| State | Text |
| --- | --- |
| First picture | the working mark, after 300 ms |
| No new picture for 5 seconds while the page changes | a line under it: “The picture is behind. The connection is slow.” |
| The app is closed on the Mac | “Puffin is closed on Studio Mac” “The Puffin app there draws the pages. Open it on Studio Mac, and this goes on by itself. Until then your agents cannot use the browser either.” |
| It is open but locked or without a window | works as usual |
| A file dialog of the page | a bar: “This page asks for a file.” “Choose a file from this device”, “Cancel” |
| A download | a bar: “plants.csv is on Studio Mac.” “Download it here too” |

If the task “Shared browser from afar” gives a way to open the app from here, the third row gets the button “Open Puffin there”. The text is right without it.

**For a screen reader** the picture is one thing with the name “Live picture of the page “My garden” on Studio Mac. More for this page has it as text.” “Show the page as text” opens the outline that agents get (`outline.ts`) as real headings, links, fields and buttons in place of the picture. Pressing one presses it in the page. “Show the picture” goes back.

## Pages of the Mac on the device

A server on localhost of the Mac can also be a real page in a tab of the browser of the device, beside the picture in the Browser tab. Only over http, and only on another device.

**Where it is offered:**

- The bar of the Browser tab, on a page of localhost: **Open on this device** (`open_in_new`), tip “Opens the real page in a new tab”. On a phone in “More for this page”.
- A link to localhost in a chat, and the port of a program that runs: a small `open_in_new` button beside it, named “Open localhost:3000 on this device”. A click on the link itself opens the Browser tab, as before. Its menu has “Open on this device” in the place of “Open in your own browser”, which would be the device itself.

**The click** opens a new tab at once, which says “Opening the page on Studio Mac…” and becomes the page. A dialog in Puffin says how it goes until then.

| State | Text |
| --- | --- |
| Asking | “Opening localhost:3000” “Opening the page on Studio Mac…” “The first time this can take a minute or two.” “Closing this does not stop it: localhost:3000 can still become open to your devices. You can close it in Settings, Remote.” **Close** |
| No tab (the browser keeps it away, or the app on another Mac after a few seconds) | “Open localhost:3000” “The page is ready. It opens in a new tab of your browser.” “A page that itself calls another port of localhost does not find it from here.” **Close**, **Open the page** |
| That was a minute ago | “The address was only good for a minute.” **Try again** |
| Nothing listens | “Cannot open localhost:3000” “Nothing on Studio Mac answers on port 3000.” “Start the server there, then try again.” |
| No connection | “There is no connection to Studio Mac now. Try again when it is back.” |
| Anything else | the words of the engine |

**Settings, Remote**, on the Mac and on devices, has “Pages of this Mac that are open to your devices” (“Pages of Studio Mac …” on a device) when there are any: “localhost:3000”, the program when it is known, and **Close**. Below the title: “Only devices that you added can open them.”

## What else is not there

- **Notifications:** a browser gets none, because sending them needs a service on the internet. Settings, Notifications says so there: “A browser gets no notifications from Puffin. The Puffin app on another Mac does.” The number is in the title of the tab.
- **Zoom** is that of the browser, so its commands and keys are not in the lists.
- **Each device has its own** open tabs, drafts, sizes and look. Chats, settings of the work and all else is shared.
- **Damaged data and an engine that hangs** can only be repaired on the Mac: “Puffin on Studio Mac needs you there” “Its data is damaged. Open Puffin on Studio Mac to repair it.”

## The bridge, one by one

What `window.puffin` does in the page that the engine serves:

| | In a browser | In the window of another Mac |
| --- | --- | --- |
| `listen`, `request` | the socket | the same |
| `bare` | null | null |
| `setPluginKey`, `signIn`, `signInWith` | not offered; answer `only-there` | the same |
| `cancelSignIn` | works | works |
| `chooseFolder` | our own dialog | the same |
| `chooseFiles` | `<input type="file" multiple>`, then `POST /files` | the same |
| `pathOf` | “” so that the file is uploaded | the same |
| `stillsOf` | made in the page | the same |
| `previewFile`, `showInFinder` | the dialog above | the same |
| `openLink` | a new tab, `noopener` and `noreferrer` | the browser of this Mac |
| `zoom` | nothing | zooms this window |
| `onMenu` | nothing | the menu bar of this Mac |
| `notify` | nothing | a notification of this Mac |
| `opensAtLogin` | null | null |
| `onSystem` | `visibilitychange` and focus | the window |
| `browse`, `onBrowser` | through the engine, with the live picture | the same |
| `panel`, `onPanel` | no panels | no panels |
| `restartEngine`, `startFresh` | not offered; answer `only-there` | the same |

# 5. Small screens and fingers

## Which layout

Set on `<html>` by one function in `theme/layout.ts`, at the start and at each change of size. CSS and code ask these and never a width of their own.

| | When |
| --- | --- |
| `data-screen="phone"` | the window is at most **640 px** wide, or the pointer is coarse and the short side of the **screen** is at most **480 px** (a phone that is turned) |
| `data-screen="tablet"` | **641 to 1023 px** |
| `data-screen="wide"` | **1024 px** and more |
| `data-touch` | `(pointer: coarse)`, or the layout is `phone` |
| `data-turned` | `phone`, and wider than 640 px |
| `data-keyboard` | the keyboard of the screen is open: `visualViewport.height` is more than 120 px less than `innerHeight` |

- **In the app it is always `wide`, without `data-touch`**, also zoomed in and also for another Mac. So the desktop window does not change by a pixel.
- `wide` is the desktop layout. With `data-touch` it only gets the larger targets.
- The short side is that of `screen`, because the window gets lower when a keyboard opens. A tablet beside another program, narrower than 641 px, gets the phone layout.
- The rules at 1200 px (narrow sidebar) and 580 px (sidebar over the work) stay for `wide`. `phone` and `tablet` overrule them.

## Sizes

| | Desktop | `data-touch` | Phone |
| --- | --- | --- | --- |
| `--ctl` | 32 | 44 | 44 |
| `--row` | 32 | 48 | 48 |
| Text, small, code | 14, 12.5, 12.5 | the same | 16, 14, 13 |
| Title, head | 20, 15 | the same | 22, 17 |
| Input text | 14 | 16 | 16 |

- These are least sizes: the engine of the look takes the larger of its own and these, so “Compact” stays 44 px on a touch screen. Input text under 16 px makes Safari zoom in.
- **Every target is at least 44 × 44 px.** Two may look smaller: a switch, which takes touch 9 px around it, and the numbers of lines in a diff, which have another way (below).
- **Nothing waits for a pointer.** What appears on hover is always there: the ⋯ of a row, “Go back to before this message”, the × of the open tab. Tips come with a long press, and nothing is only in a tip.
- `touch-action: manipulation` on buttons. A list or dialog that ends does not move the page behind it (`overscroll-behavior: contain`), and pulling down does not load the page again.

## A phone

**One thing at a time:** a list, or a tab, over the whole screen. The other is `inert` and hidden.

**The bar at the bottom** (`#nav`, “Main”, 60 px and the safe area) has five places that never change:

| | Does | Name for a screen reader |
| --- | --- | --- |
| Inbox | the list, with its number | “Inbox, 2 waiting for you” |
| Chats | the list | “Chats” |
| Find | the palette | “Find” |
| Tabs | the sheet of open tabs, with their number | “Tabs, 5 open” |
| More | the sheet with the other categories in the order of the rail, then “Open”: Terminal, Browser and the rest of `+` | “More” |

The list that you see has `aria-current="page"`, a filled icon, a rounded shape behind it and bolder text. When the list belongs to More, More has it. A second tap on it goes to the top of the list. *Doubt: five words of one size are found without looking; a menu button at the top is the hardest place for a thumb.*

**The top bar of a tab** (56 px): “Back to Chats” (the name of the list it came from), the title as `h1` with under it “garden-planner on Studio Mac”, and “More for this tab”, with what the tab and its strip offer: rename, changes, close this tab. Above a list stands only the name of the Mac.

**Back** of the browser or the system closes what is on top, one at a time: a menu or dialog, then the tab, and then the page. So opening each of them adds one step to the history, and closing it in another way takes that step out. The page never asks whether you want to leave.

| Part | On a phone |
| --- | --- |
| Rail, sidebar, tab strip, dividers, pane keys | not there. Commands about panes are not in Find either |
| Panes | one. What opens “beside” comes on top, and Back goes to where you were |
| New chat | a filled button at the bottom right of the list of chats, where the thumb is |
| Open tabs | a sheet: tap one to go there, × closes it (“Close Terminal”). None: “No open tabs.” |
| Menus | a sheet from below with the title of what it is about, rows of 48 px, and Cancel at the bottom. At most 82% of the height, then it scrolls. A tap beside it closes it |
| Dialogs | a sheet from below, at most 90% high, with its two buttons side by side over the width. The folder dialog is always 90% high, so that it does not jump |
| Find, and the rights of a project | the whole screen, with Cancel beside the field |
| Snack | under the top bar, over the width, 7 seconds; it covers no button at the bottom |
| Settings | the list of pages is the list; a page is a tab. Labels stand above their fields |
| Board | one column at a time, as it has now under 560 px. Moving a card goes with its ⋯, “Move to” |
| Git | the list of changes, a diff as a tab; the commit field at the bottom, above the bar |
| Tables and wide code in a chat | scroll by themselves in their own box, never the page |

**Turned** (`data-turned`): the bar stands at the left, 64 px wide, with the same five. The top bar is 44 px and leaves out its second line. Lists and text keep 720 px at most.

**Safe areas:** `viewport-fit=cover`. The top bar, the bar at the bottom or left, sheets and full screens add `env(safe-area-inset-…)`. The height is `100dvh`.

## The chat

**The reply box** has the text over the whole width, and under it the row with files, mode, model and Send. **The mode always shows**, also at 320 px. There the model becomes its icon (“Model: Opus 5.6”), and only below 215 px for the row the mode too, with its name for a screen reader. The text grows to 30% of the chat, then scrolls.

**The keyboard**

- While it is open the bar at the bottom is gone, and the page ends above the keyboard: `--keyboard` is `innerHeight − visualViewport.height − visualViewport.offsetTop`, never less than 0. Set it to 0 on `focusout` too, because iOS 26 can keep an old `offsetTop`. Chrome does this by itself with `interactive-widget=resizes-content`; `--keyboard` is then 0.
- Where you were reading stays: with the end in view the chat stays at its end, and else the text does not move.
- **Enter makes a new line** while the keyboard of the screen is open, and Send sends. With a real keyboard Enter sends. After sending the keyboard goes away, so that you see the answer.
- **No text field gets the focus by itself** on a touch screen, also not in a new chat, in Find or in a dialog. The title gets it. Except when the tap itself was about writing: Find, Rename, “Say something”, “No, but…”.
- Names of branches, paths and code fields have `autocapitalize="none"`, `autocorrect="off"` and `spellcheck="false"`.

**A question of an agent** is the line above the reply box, as now. It opens to at most 78% of the chat, and what it is about scrolls in it while the answers stay in view. The answers are one row over the width: “Don’t allow”, **“Allow once”**, and “More answers” (44 px), in the order of the DOM as it is. All wider answers, such as “Always allow” and “Allow, and switch this chat to Auto”, are only in that sheet, each with its sentence. *So a thumb that slips allows one thing at most.* Turned, the answers stay at the bottom of the card.

**A result:** “Throw away”, “Accept into main” and “Accept into a new branch” stand under each other over the width, in the order that they have now, so the usual one is the lowest. The arrow for other ways stands at its right and opens a sheet. The line “Ready to accept” above the reply box leads to it, as in `chat-in-reach.md`.

## A diff

- Always unified, and lines wrap. The two-column view is not offered on a phone.
- The name of a file stays at the top while you scroll through it, and folds it.
- **A tap on a line chooses it,** and a bar comes at the bottom: “Line 14”, “Line before”, “Next line”, “Say something”, “Choose no line”. A chosen line has a bar at its left and another background. “Say something” opens the field that the number of the line opens on the desktop. *A number of a line is too small for a finger, and larger numbers would take the room of the code.*
- Selecting text goes with a long press, as everywhere.

## The terminal

- **A row of keys** above the keyboard, or above the bar when that is closed: Esc, Tab, Ctrl, Ctrl C, ↑, ↓, ←, →, |, /, -, ~, Paste. 44 px each; the row scrolls sideways. It is a toolbar, “Keys for the terminal”; the arrows are called Up, Down, Left and Right.
- **Ctrl** holds for the next key, and a second tap within 400 ms keeps it until you tap it again. `aria-pressed`, a line under it, and “Ctrl, held” when it stays. The keys do not take the focus from the terminal, so the keyboard stays open. Holding an arrow repeats it.
- A tap in the terminal opens the keyboard, one finger scrolls.
- “More for this tab”: Larger text, Smaller text (9 to 20 px, kept on this device), Show the text to copy, Close this tab. “Show the text to copy” shows the last 1,000 lines as plain text in a dialog, where the device can select. *Selecting with a finger in a terminal that moves does not work well anywhere.*
- **The size** follows the device that typed last. Others see it as it is, scrolling sideways, with the line “Shown at the size of Studio Mac. Type here to use yours.”
- Paste asks the device for its text. Refused: “This browser does not let Puffin paste. Hold your finger on the terminal, and choose Paste.”

## A tablet

- The rail and title bar as on the desktop, with buttons of 48 × 44 px.
- **The sidebar lies over the work,** 320 px wide with a shadow, and closes after you open something, with Escape, and with a tap beside it. The work keeps its width. It begins closed. Its button in the rail has `aria-expanded`.
- **Up to two panes,** side by side at 641 px or more when both get 300 px, else below each other. The line between them takes touch over 44 px and shows a grip.
- A tab is dragged after a long press of 400 ms. The menu of a tab has the same: “To the right”, “Below”, “To the other pane”.
- Menus and dialogs as on the desktop.
- With a keyboard on it, all keys work, also the pane keys.

# 6. Keyboard and screen reader

- **Order on a phone:** the top bar (Back, title, More), the line of the connection, the content, and `#nav` last. On a tablet and wider it is as now, and F6 goes around the same parts.
- `#nav` is a `<nav aria-label="Main">` with buttons. Find, Tabs and More have `aria-haspopup="dialog"`.
- **Going to a tab or list** puts the focus on its title (`tabindex="-1"`, without a ring: it is no control). **Going back** puts it on the row that you came from.
- A sheet is `role="menu"` with its title as name. The focus begins at the chosen row, or the first. Arrows, Escape and Tab work as in the menus now, and closing brings the focus back. In the sheet of tabs, × is a `menuitem` of its own after its tab.
- A dialog that asks has the focus on the button that changes nothing.
- **What is said by itself,** once each: the connection is gone or back, a device was added, a code is over, a file arrived or did not. Never the percentage and never the time that a code has left.
- With `prefers-reduced-motion` sheets are there at once.
- Text to 200% keeps everything in reach: at 320 px the rows of answers wrap, and nothing scrolls sideways but code, tables, the terminal and its keys.

# 7. When it is right

`prototype-remote/shoot.mjs` looks at each screen at 320 × 568, 390 × 760, 844 × 390, 820 × 1100 and 1180 × 800 with touch, and 1280 × 800 without: nothing outside the screen, no target under 44 px, a name on each button. In the app also:

1. A screenshot of the app at 1280 × 800 and 720 × 480 is the same as before, in both modes, apart from the page Remote.
2. From nothing to a chat on a phone in four steps: switch, Add a device, scan, Connect.
3. Removing a device that is in use shows “This device was removed” within 2 seconds, and its storage is empty.
4. Network off, write a message, network on: it is in the chat once. An approval cannot be pressed meanwhile.
5. With the keyboard open on an iPhone, the reply box and Send show above it, in both directions of the phone.
6. Back in the browser closes a sheet, a tab and then the page, in that order.
7. At 320 px the mode shows, and “Allow once” is on screen without scrolling for a command of 20 lines.
8. VoiceOver on an iPhone gets from the Inbox to an answer and back, and hears the name of the Mac on the way.
9. No text on another device says “this Mac” or “this computer” about the Mac. A test can look for both in the page.

**Not tried yet:** the sketch ran in Chromium only, with touch imitated. The keyboard, the safe areas and VoiceOver need a real iPhone, and TalkBack a real Android phone.

# Doubts, and what was chosen

- **A QR code that gives full access.** It works once, for 5 minutes and only while the dialog is open, and the dialog says what it gives, in bold.
- **No list of what a device may do.** Decided by the user. That is why the sentence stands in three places: at the switch, in the dialog and on the device.
- **The name before pairing is that of the address.** The Mac says nothing about itself to a device that it does not know.
- **Tabs are not shared between devices.** Two people, or a phone and a Mac, would close each other's.
- **Puffin does not keep the Mac awake.** It says that a sleeping Mac cannot be reached. Changing how a Mac sleeps is for its user.
- **No installed web app with a copy of itself.** Adding it to the Home Screen works, with name and icon; it opens without the bars of the browser, and needs the Mac for everything.
