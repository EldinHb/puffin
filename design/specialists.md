# Specialists

The wish: agents that are good at one thing, hired by the agent you talk to, without you asking each time. *"Like a designer, frontend engineer and so on."*

You still talk to one agent, the lead, and it works alone when that is best. One result, one Accept. `docs/teams.md` holds, except for section 8. The instructions are in `specialists-texts.md`, a sketch to click through in `prototype-specialists/`, pictures in `screenshots/specialists/`.

## 1. What a specialist is

A name, one line on what it is good at, instructions, whether it **may change files** or **only reads**, and its preferred agent, model and effort. No rights, no tools, no memory of other chats.

| | Good at | Files | Agent | Model, effort |
| --- | --- | --- | --- | --- |
| **Designer** | How a screen works, looks and speaks | May change | Like the chat | Strong, High |
| **Frontend** | Screens in code, with every state and the keyboard | May change | Like the chat | Everyday, Medium |
| **Backend** | Data, interfaces between parts, and what goes wrong | May change | Like the chat | Everyday, High |
| **Tester** | Finds where it breaks, and writes the test for it | May change | Like the chat | Everyday, Medium |
| **Reviewer** | Reads the finished work for mistakes | Only reads | Another than who built it | Strong, High |
| **Security** | What somebody could misuse | Only reads | Another than who built it | Strong, High |

- **Six, because each does something else with the same task.** UX and UI are one Designer: two would hand one screen back and forth at twice the cost. Copy it to have both.
- **"Strong" and "Everyday", not names,** because models change within months. Puffin knows per agent which is which, and the plan shows the real name. You can also choose one exact model.
- **Strong models design and review, everyday ones build,** because building uses the most.
- **The lead chooses who, not which model.** Otherwise your setting would mean nothing.

## 2. Where they live: Settings, Specialists

One page after New chats, built like Prompts: the choice of section 3 on top, then the list. A row has the name, the line, "Agent like the chat, strong model, High · May change files", **Edit** and a switch. Off: the lead does not know it.

**Edit** opens the form in the row: Name, Good at ("The lead chooses by this line."), Instructions, May change files, and chips for agent, model, effort and **All projects**. Buttons: **Copy**, **Reset** (one of Puffin's that you changed) or **Remove** (your own), Cancel, Save. Reset and Remove have Undo. **New specialist** opens the same form, empty.

- **Per project:** as with prompts, one can be for one project. With the same name as a general one it takes its place there. No second page.
- **From plugins:** an .md file with name, line, text, and strong or everyday. You read it whole before you add the plugin. It only reads and names no agent; to let it change files, copy it, and then it is yours. It gets no right of the plugin.

| State | Text |
| --- | --- |
| Changed | "Changed by you" |
| Its agent is not there | "Codex is not signed in. Until then: like the chat." |
| All off | "The lead has nobody to ask, so it works alone." |
| Cannot be saved | "It has no name yet." · "Say what it is good at. The lead chooses by that." · "There is a Frontend for all projects already. Choose another name, or one project." |

Limits: name 40 characters, line 120, instructions 4,000, 20 switched on. One at work keeps the text it began with.

## 3. When: "With specialists"

Whether it helps is always the lead's judgment. You choose who says yes:

- **Alone.** "One agent does everything, unless you ask for a specialist."
- **Ask me first** (default). "It asks one for a look by itself. When several should build, you see the plan first."
- **By itself.** "It also starts a team without asking. You see who works, and can stop it."

Why so:

- **The default asks,** because a team costs several times as much and a few plans show you what it does. A look costs little and changes nothing, so it never asks.
- **No "Always",** because a team for a wrong comma is only dearer.
- **"By itself" is a yes to the cost and to nothing else.** Approvals, Accept, pushing and posting stay as they are. It sets no limit: a chat has the one that you chose, and without one the team runs until it is done or you stop it.
- **In a new chat** it has a small chip of its own after the effort, so that you find it: "Specialists" with "Ask me first", otherwise "Specialists: by itself" or "Works alone". It never says only "Ask", because that is a mode. A screen reader hears the whole choice.
- **In a running chat** it is in the menu of the model. Only a choice that differs from your default is in that chip: "Opus 5.6, High, alone". No third level per project.
- **Words win:** "ask the designer", or "do this alone".
- A scheduled run and a watched pull request never start a team: nobody is there to stop it.

The lead's tool now says "usually do NOT use it". That becomes: a look when another eye sees what you would miss; a team when parts can be done side by side or need different skills in turn; otherwise do it yourself.

## 4. Three shapes

**A look.** One specialist, one question. No plan, no copy, no board: it reads the lead's copy as it is, and the pictures and files that the lead gives. In the chat it is one line:

> **Designer** looks: "Is it clear who can see the shared garden?" · Working
> **Designer** looked: 3 remarks ›

It opens to the whole answer, why it was asked, model and cost, and **Read along**. At most three in one turn. It also works in a chat in your own folder and in Plan mode. When it fails: "Designer could not finish: Claude Code is at its limit. The lead goes on without it."

**A line:** design, build, test, review. Each gets what the one before handed in. The engine refuses this now ("only costs more"). It stays refused when one specialist does all of it.

**Side by side,** as today. A plan can mix them.

## 5. The plan

One list instead of "Plan" and "Team", so that who, why and which model are in one row, under "First", "Then, side by side" and "At the end" (picture `plan-light-1440.png`):

> **Make the links** · Backend: links that nobody can guess · `Sonnet 5.6, High ▾`

- **The reason** is the lead's, at most 60 characters. The row opens to all that has to be done.
- **The chip changes who does it,** for this plan: specialist, agent, model, effort. A second task of the same one says "Frontend again". Who only reads is grey for a task that changes files, with the reason.
- **Cost:** "4 agents each read the project, so expect about 4 times the use of one. Your last three teams used $2.10 to $5.80." A factor and your own past, never a predicted amount, which would look like a promise. Without a past only the factor. Also, when true: "The price of Codex is not known, so a limit does not count it." and "Claude Code has used 84% of its 5 hours."
- **Its agent is not there:** the chip has the one that comes instead. For a review: "Codex is not signed in, so the same maker checks its own work."
- The lead can ask for Security as a second reviewer. The rest of the card stays as it is.
- **By itself:** no card but one line, "Started by itself: 4 tasks, 4 agents ›", that opens to the plan. Below it the card of the work. The stop button of the chat stops all. Nothing goes to the Inbox.

## 6. During and after

- The card, board, messages and approvals show the specialist's name and picture, always both. Two of one kind: "Frontend" and "Frontend 2".
- You read along and write to the lead, as today. In the messages, each has its line, its model and **See its instructions**.
- **Asked again:** a specialist remembers for as long as the chat lives, also after Accept. "**Frontend**, who worked here before, looks: …". To build again it gets a new copy and hears what changed. When its session is lost: "Frontend starts fresh, with its last summary."

## 7. Limits

- At once three in a chat and six in all, fewer while the Mac is busy, as now; looks count. A plan has at most four who build, two who review, eight tasks.
- **A subscription at its limit:** "Frontend · Waits until 21:22, Codex is at its limit", with **Let Claude Code do it**. The others go on. Puffin never changes the agent by itself, because that uses up your other subscription.
- **Permissions:** never wider than the lead's, at most Accept edits, never push or post. Who reviews or looks can only read, whatever its setting says.
- **Keyboard and screen reader:** rows, chips and switches in reading order; stages are headings; a chip says "Backend: Claude Code, Sonnet 5.6, High. Change". The card of the plan takes the focus itself, so a second Enter starts nothing. Below 520 px the chip goes under its row.

## 8. What changes, and what the engine gives

**In the rules of today:** `docs/brief.md` "the user approves both" (not in "By itself"). `docs/teams.md`: workers end after Accept (their copies do, their memory stays), a role is only a name, no word on cost. `docs/plugins.md`: no kind of its own for roles.

**The engine:** keeps specialists (Puffin's, changed, own, per project, of plugins) and the text each run began with · says per agent which model is strong and which everyday, or else its default · `ask_specialist` with an answer of up to 8,000 characters, as long as a design that is handed in · a specialist and a reason per task in `propose_team`, where an unknown name is refused with the list · the choice per chat, and a start without a yes stored as such · only reading held by the engine · sessions that live past Accept · use per team.

**Order,** each useful by itself: the page and looks; the plan with specialists and lines; "By itself"; asked again.

## 9. Left out

- Tools or permissions per specialist: a second system of rights beside the modes.
- Teams that you save: a prompt does it.
- A Planner (that is the lead), a Researcher (agents have helpers for that), a Writer (copy the Designer).
- Talking to a specialist directly: two would give orders in one copy.
- The lead writing new specialists: it would write its own instructions.

## 10. For the user

**Should new chats start with "Ask me first" or "By itself"?** The wish says "without asking each time", so "By itself" is what they want in the end. I recommend to begin with asking, see a few plans, and then switch: one click.
