# The browser and scheduled tasks: the design of milestone 5

Decided. **Built so far:** schedules without their screens (S1 and S2), the browser for you (W1) and for agents (W3), with tools to find out how a page works, without its tab, and what Point needs of the app and the engine (half of W4). **Measured** means tried in a hidden Electron 45.8.2 on a page of our own on localhost. Both are built-in plugins like the others (`docs/tools.md`).

# Browser

## 1. One page, two hands

**A page belongs to a chat, or to nobody.** Opened beside a chat, or by its agent, it is that chat's page, and you and the agent use the same one. A page that you open from the `+` without a chat is yours alone, and no agent sees it until you send something about it to a chat.

**You see what the agent does.** Each action is a step in the chat with the picture after it. In the page, the element is outlined just before a click, and a bar above it says “Claude is using this page” with **Take over** and **Stop**. Its tab opens beside the chat without taking the focus. When the chat is not in view, the page works on unseen.

**Taking over is simply clicking or typing in the page.** The agent's next action does not happen, and its tool says that you have the page. It gets it back with **Give back**, or with your next message. Scrolling takes nothing over. To Electron your clicks and the agent's look the same (measured), so Puffin keeps count of those that it sent itself. What you do less than two seconds after the agent did something takes the page over, but gives the page nothing that only your click gives (a download, a new tab, the mark that you signed in), because the page could have it from the agent.

**From another device** you use the same pages, as pictures. What you do there counts as your own, like a click on the Mac, and what the page asks or opens comes to the device where you clicked. How that works, and what happens when you look at both: [remote.md](remote.md), “The browser of the Mac”.

**The address bar** also says whose code this is, “Copy of “Share a garden”” or “Your folder”, by the folder of the program that listens on the port. Puffin starts no server by itself.

## 2. Point at something

Click Point, then an element. The page freezes to a picture with the element outlined, and the card asks “What should change?”. Send goes to the page's chat, or to a new one. With your words go, in a fold that you can open first:

- **what it is**: role and name, tag, selector, the start of its text and HTML, size, colour and font;
- **where**: the address without its query, and the size of the window;
- **a picture** of it with some room around. Only you see it, in the message; the agent looks at the page itself with `browser_picture`;
- **the source**: component, file and line, when known.

React 19 no longer gives a file. It gives the component's name and a place in the built script (measured), which the script's source map turns into a file and line. Puffin only names a file that exists in the copy, and none when two fit. Otherwise the agent searches by text and selector. What was typed in fields never goes along, also not in the picture; a frame is left out of it too, and Point does not work inside a frame that shows another site. The page notices nothing of Point: Chromium draws the outline and keeps the click. A page can still lie about its component and source, so these only help to search. All of this comes from the page, so the agent gets it as words of others; only what you typed is your message.

## 3. The agent's tools

The same for all three agents, through Puffin's own tools. Each answers with what changed.

| Tool | Does |
| --- | --- |
| `browser_open` | Opens an address in the chat's page |
| `browser_read` | The page as an outline of roles, names and values, each with a number to click on. At most 20,000 characters, and more on request. What is inside a frame is not in it |
| `browser_click`, `browser_type` | On such a number. Type can also press Enter or choose in a list. A click on a list that opens a menu is refused and says so: the menu is of the system, and no agent can click there |
| `browser_picture` | The visible part, or one element |
| `browser_errors`, `browser_wait` | Errors of the console and failed requests since the last look. Waits until a text is there or gone, at most 30 seconds |
| `browser_errors` with `all`, **own server only** | All messages of the console since the last look, with level, text and place, and a filter |
| `browser_requests`, **own server only** | What the page asked since the agent has it: method, address, status, kind, time and size. One in full: headers, what was sent and what was answered. Of another site only the address and how it ended |
| `browser_styles`, **own server only** | Of one element: its box and place, the computed values that are not the usual ones, and each rule with what counts and what loses, with file and line through the source map |
| `browser_script`, **own server only** | Runs JavaScript in the page, as in its console, and gives the answer or the error with its stack. At most 30 seconds and 20,000 characters |

Those for every site give no cookies, storage or value of a field for a password, a code or a card; in the agent's pictures such a field is empty. Puffin goes by what the page says that the field is for. A click does not happen when something else lies on top of the element.

**Frames.** An approved page can hold a frame of a site that you did not allow, also an invisible one over a button. So the agent never clicks or types in a frame: it hears that one is there. While its click is on its way, every frame lets clicks through to the page itself, so a page cannot slide one in at the last moment. Typing and Enter do not use the keyboard but go straight to the field, because a page can hand the keyboard to a frame. A frame of a site where you signed in stays empty while the agent has the page, unless you allowed that site with your sign-in. In the agent's pictures all frames are hidden as soon as one shows another site. An image that a page takes from such a site is not a frame, and can be in a picture.

**How a page works** is only shown on the chat's own server (below), in no mode anywhere else, and no question changes that: not on another port, a server in Docker or an outside site. The host is checked when a tool begins and again when its answer comes. When the page went to another site meanwhile, nothing of it comes back. Each message and request is kept with the site that it came from, so those of a frame of another site or port are left out. Cookies, `authorization` and what looks like a key or a password by its name or shape read “(hidden)”, in addresses, headers, bodies and messages, also in the answer of a script. That keeps out what is there by accident. It is no wall: a script can turn a value around first.

**The answers point the way**, because agents did not think of these tools by themselves. On a page of this computer, an answer says how many errors the console has and which request failed, with the tool that shows more, and once in a turn what each tool is for. That is in the words of Puffin, with only numbers of the page in it.

**What a script can reach** is what the page itself can:

- everything in the page, also what you typed there, and its storage;
- cookies that scripts may read. **All servers on `localhost` share their cookies**, whatever their port, so also those that another program of this project set. Not cookies marked `HttpOnly`. Where no question says so, the first script of a chat does, in its step;
- the network as the page: with the sandbox off anywhere, as commands can. It can send to another port of this computer, but not read the answer unless that server allows it.

It cannot reach a frame of another site or port, Puffin, files, or your sign-ins elsewhere. It is tied to the one document that was there when it began. If that is gone, it runs nowhere. Nothing that it does counts as a click of yours: no download, no new tab, no sign-in. A script that sends the page elsewhere asks as a link does.

**After the turn nothing of it goes on.** When its time is over or you stop the turn, Puffin ends what runs. When the turn is over, a page in which a script ran is loaded again, also when it is too busy to leave; then its process is ended. What you took over stays as it is, with what the script left there, until you load it again. Service workers of that server end too, with what they kept to answer in its place. Storage and cookies stay, which the page could make as well.

**A page that never stops.** Puffin asks each page for a sign of life every second. After five without an answer, not counting one that waits for you in a dialog, the bar says that the site does not respond, with *Reload* and *Stop the page*. Those, Back and a new address then end the process of the page first; what you chose before Puffin noticed happens at that moment. An agent hears it at once instead of waiting, and `browser_open` ends it too. Another page of the same site that opened it, or that it opened, can share its process and then has to be loaded again.

**What each mode allows.** The engine decides this. In Auto it decides as in Full access, and the agent's own check judges a call before it comes here. “Click” is typing too, and “once” is once per site.

| | Own server | Another site | Where you signed in |
| --- | --- | --- | --- |
| **Plan** | Only looks | Asks once, and only looks | Asks once, and only looks |
| **Ask** | Looks freely; the first click in a turn asks | Asks once; the first click in a turn asks | The same |
| **Accept edits** | Free | Asks once, then free | Asks once; the first click in a turn asks |
| **Auto, Full access** | Free | Free | **Asks once**, then free. The text of the mode says so |
| **Auto with Puffin's safeguards** | As Accept edits | As Accept edits. As Full access when you turned off the safeguard about posts | The same |
| **A team's worker** | No browser at first | No browser at first | No browser at first |
| **A scheduled run** | As its mode | As its mode; a question waits for you | The same |
| **A watch, alone** | No browser | No browser | No browser |

**How a page works, on the own server:** all modes look at messages, requests and styles freely. A script: Plan never; Ask asks for each one and shows the code; the other modes run it without a question. The step in the chat shows the code and the answer.

- **A team's worker** gets no tools of the browser, because its questions go through the chat of its lead, who can look at a page itself. As a second lock, the engine would let a worker only look at other sites, after a question, and never where you signed in.
- **Own server**: an address of this computer where the program that listens works in the chat's copy or the project's folder. Another port asks once and names the program: it can be your database. So does Docker, which hides the folder.
- **A yes** is for one site in one project, for this chat or for good. The question says when it also counts for clicking, typing and sending there. You can take it back in the project's settings. A “no” counts until the turn ends, so the agent cannot go on asking. It does not count for commands, nor the other way round.
- **A click can send something under your name.** Puffin cannot tell “Post” from “Next”, so the question says that. This is weaker than for `git push`, where each asks.

## 4. Safety

**A page is never an instruction or a permission.** Its text reaches the agent marked as words of others. No mark is certain, so what counts is what the agent can do: the table above, and the usual questions for commands and pushes.

**Sign-ins.** Each project has its own profile, apart from your own browser and from other projects (measured), kept on this computer. You sign in by hand. Puffin cannot see for certain that you did, because many sites sign you in by a redirect. So a site counts as signed in when it holds cookies and you ever clicked or typed there yourself. You can make it forget everything.

**No passkeys, for now.** Electron has no window of its own for a passkey: no sheet and no code to scan. A site that offered one led to a page that waited for ever (measured). So sites see a browser without them and offer their other ways to sign in. A page that asks anyway hears no at once, and a line above it says “Passkeys do not work in this browser. Choose another way to sign in, or open example.com in your own browser.”, with a button that does that. It names the site that the button opens, also when a frame of another site asked. That goes for frames, pop-ups and the agent's page too. Turning the feature off in Chromium only takes the names away, and the question still waited (measured), so a small script in each document answers it. The sign-in window of the browser itself (FedCM) is gone in the same way. **A security key that you plug in does not work either**: to a site it is the same thing as a passkey, so one cannot be offered without the other, and Puffin has nothing that says “touch your key” or asks for its PIN. Whether a real one answered before was not tried. What it would take: Electron can show the passkeys of the Mac (`app.configureWebAuthn`), but only in a signed Puffin and only for sites that name Puffin in a file of their own. For every site, a browser needs an entitlement that Apple gives on request (`com.apple.developer.web-browser.public-key-credential`).

**One door for all traffic.** The browser reaches the network only through a small proxy inside Puffin. Pages, scripts, WebSockets and service workers all went through it, also to localhost, and WebRTC found no way round (measured). There Puffin looks a name up itself, judges the address, and connects to that same address. A name that later means this computer is not followed there, and a page that was once far away never counts as near. Another program cannot use the door: it wants a password that only the browser gets. Chromium itself looks up no names any more: a page could have it do that, and a name can hold data, also without the question of the sandbox (measured). Only the place of a company's proxy script is still looked up; such a script cannot look up names itself, and one that the network announces by itself (WPAD) is not found.

| What | Rule |
| --- | --- |
| Private addresses (this computer, the local network, cloud metadata) | Nothing reaches anything nearer than itself: a public page neither, a page in the local network not this computer. That goes for every way out of a page, redirects and service workers too. You may open one yourself, also when a page wanted to; for an agent it is another site, and asks |
| The agent's page goes to another site, by a link, form, script or redirect | Nothing is sent there, the page stays as it was, and it asks as if the address was opened. After a yes it is opened, without what a form would have sent |
| `file:`, addresses that open another app, camera, location, notifications, clipboard, full screen, printing, USB and the like | Refused for all. For a camera and a microphone a small script in each document says no at once too: on macOS 27 Chromium never got as far as asking, and the page waited for ever (measured) |
| What a page leaves behind | A service worker, a shared worker, a last message or a report can go on without a page, also one that the project itself has. Once an agent in the sandbox had a page of a server on this computer, all of that stays as closed as the page was, for that server and any other of this computer that the page reached. It opens again when nothing can be left: you load a page while no page of an agent in the sandbox is open in the project, Puffin sees that no worker of those servers runs, and 17 minutes go by. Chromium sends reports of a page that is gone for a quarter of an hour. So a tab of the agent that stays open keeps it closed, until you close that tab or load it yourself. Its workers are removed after the turn, when the page closes and before you open one yourself. Puffin starts with no worker at all |
| New windows | None. For the agent the address opens in the same page. For you it opens in a new tab: one for each click, and without a click only after your yes. **A sign-in in a pop-up works**: after your click, the new tab and its page can talk to each other as in any browser, so it says that it is done, and closes. Such a tab is as far away and as closed as the page that opened it. While an agent uses that page, it cannot send the tab to a site that the agent may not open. A sign-in on the internet that goes back to a server on this computer asks you first, and goes on after your yes |
| Downloads, uploads | You choose the place or the file in the system's dialog. A download needs a click. It comes together in Puffin's own data folder and only goes to your place once it is whole and marked as from the web, so macOS checks a program before it runs (Electron does not do that by itself). On a disk that cannot hold the mark it is saved without, and you hear it. After a click on another device it goes to that device, without a dialog on the Mac, and so does the question for a file. The site only proposes a plain name: no folders, nothing hidden, no characters that turn the text around. For the agent both are refused, and it hears that |
| `alert`, `confirm` and “leave this page?” | Shown to you in the bar. Electron has no `prompt`. The agent hears the text; the careful answer is given |
| A wrong certificate | Refused, except for a server on this computer, after your yes and until Puffin quits |
| A site that asks for a name and password in a dialog of the browser, or for a certificate of yours | Gets none, and you hear it |
| With the project's sandbox on | The agent's pages reach an outside address only as commands may: it asks, except in Full access. **A page on this computer sends nothing to any other computer**, whether a script, the page's own code or a worker tries, because the agent can have written all of that. A site that you allowed in this chat is open to it. The agent hears once per site what did not work, and you see it above the page with a button. This lasts until you load the page again or go elsewhere, so it also holds after the turn. Other ports of this computer stay open, as they are for commands in the sandbox |
| A page has the browser connect somewhere without a request (`preconnect`) | The door waits for a request that was judged. Without one it connects nowhere and does not look up the name |

A download, a new window, an upload dialog, an `alert`, location, the clipboard and a step to `file:` were each stopped before anything appeared (measured).

**What this does not do.** With the sandbox off, commands of an agent can reach the network by themselves, for example with `curl`: these rules only protect *this* browser. Behind a company's proxy, private addresses are checked by name when this computer cannot look the name up, and only an ordinary HTTP proxy is used.

**Can other programs read your sign-ins? Yes, every program that runs under your name can.** They are in `Partitions/browser-<project>` in Puffin's data folder. Only your user can open it, so other people on this computer cannot. Tried with a page of our own: a cookie, the page's storage and its database were there as readable text. So an agent whose commands run without the sandbox can reach them too. In Auto and Full access nothing of Puffin stops that; in the other modes the guards refuse a command that names the data folder, but cannot see through every script. In the sandbox of Claude Code and Codex that folder is closed; Antigravity has no sandbox. Electron can encrypt cookies with a key in the keychain. That is a setting of the program file (`EnableCookieEncryption`), so it needs an installed Puffin, and it is off now. It would not make this a “no”: storage and databases, where many sites keep their sign-in, stay readable, and a program could still use Puffin's own program file to get at the key, because the engine needs `RunAsNode`. So the question about a site where you signed in says it: “Commands of this agent could also read this sign-in, because the sandbox is off.” *Forget everything* takes it all away. Of a project that is gone it goes by itself: each time that the engine sends its list of projects, the app deletes what the browser kept of any other, also what a crash left. Not when the list is empty or a damaged database was replaced: then a project can be missing that you still have, so nothing goes until its file `puffin-damaged-…` is gone. (Projects cannot be removed yet. With an Undo for that, the project has to stay in that list until it cannot come back.)

**Text from a page must never look like Puffin's.** For the tab: an `alert`, a question of the page or “leave this page?” stands in the page's own bar, with the name of the site above it, and never in a dialog in Puffin's style. The address bar stays in sight, and nothing of the page can cover it.

## 5. When something floats over the page

When a menu, dialog or card of Puffin would touch it, a still picture takes its place and the view hides, as in `architecture.md`. A picture is ready in 6 ms. The agent can work on meanwhile: clicks and pictures work in a hidden view (measured), and the still picture follows twice a second. If a person sees flicker, the fallback is a second transparent view for the floating parts. That is judged on a real screen, before agents get the tools.

## 6. How it is built

**Where.** The view, the door and the debugger live in Electron's main process (`src/app/browser`), the agents in the engine. The window asks the app for pages with `window.puffin.browse`, without the engine between them (`src/protocol/browser.ts`). The app follows a topic `work` and answers with a call `did`, so the protocol needs no new route, and the engine asks you *before* it asks the app to act. When Puffin has quit or crashed, the page is gone and the tool says so; it does not wait.

**For other devices** (`viewers.ts`, `far-hand.ts`) the engine passes on what they ask, over the connection of the window. The debugger gives a picture each time that something changed, also of a view that is hidden or in a window that is hidden (measured: 20 a second in each of these). The size of a hidden view does not reach its page (measured), so a device gives it one with `Emulation.setDeviceMetricsOverride`, and it is taken away before the view is shown.

**Contract**, all with permission `null`: the calls `whose` (whose code listens on a port) and `whereIs` (the file that a source map means); for the agents the calls `did`, `sites` and `forgetSite`, and the topic `work`. Take over and give back are requests to the app (`takeOver`, `giveBack`). **Protocol:** `Pointed` on a message, a picture on a step; records only have its id (`loadPicture`). **Plugin API:** tools that do more than propose, which can ask with the chat's approval card and answer with a picture. Other plugins keep only `propose_`.

**The window needs** a tab that tells where it is and when something floats, the two bars, the Point card and a page in settings. A fake browser plays all states without a native view.

# Scheduled tasks

## 7. What a schedule is

| It holds | |
| --- | --- |
| **Message, project, agent, model, effort** | As in a chat. When the model is gone, it says so and does not choose another |
| **Mode** | Accept edits at first, never what the project or the last chat had. **Full access** only after one sentence that says what can happen while nobody looks, such as a push or a post. The question for sites where you signed in stays. Another project or agent asks for that sentence again |
| **When** | On chosen days of the week at a time; every so many hours on chosen days, all day or between two times; every month on a day (or its last day, when it has no such day); or once |
| **Limit** | None at first. An amount per run, if you want |

Only you make or change one; an agent has no tool for it. **A run is an ordinary chat**, with your message, a copy from your code as it is then, one result and one Accept. Nothing is accepted by itself, and nothing is pushed by itself but in Full access. It is named after the schedule and the date, and you can write in it.

**Where you see runs.** The schedule's page lists them with the status of their chat, such as Ready to accept, Nothing changed or Failed. The list of chats shows only the last run of each schedule, and older ones that still need you or work.

**Notifications** are those of chats. “Nothing changed” is silent. A schedule that cannot start tells you once. **The mark at Schedules stays** (`needsUser`) for as long as it cannot start, and also when a run waits for you past its next time.

## 8. When it runs

**One rule covers everything.** When its time comes, a run is *due*, and takes the place of an older one that never started. A due run starts as soon as it can.

| What happens | So |
| --- | --- |
| Asleep, off, or Puffin not running at the time | Due, and starts once afterwards; the page says “Meant for 09:00”. Three missed days are one run |
| The last run still works, or waits for you | Due, and starts when that turn ends. Two never overlap. A result that you did not accept holds nothing up |
| No copy possible: a folder without git, or a repository without a commit | Refused when it is saved or turned on. When it happens later: due, with the reason and the way out. A run never works in your own folder |
| Agent missing or signed out, no trust, folder away | Due, with the reason and the way out. Starts when it is solved; an agent is looked at again every 5 minutes, and at once when you come back to the window or do something in a chat, or when Puffin hears that somebody signed in |
| The project is gone | The schedule turns itself off and says why |
| You change the time, or turn it on | Counts from now. Earlier times are not made up for |
| You turn it off, remove it or change it while it starts | Counts until the moment that its chat is made |
| It was for once, and comes back with Undo after its time | Turned off, and says “Its time has passed.” |
| Summer time | A 02:30 that does not exist runs at 03:00, when the clock is past it. When it comes twice, only the first counts |
| Another time zone, or a clock set back | 09:00 is 09:00 where you are; the engine asks the system for the zone each time. What ran for a date and time does not run again |
| Many due at once | Two scheduled runs work at a time, and who waits for you does not count; after sleep each begins 30 seconds later, when the network is back |
| A run gets a team | It lasts until the team is done and the lead has said what came of it, or the team stops. It waits for you when all who are at it do |

**Never twice.** A run has a key of its schedule and the date and time it was *meant* for, as on the wall clock. It is stored before the chat starts, and is also the message id of the first message, for which the engine already gives back the same chat instead of a second one. It looks at the clock every 15 seconds and sets no timers, so sleep needs no signal.

**A run that broke off** is not started again by itself. Its chat offers Continue, as always. **When a run asks something and nobody is there,** it waits. One notification says it, and it gets no more rights by waiting. With the sandbox off, most commands ask in Accept edits too, so the form says before: “It will probably wait for you at its first command. With the sandbox on, or in Auto, it can work on.” After saving, the form offers **Run now**, to try it while you are there. What you always allow then, or allowed in this project before, counts in every run.

## 9. What keeps it going

The engine stays when a schedule is on, also with no window and after Puffin quits (`running()` says “1 schedule is on”). It does not wake a sleeping computer, and it is not there after a restart until Puffin opens. When Puffin has quit there are no notifications, because the app shows them. The page says it in two lines:

> Runs while this computer is on and awake. If it was asleep, the task runs once afterwards.
> After a restart, open Puffin first. *Open Puffin when I log in*

With that choice on, Puffin opens without a window. Only an installed Puffin on a Mac can do that: from `npm start` the choice is not offered, and on other systems Puffin ends with its window.

**Contract.** Calls: `save`, `turn` (on or off), `runNow`, `remove`, `undoRemove`. Topics: `list` and `schedule` (with its runs). **Stored** in the plugin's own store: `schedule:<id>`, and `run:<id>:<date and time>` with its state and chat. **In the protocol:** `Chat.schedule?` (id and name), and a notice that can open a tab instead of a chat. **The window needs** list, page, form, the mark at the rail, and that notice. The fake is the real half with a clock that can be moved: the file in `PUFFIN_FAKE_CLOCK` holds how many milliseconds it is ahead. A jump counts as sleep, so jump half a minute more to start what is due.

# Both

**Tests, without models or real sites.**

- *Browser:* two servers of our own play “own” and “outside”. A hidden Electron runs every row of section 4 as an attack and counts what arrives. Each cell of the table of modes is a test, with all three agents scripted. Taking over is tried between any two actions.
- *Schedules:* a clock that the test sets. Every row of section 8, a year of days in five time zones with sleep at random (each meant time at most once, no month forgotten, never more than two at a time), and a kill at each step of a start.
- *Not provable without real models:* whether they use the tools well, and whether the models of Codex and Antigravity understand the picture. That the real programs send it to their model is tested, with a scripted one. That needs about 12 real turns, and I ask you first.

**Order.** S and W can go side by side.

| | In it | Reviewed for |
| --- | --- | --- |
| **S1** | Contract, the rule of section 8, the engine half, fake | Each time once |
| **S2** | With real agents, a kill at each step, staying alive, notices, open at login | Also once after a crash |
| **S3** | Screens (the window) | The words on what does not run |
| **W1** | Contract, fake; view, door, profile and section 4, for you alone | **Security**, before any agent |
| **W2** | Floating, on a real screen; tab and bar (the window) | Flicker |
| **W3** | Tools, modes, sites, taking over | **Security** again |
| **W4** | Point, with source | “Point at a button, ask, see it change” |

**Left out:** several pages per chat for an agent, tabs from your own browser, saved passwords, phone sizes, a schedule that starts on an event, runs that remember the last one, and waking the computer.

**Decided** on what were open questions.

1. Full access still asks once per site where you signed in, and the text of the mode says so.
2. There, the first click in each turn asks too, outside Full access and Auto. On another site the yes for the site covers clicking in Accept edits: too many questions make people say yes without reading.
3. A site counts as signed in when it has cookies and you used it by hand.
4. Agents cannot upload or download at first.
5. Full access can be chosen for a schedule, because a person chooses it for one message that they wrote. It is never the default and never carried over. A team's workers stay without it, also in a scheduled run.
6. A due run waits for the last one, instead of being skipped.
7. “Open Puffin when I log in” is offered with a schedule, and off.
8. A scheduled run may propose a team, and the card waits for you.
