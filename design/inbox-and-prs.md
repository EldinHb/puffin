# Inbox and pull requests

Design of two features, and three small ones. Click through it: open `prototype-inbox/index.html`; the dashed button goes to every state. Pictures: `screenshots/inbox/`. Texts between quotation marks are the texts of the app; `sam` stands for the GitHub name of the user, and names, numbers and times are examples. Some rare states are only in this document, not in the prototype. Where this differs from `ux.md` or `docs/brief.md`, section 6 says so.

**Goal.** Pull requests and waiting agents take no room in your head. You look at one place when it suits you, and until then nothing asks for you.

**Three rules carry the design.**
1. **One list.** What waits for you is in the Inbox and is counted there. Everywhere else shows a word about the thing you are looking at, from the same status.
2. **Puffin checks the rules, an agent can only say no.** No text in a pull request can talk its way to an approval or a merge.
3. **Two kinds of done:** what others can see, under your name, and what only you can see. They never stand in one group.

# 1. Inbox

## Where it is
The first icon in the rail (`inbox`), above Projects and chats. That stays the category Puffin opens with: the first screen is still a chat box. It is part of the core, so it cannot be turned off, and Appearance cannot hide it.

As everywhere, **the sidebar chooses and the working area shows**. There is one tab "Inbox"; choosing another row shows that in the same tab.

**The sidebar**, from the top:
- **Needs you**, in this order: agents that cannot go on without you (question, approval, plan, team, repository, limit, disagreement, a schedule that cannot start), then your finished work, then your pull requests, then those of others. Within a kind the oldest is first. Nothing moves while the focus is in the list.
- **When you have time**: questions that no agent waits for. Not counted. Gone when empty.
- **Later**, closed, with its count. Gone when empty.
- **For your information**: one row for each stretch between two summaries, such as "Since 09:00, 15 things were done", then "Yesterday", then "Older". No number, no dot, nothing to clear.

**The working area** has a bar that never moves (place in the list, previous, next, Later, Open) and below it the thing itself: what it is about, since when, the last words of the agent, and the same card as in the chat. After an answer the next one is there.

## What you can answer there
The test: *is everything you need to judge it on this screen?*

| It waits | In the Inbox | Else |
| --- | --- | --- |
| Question, plan, limit | Answer | |
| Approval, also of a worker in a team | Answer. Text that does not fit has to be scrolled to its end first, as now | |
| Disagreement, tests that fail, something sensitive | Answer, as on the card in the chat | |
| Prepared work on your pull request | "Push and answer", when all changes fit on the card: at most 100 lines | Look at the changes |
| Review of someone's pull request | Post its comments. "Approve" only when the whole change is on the card: at most 100 lines | Look at the changes |
| Ready to merge | Merge | |
| An agent answered and changed nothing | Reply. It is gone once you have seen it | |
| Schedule cannot start, signed out, agent at its limit | The way out, one button | |
| **Result to accept** | Files and tests, no Accept | Look at the changes: the chat, with its changes beside it |
| **Team, repository, pull request to open** | What it is, in short | Open the chat |

**Why no Accept here:** it would invite a yes to code nobody saw. **Why "has answered" is in the list:** agents often end with a question in plain words, and that is exactly the chat you would miss. It counts only for chats you wrote in, and not while you look at that chat.

**It clears itself.** A row is not a message but something that is so now. When you answer in the chat, when a colleague merges, or when the agent is stopped, it goes. If that happens while you have it open, the card stays and says "This is settled already." with "Next".

## Later (snooze)
`L` opens three choices: **With the next summary**, **Tomorrow** 09:00, **Next week** Monday 09:00. For something an agent waits for, the menu begins with "The agent waits until you answer". It then does not count. It comes back at its time without a notification, or sooner when it changes: another question, new commits. Undo is in the title bar.

## Thirty pull requests in an hour
Picture: `inbox-flood-light-1440.png`. The number says **3**.
- Three or more of one kind from one project are **one row and count as one**: "14 reviews to look at". It opens as a list with the agent's finding for each, and "Start with the first" goes through them. A line you have begun stays one line until one is left.
- **There is no "Approve all".**
- Reviews make no chats in the list of chats. You reach what the agent read and did from the pull request.
- Two agents review at a time; your own pull requests go first. The rest says "Waits until an agent is free".

## Notifications and summaries
- **The number at the Inbox** changes at once and silently: no movement, no colour that shouts.
- **A notification of the system** comes only for chats you wrote in, as today (one at most, no sound, only when you look elsewhere). Pull requests, scheduled runs and teams send none.
- **A summary** at 09:00 and 14:00, as one notification: **"3 things need you"** / "15 things were done without you". A click opens the Inbox at that stretch. When nothing waits and nothing was done, nothing comes. When only work was done: "Nothing needs you" / "15 things were done without you".
- If the Mac slept, one summary comes once it is awake, never two. Puffin makes it from its own records, not with a model, so it cannot make anything up.
- *Doubt:* whether chats should keep their own notification. Kept, because you are in the middle of those; it is a switch of its own.

## Keyboard

| Key | Does |
| --- | --- |
| Control B, then I | Open the Inbox from anywhere, at the first row |
| J, K, or arrows in the list | Next, previous |
| Enter | From the list into the card: to its main button when that only opens something (a result, a pull request, a schedule), else to the card itself |
| 1 to 9 | Choose that answer |
| A, D | Allow once, don't allow. Only for an approval |
| R | Write your own answer |
| L, O | Later. Open the place itself |
| Escape | Out of a text, then back to the list |

- **Letters work only in the Inbox**, never while you type, never by holding a key, and not in the first 0.4 seconds of a new card.
- **No letter** for Always allow, Approve, Push and answer, Merge and Post. Those need Enter on their button.
- **A second Enter never decides.** On an approval, a question, a plan, or a button that sends something, such as Approve, Merge or Post, Enter from the list stops at the card: nobody allows or answers what they did not read.
- Focus stays where it was, in the list or on the card. A screen reader hears "Allowed. Next: noor and the agent do not agree, 2 of 5".
- F6 and Tab work as everywhere. Settings, Keyboard lists these keys. Command K gets "Inbox" and "Pause pull requests".

## States

| State | What is there |
| --- | --- |
| First time | "Nothing waits for you" / "Questions of agents, approvals and finished work come here, from every chat. You can answer most of them here." |
| Empty | "Nothing waits for you" / "Since 09:00 agents did 15 things without you. The next summary comes at 14:00." Button: See what was done |
| The engine does not answer | The list as it was, with the bar that Puffin has for this. Buttons wait |
| No internet | Everything about chats works. What goes to GitHub says "No connection. This is not sent." and stays |
| Signed out of GitHub | One row, "Sign in to GitHub again" / "Pull requests wait until then". Never one per pull request |
| Agent at the limit of its subscription | One row, "Claude Code is at its limit" / "7 pull requests wait". "Wait until 18:00" or "Let Codex do these" |
| An agent failed | Puffin tries once more after a minute. Then one row, "The agent could not finish this", with what went wrong, "Try again" and "Leave it" |
| Paused | A line above the list, "Agents do nothing on pull requests now. You paused them at 13:24.", with "Go on" |

## Questions in view
Pictures: `asks-*.png`. An agent asks something, goes on, and the question is far up. So **what a chat asks stays right above its reply box** until it is settled. This is no second list: it is only about the chat you look at, from the same status.

**The line.** "Question: How long should old readings stay?", or "Needs you:", in the colour of what waits, when the agent cannot go on. With several: "3 open", and the first of them: those that block, then the oldest. It is there **only while the first line of the card in the chat is out of view**, so nothing shows twice.
- It holds all that an agent asks. Not finished work: that stands at the end already.
- **Open,** it has the same card, one at a time, at most about half the pane high, with "Show in the chat". What you typed in one is in the other. A click on a plan or a team goes to its card, which is too long for here. The closed line never gives an approval.
- **It starts closed,** and keeps per chat what you did. A new question changes only the count: it does not open, take the focus or change your card. *Doubt:* starting open. Closed, because an open card covers half of what you read, and the line already says the question.
- **Nothing jumps.** It grows upwards; the reply box and what you scrolled to stay. It never goes while your focus is in it.

**A question the agent does not wait for** always says what it does until you answer: "The agent goes on: 'I keep them for 30 days.'" Next to the answers is **"Fine as it is"**: one click, settled. At most three of these per chat; then the agent decides by itself or takes one back. Your answer reaches it at its next step. After its turn an answer starts it again, and the card says so; "Fine as it is" does not. The answer also stands at the end of the chat, as your message with the question above it.

| When it is overtaken | Then |
| --- | --- |
| The agent takes it back | "Not needed any more", with its reason, in its place. At each new turn it hears which are open |
| Its turn ends, you stop it, or Puffin restarts | One that blocked closes, as today. One that did not stays |
| You accept the result | It says "1 question still open. This was made with 'I keep them for 30 days.' Accept agrees with that." Settled. Throw away closes it too |
| You write something else, and one question blocks | Your words are the answer. The reply box says "Answer, or write something else" |
| The same, but an approval or several things wait | The message waits: "Waits for your answer above". Words are never a yes to an approval |
| The same, and nothing blocks | A normal message. If it answers the question, the agent takes that back |

**A question in plain words.** Puffin does not guess: agents are told to use the tool. For the rest every message has **"Keep in view"** (a pin, on hover and focus). It then stands in the same place, as "Kept:", with "Reply to this" and "Take it away", and goes when you reply there. The line shows what you selected, or else the first sentence with a question mark. It is your own note: not in the Inbox, not counted.

**In the Inbox** a question that nobody waits for stands under **"When you have time"**: not counted, no notification, same card. The list of chats says "Working · 1 question". **When the turn is over it moves to Needs you and counts**, because now nothing goes on without you. A result with an open question is one row, the question; once settled, the result takes its place.

**Keyboard, screen reader, small panes.** Control B, then Q opens it in the pane with the focus. In it 1 to 9, A and D work as in the Inbox; Escape makes it one line and goes to the reply box, and so does the last answer. It is a region "Open questions"; a new one is read once, politely. Each pane has its own line, one row at every width: only the question is cut. In a pane lower than 420 pixels an open card takes all room above the reply box.

# 2. Pull requests

## One list
The fold "Pull requests" in Git becomes **one row at the top, "Pull requests, all projects"**, which opens a tab. The tab has all of them, sorted by who has the ball: **Waits for you, An agent is at it, Waits for others**, and **Done today**, closed. You can filter by yours and of others. "Pause pull requests" and "What is allowed" are at its top.

*Why not a category in the rail:* the point is to look at them less. *Why not the fold:* it puts thirty rows between your commit box and your commits.

| Status | Words |
| --- | --- |
| Waits for you | "noor and the agent do not agree", "The agent is done, and waits for your yes", "Ready to merge", "The agent read it and has 2 comments", "The agent read it and has no comments" |
| An agent is at it | "Works on 2 comments of tom, round 1 of 3", "Fixes a failed check, round 2 of 3", "The agent reviews it now", "Waits until an agent is free", "Paused until you go on" |
| Waits for others | "Waits for a review of ravi", "Checks run now" |
| Done today | "Approved by Puffin, 13:12", "Merged by Puffin, 12:15" |

**States of the list.** First time: what agents would do and "Turn on" per project. None open: "No pull request is open." Signed out: "Nobody is signed in to GitHub. Run `gh auth login` in a terminal. Puffin goes on by itself after that, with what came in meanwhile." Offline: "No connection. This is how it was at 13:20. Puffin looks again by itself." GitHub's limit: "GitHub takes no more questions until 14:32. Nothing is lost: what waits goes on then." The last two never come to the Inbox.

## Your own
1. You accept into a new branch and open the pull request, as now. A line on that card says what follows, "After this the agent goes on with it: it prepares, and asks you", with a menu for this one.
2. **The same chat goes on.** When a review, a comment or a failed check comes in, the agent begins at once: within a minute.
3. It fixes, runs the tests and writes an answer to each comment. It may say no, with the reason.
4. **By itself:** push, answer, mark what it fixed as solved, ask for a new review. **Prepare, then ask me:** the same work, then a card with the change and the answers. Nothing is sent before your yes.
5. **Three rounds.** Each time it goes back to the others is one, for comments and checks alike. What comes in before the push joins the same round. After the third it stops and shows **the one point that is left**, with the last words of both as quotations: "Do what noor asks", "Keep it, and tell noor why", "I answer noor myself". The round goes on with your answer, not the agent of the chat, and has three new rounds.
6. Approved and green: see Merging.

- **You can write in this chat**, unlike in a watch today. During a round your message waits until it is done. That agent gets facts only (section 5), and a line above the box says so: "Watches pull request 41. The agent of this chat knows what was done there, not what others wrote." To say something about a comment, use the card or the thread.
- **Words of others are quotations:** with their author, between quotation marks, without invisible characters or ones that change direction, and cut after 1,000 characters with "Show all". They are never a title, label or button of Puffin. So a card is called "Pull request 38 of mila", with the title below it, and a tab "Pull request 38".
- **Existing comments** from before you turned it on are not touched by themselves: "Should the agent look at 3 older comments?", with "Let the agent look at them" and "Leave them"
- **Made outside Puffin?** Then the first round makes a chat for it.
- **Antigravity** cannot work closed off from the network. The chat then says "Antigravity cannot do this safely, so Claude Code goes on with it."
- **A check that also fails on `main`** is not chased: it comes to you as "A check fails without your change too."

## Of others
1. A pull request asks for your review, or is assigned to you. Or any, if you chose "All of them". Drafts wait until they are ready.
2. An agent reads it at once. **It runs no code of it**; for tests it relies on the checks.
3. Then one of these:
   - **All rules hold:** Puffin approves, or in the trial only notes that it would have.
   - **It has comments:** they wait for you, or are posted if you chose that. Puffin itself only ever *comments*. "Ask for changes" holds a colleague up, so that stays yours.
   - **Nothing found, but a rule does not hold:** it waits for you, with the rule that did not hold.
4. New commits: it looks again, at most three times. After that it says "Changed 3 times, so the agent waits for you" and waits for you.
5. **Changed after an approval by Puffin,** and no longer safe: at the front of its kind, "Changed after Puffin approved it".

## What is safe
A tab, "What Puffin may approve", per project. **All rules have to hold:**

| Yours to set | Default |
| --- | --- |
| Not more changed lines than | 100 |
| Only these kinds of files | Documentation, Texts and translations. Not Tests, Styles or Code. Ticked, tests count only in a pull request with nothing but tests, documentation and texts, because tests vouch for the rest |
| Only from these people | Those whose pull requests you approved in the last 90 days. What counts is the account that GitHub reports for each commit and for the push, never the name in a commit. A commit without an account does not count |
| Never when it changes | Empty; you add paths |
| Not more in a day than | 10 |

**Always on, shown but not to switch off:**
- The agent read all of it and found nothing. All checks passed on the last commit, and there is at least one. No draft, no open comment, nobody asked for changes.
- No workflow, hook, install script, list of packages, key, or instructions for agents.
- Nothing that hides: no link in the file system, submodule, `.gitattributes`, file in LFS, file made executable, or line with characters that are invisible or change direction. Those that a language needs are fine in translations; mixed alphabets in one word count only in code. A renamed file counts by both names.
- It goes into the default branch, and **GitHub does not merge it after an approval**, by auto-merge or a merge queue, because then an approval would be a merge.

**One exact commit is approved.** Right before, Puffin asks GitHub again. Another commit, target or anything else that is different: the agent looks again. That the default branch itself moved on does not matter. This holds for your own click on Approve too: "This changed while you looked. The agent looks again."

A project without checks says "This project has no checks, so nothing here is safe enough to approve by itself."

## The trial
- **It starts by itself** when you turn on pull requests for a project. Puffin approves nothing. It notes what it would have done and **compares that with what you did on GitHub**.
- Three numbers: would have been approved, you approved too, **you did not agree with**. Below them each pull request, with the rule that stopped it if one did.
- **Change a rule and the past changes with it**, at once.
- A miss offers its own repair: "You asked for changes in pull request 32 of tom, and these rules would have approved it. It changes docs/setup/". Button: "Never approve this folder".
- "Approve these by itself from now on" is there from the start. It becomes the main button when you compared at least 10 and there is no miss. Puffin never proposes it in the Inbox.
- **It goes back by itself.** When someone asks for changes in something Puffin approved, or it is reverted, approving stops in that project: "Puffin approved this, and ravi asked for changes. It approves nothing here until you look."

## Merging
Only your own. **Say nothing**, **Ask me when it is ready** (default), or **Merge by itself**. This is about what Puffin does or asks without being told: your own click works with each of them, as soon as GitHub allows it, and names what Puffin itself would have waited for. Always needed for Puffin itself: a person with write access approved exactly the last commit (not a bot, not the author, not your own account), all checks passed on that same commit, no comment is open, and the repository allows it for you without going around its rules. Puffin asks again right before. If it is merged already, nothing happens. Puffin uses the way of merging of the repository, and does not delete the branch.

The question has the fixed look of approvals: "Merge pull request 36 into main?" with its title as a quotation, the commit and the three facts. "Not this one" is quiet until something changes. In the tab of each of your own the merge stands near the top, with the reason when GitHub does not allow it yet. It is the strongest button only when nothing is in the way. Else it is "Merge anyway" below what is in the way, and a second question names that again. Honest limit, in the text of the choice: Puffin cannot know whether a colleague looked themselves or let an agent approve.

## Comments
In the tab of a pull request every open thread has **Reply** and **Mark as solved**; a solved one has "Open it again". The box says "Reply as sam". What you write gets no line about an agent. What an agent wrote is marked "written by the agent". When you answer a thread yourself, the agent leaves it alone. A reply that was not sent stays in the box, with "This was not sent. Try again".

## Trust
- **Before.** Settings, Pull requests begins with **"What goes out as sam without asking"**: a sentence for each thing, with the projects. If nothing: "Nothing goes out as sam without asking".
- **Turning on.** Each "By itself" asks for one yes, right below the choice, in a sentence about what others will notice.
- **After.** For your information, "Others can see this. It went out as sam": each approval, push, answer and merge, with the time, the link, and *why it was allowed*: "34 lines, only documentation, checks passed". Kept for 30 days.
- **Stop.** "Pause pull requests" is at the top of the list, on the page of what was done, and in Command K. It works at once in all projects; what is being sent is finished, and nothing that has not begun goes out. What you do by hand still works. It stays paused after a restart. After "Go on" everything is judged again by what GitHub says then.
- **Honest about when it works:** "Agents work while Puffin runs on this Mac, also with its window closed. What came in while it was off or asleep is picked up afterwards."

## Settings, Pull requests
A page of the plugin Git, gone when that is off. The first part is per repository, as trust and rules already are.

| Setting | Choices | Default |
| --- | --- | --- |
| Let agents work on pull requests | on, off | **off** |
| Your own | By itself; Prepare, then ask me; Nothing | Prepare, then ask me |
| Reviews of others | When my review is asked; All of them; Nothing | When my review is asked |
| When it has comments | Ask me first; Post them by itself | Ask me first |
| Approve what is safe | Never; Try it out first; By itself | Try it out first |
| Merge your own | Say nothing; Ask me when it is ready; Merge by itself | Ask me when it is ready |
| *All projects:* Agent for reviews | agent and model | that of new chats |
| Leave part of the subscription for you | on, off | on: agents stop with pull requests at 80% of the week |
| Last line of what agents write | text | the present line |

One pull request can differ for "Your own", in its tab. People and bots whose comments count are not a setting: Puffin asks once per project when someone new comments.

**Settings, Notifications:** For chats that you started (on), Summaries (on), At (09:00, 14:00; at most four).

## The yes that is asked, as it appears
| For | Text |
| --- | --- |
| Your own | **Let agents push and answer without asking?** In garden-planner, agents then push to the branches of your pull requests and answer comments as sam. They may say no to a comment, with the reason. After three rounds it comes to you. Never with force, and never to another branch. |
| Comments | **Post comments without asking?** In garden-planner, agents then post what they find as sam. Only as comments: asking for changes, which holds a colleague up, stays yours. |
| Approve | **Approve without asking?** In garden-planner, Puffin then approves pull requests as sam when all your rules hold. Each approval is for exactly the commit that was read. A colleague can merge it after that. Puffin checks the rules, not the agent, so no text in a pull request can talk its way in. |
| Merge | **Merge without asking?** In garden-planner, Puffin then merges your own pull requests as sam when somebody else who can write there approved exactly the last commit, all checks passed on it and no comment is open. Your own approval and that of a bot do not count. A merge can start a release, and cannot be taken back from here. |

# 3. The small ones

## Remove a project from Puffin
- **Where:** the last line of the project in Settings, Projects, and in a new menu at its name in the list of chats (with "Settings of this project"). Both run the same command, also in Command K.
- **Nothing going on:** it goes at once. Title bar: "garden-planner is removed. Its folder stays" with Undo.
- **Something going on:** a question that names it, with the focus on Cancel. *"Remove garden-planner from Puffin? Your folder and everything in it stays as it is. In Puffin this is still going on:"* then only what is so: "2 agents are at work. They stop." "'Show the lowest temperature' has work that you did not accept." "Pull requests 36, 41 and 43 are watched. That stops. On GitHub they stay as they are." "1 schedule is on. It stops." Then: "You can take this back for 14 days: add the same folder again, and its chats and their work are there." Buttons: Cancel, Stop them and remove.
- **Undo** brings chats, work, settings and rules back. Agents that were stopped stay stopped, with Continue. Schedules and pull requests are off until you turn them on: nothing should start speaking in your name because of an Undo.
- A repository that another project uses too stays there.

## Switch this chat to Auto
- **Where:** on the approval in the chat, at the left of the answers and as text, so that it is never the button you hit by habit. It is last in the order of Tab.
- **Words: "Allow, and switch this chat to Auto".** *Why longer than you asked:* the click also answers the question in front of you, and that has to be said. Afterwards the chat says "You switched this chat to Auto. The agent judges by itself what is safe, and asks about the rest."
- **Not offered:** for a push, a merge, a site or a network address (Auto asks about those too, or they are Puffin's own question); when the model has no Auto; when the agent takes a mode only between two turns; for a worker of a team; during a round on a pull request; and in the Inbox, where you see one command and not the chat.

## A key for a plugin
- **Where:** the page of the plugin, above "What it may do". The list says "Needs a key" until it is there; the plugin works without it as far as it can.
- **None:** "Key for api.weather.example" / "It needs a key of this service. You get one in your account there." A box that hides what you paste, and Save.
- **Saved:** "A key is saved" / "Since 27 Dec 2026. Last used today, 13:05." with Replace and Remove. Nobody can see it again, you neither. Remove works at once and has no Undo, because Puffin does not keep it.
- **Always:** "Puffin keeps it in the keychain of this Mac and adds it to requests to this address, and to no other. The plugin and agents never see it, and Puffin does not show it again."
- **Refused by the service:** "api.weather.example did not take this key." with Replace. The keychain is locked: "The keychain of this Mac did not open. Nothing was saved."
- **In the window with rights,** first and marked: **"With your key it can do what you can do there"** / "It can ask api.weather.example anything that your key allows, also when that costs money or changes something. Use a key that can only read, when the service has those." Then under It may: "Use your key for this site". Then "It never sees the key".
- An update that wants another address asks again and does not get the old key. The key goes with the plugin when that is removed.

# 4. Light, dark and narrow
- Only present tokens. What waits is `tertiary`, what works is `primary`, and each also says it in words. The approval, the merge and the window with rights keep their fixed look.
- **Pane below 520 pixels:** the letters in the bar go, both sides of a disagreement stand below each other, and in the list the status goes below the title. **Window below 580:** the sidebar lies over the work, as now; Enter on a row closes it.
- Long titles are cut in lists with the whole in the tip, and wrap in the working area. A number above 99 is "99+".
- Nothing new moves. The number changes without motion.

# 5. What the engine has to give

**Data**
- **One list of what waits**, computed in one place for the Inbox, the number, chats, board, list of pull requests and notifications. For each: a lasting id, kind, project, chat or pull request, since when, whether an agent waits for it, whether it can be answered here, and a version that changes when the thing does. It has to include what is no chat: schedules, sign-ins, limits of an agent.
- **Later:** id, version, until when. **Seen:** which answer you saw last in a chat.
- **A record of what was done**, kept 30 days: when, project, pull request, what, link, whether others can see it, by itself or after your yes, and the facts that allowed it, with the commit.
- **Pull requests of all projects together:** the account behind each commit and push, target branch, lines, files with their kind, both names and what they are (link, submodule, LFS, executable), checks per commit, who approved which commit and whether they can write, who asks your review, whether GitHub merges by itself or by a queue, open threads, and who has the ball.
- **For each review:** the commit it read, what it found, and the outcome of every rule. **For the trial:** that, plus what you did on GitHub, so that other rules can be tried on the past.
- **For each question:** whether the agent waits for it, what it does until then, and how it ended (answered, fine as it is, taken back and why). One that nobody waits for outlives its turn, a stop and a restart. **Per chat:** what you keep in view.
- **Settings** per repository, per pull request, and for all; the pause.
- **Keys** of plugins: only whether there is one, since when, last used.

**Events**
- What waits changed; something was done; it is time for a summary (once, also after sleep); an agent's limit was reached or is over; a sign-in is gone or back; the pause changed.
- From GitHub, within a minute: a new pull request that asks you, a review or comment, a check that ended, new commits, merged, closed, reverted.

**Actions**
- Answer everything on a card in the Inbox by the same calls as in the chat, refused when it was answered already. Put away for later and bring back.
- An agent, of every kind, can ask without waiting (always with what it does until then), take a question back, and hear at a new turn which are open. Claude Code's own tool for questions always waits, so it needs Puffin's tool beside it. The answer goes in at the next step, or starts a turn; once, also when given in two places.
- A message answers the one question that blocks. It never answers an approval.
- Reply to a thread, solve it, open it again. Approve one exact commit. Merge one exact commit. All that goes out goes once: written down before, checked after and after a restart, and stopped when it is not sure.
- Pause at once. Remove a project and bring it back for 14 days. Allow and change the mode in one step. Keep, use and forget a key: bound to one plugin and one address. The plugin names the service, Puffin fills in the address.

**It must hold**
- **The wall.** You can write in the chat, perhaps in Full access, so words of others that got into its memory could give orders there. A round works closed off, and its chat's agent gets only facts that Puffin writes: which comment, check and commit, the link, solved or not. Never prose of the round's agent, titles, names of branches, files or checks, or logs. You see those on the cards.
- **The wall is for words, not for code.** The chat's agent can read the code and commit messages that a round left, as with those of any colleague that you pull; Puffin never puts them in front of it. You see what a round changed on the card and in the pull request, and a push or post from the chat still asks as its mode says.
- Rules are checked right before sending, against what GitHub says then. When one cannot be checked, it does not hold. Nothing goes out on old facts, also not after a pause or a restart.
- A review runs nothing of the pull request and has no way to post. Pausing also holds for an engine without a window.

# 6. What changes in what is there

| Today | Becomes |
| --- | --- |
| Needs you in the list of chats | **Goes.** It is the Inbox. This replaces "Needs you stays at the top of the chats sidebar" |
| Number at Projects and chats | **Moves** to the Inbox |
| Number at Schedules | **Goes.** A schedule that cannot start is a row in the Inbox. The word in the list of schedules stays |
| Quiet chats in the list ("needs you is at the top already") | They now say "Needs you" at the end of the row |
| A message sent while a question blocks waits behind it | It is the answer to that question |
| Icon in a tab, purple card on the board, bar in a pull request | **Stay:** a word about the thing itself, from the same status |
| Notification for each chat, run and schedule | Only for chats you wrote in. The rest goes with the summary |
| Quieter mark of a plugin from outside | Stays. It cannot put rows in the Inbox: a stranger's plugin should not reach your one list |
| Fold "Pull requests" in Git | One row, and one tab for all projects |
| "Watch" on a pull request, with its form | The choice per project, and one menu per pull request. Rounds, spending limit and "the tests need .env" move there |

**The watch of the brief, item 7**

| Rule | Now | Why |
| --- | --- | --- |
| Never merging | **Changed:** only by the setting, only your own | Your wish |
| Two minutes of quiet | **Gone.** What comes before the push joins the round | Your wish; and a review comes as one anyway |
| 5 rounds, comments only | **3**, and failed checks count | Your wish |
| Stops when it disagrees | **Changed:** it says no with the reason, and stops after three rounds | Your wish. It still stops at once when a comment is unclear or asks for much more |
| A chat of its own that you cannot write in | **Changed:** the chat that made it | Your wish. Its agent gets facts only: the wall of section 5 |
| Someone who does not count: asked per pull request | **Per project** | Fewer questions |
| Never force, another branch, another pull request | Kept | |
| Comments are text, not orders; only people with write access count | Kept, and stricter: also titles, names and logs | It is what keeps a stranger from steering your agent |
| Closed off: no network, no keys, sandbox | Kept | The same |
| Says that an agent wrote it | Kept | Colleagues should know |

# 7. What to build first
Each step is useful without the next.

1. **The Inbox with what waits today**, Later and the keys; the old list, numbers and notifications change with it. With it "Allow, and switch this chat to Auto" and removing a project: both are small and touch the same places. *You know what waits, everywhere.*
2. **For your information and summaries.** From here on everything that is sent is recorded, before anything new is sent by itself. *You can stop looking.*
3. **The list of pull requests, replying and solving, Pause.** *You need GitHub less.*
4. **Your own pull requests:** the same chat, checks, three rounds, prepare or by itself. *The largest relief for your own work.*
5. **Reviews of others, ask first,** in one row. *Reviews lie ready when you look.*
6. **Rules and trial.** Approves nothing yet.
7. **Approving by itself, then merging.** Small by then, because rules, record, pause and trial are there.

Keys for plugins stand apart and can go beside any step. So do questions in view: the line for what blocks is useful alone, then questions that nobody waits for, then "Keep in view".

# 8. For you to decide
Built as recommended unless you say otherwise.

1. **Off per project until you turn it on.** Recommended: it speaks in your name and uses your subscription. The cost is one click per project.
2. **Code is never "safe" at first.** You can tick it; the trial shows what that would mean.
3. **An answer without changes counts as waiting.** If that is too much in practice, it moves to For your information.
