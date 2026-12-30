# Specialists

The wish: agents that are good at one thing, hired by the agent you talk to, without you asking each time. *"Like a designer, frontend engineer and so on."*

You still talk to one agent, and it works alone when that is best. This document calls it the lead; the screens always say "your agent", because nobody explains "lead" there. One result, one Accept. `docs/teams.md` holds, except for section 8. The instructions are in `specialists-texts.md`, a sketch to click through in `prototype-specialists/`, pictures in `screenshots/specialists/`. The sketch and the pictures are older than two things: that the lead chooses the model and effort, and that workers can have every mode.

## 1. What a specialist is

A name, one line on what it is good at, instructions, whether it **may change files** or **only reads**, and the agent, model and effort that it starts with. No rights, no tools, no memory of other chats.

| | Good at | Files | Agent | Model, effort |
| --- | --- | --- | --- | --- |
| **Designer** | How a screen works, looks and speaks | May change | Same as your chat | Strongest, High |
| **Frontend** | Screens in code, with every state and the keyboard | May change | Same as your chat | Everyday, Medium |
| **Backend** | Data, interfaces between parts, and what goes wrong | May change | Same as your chat | Everyday, High |
| **Tester** | Finds where it breaks, and writes the test for it | May change | Same as your chat | Everyday, Medium |
| **Reviewer** | Reads the finished work for mistakes | Only reads | A different one | Strongest, High |
| **Security** | What somebody could misuse | Only reads | A different one | Strongest, High |

- **Six, because each does something else with the same task.** UX and UI are one Designer: two would hand one screen back and forth at twice the cost. Copy it to have both.
- **"Strongest" and "Everyday", not names,** because models change within months. Puffin knows per agent which is which, and the plan shows the real name. You can also choose one exact model.
- **The strongest models design and review, everyday ones build,** because building uses the most.
- **The lead chooses who, and may fit the model and effort to the task,** because a small change does not need the strongest model, and one hard task needs more than the everyday one. Your setting keeps its meaning, because it is two things:
  - **The start:** without a reason to choose otherwise, that is what it gets.
  - **The most that it gets without your yes.** In a plan that you approve, the lead can go up or down, and the card says so (section 5). In a look, and in a team that starts by itself, only down: no stronger model and no higher effort.
- **One exact model that you chose stays.** The lead can then only choose the effort. The agent is never the lead's choice.

## 2. Where they live: Settings, Specialists

One page after New chats, built like Prompts: the choice of section 3 on top, then the list. A row has the name, the line, "Uses the same agent as your chat · strongest model, high effort · can change files" (or "Uses a different agent than the one that wrote the code", and "cannot change files"), **Edit** and a switch. Off: the lead does not know it.

**Edit** opens the form in the row: Name, Good at ("Your agent chooses by this line."), Instructions, May change files, and four chips, each with its label above it: Agent, Model, Effort, Available in. Buttons: **Copy**, **Reset** (one of Puffin's that you changed) or **Remove** (your own), Cancel, Save. Reset and Remove have Undo. **New specialist** opens the same form, empty.

- **Per project:** as with prompts, one can be for one project. With the same name as a general one it takes its place there. No second page.
- **From plugins:** an .md file with name, line, text, and strongest or everyday. You read it whole before you add the plugin. It only reads and names no agent; to let it change files, copy it, and then it is yours. It gets no right of the plugin.
- **What the setting means** stands in the words below the heading: "Agents that are good at one thing. Your agent brings them in when that helps, and stays the only one that speaks to you. The model and effort are where each one starts. For a task your agent can choose others, but more than this only in a plan that you approve."
- **With one exact model** the form says below the chips: "Your agent keeps to this model. For a task it can only choose another effort." The chip of the model has that line as its description, for a screen reader. With Strongest or Everyday there is no line.

| State | Text |
| --- | --- |
| Changed | "Changed by you" |
| Its agent is not there | "Codex is not signed in. Until then it uses the same agent as your chat." |
| All off | "Your agent has nobody to bring in, so it works alone." |
| Cannot be saved | "It has no name yet." · "Say what it is good at. Your agent chooses by that." · "There is a Frontend for all projects already. Choose another name, or one project." |

Limits: name 40 characters, line 120, instructions 4,000, 20 switched on. One at work keeps the text it began with.

## 3. "When may your agent bring in specialists?"

That is the heading in Settings and in both menus. In Settings the text ends with "This is how new chats start." Whether it helps is always the lead's judgment; you choose who says yes:

- **Alone.** "Your agent does everything itself. It only brings in a specialist when you ask."
- **Ask me first** (default). "A specialist may check something at any time, such as a designer who reads a screen. Before several agents start changing files, you see a plan and say yes or no."
- **By itself.** "The same, but they start without your yes. You can stop them, and you accept the result. You also choose how much they ask." In Settings also: "There is no spending limit unless you set one for the chat."

Why so:

- **The default asks,** because a team costs several times as much and a few plans show you what it does. A look costs little and changes nothing, so it never asks.
- **No "Always",** because a team for a wrong comma is only dearer.
- **"By itself" is a yes to the start and its cost.** What they may do then is a choice of its own, "How much they ask", below. Accept stays yours. It sets no limit: a chat has the one that you chose, and without one the team runs until it is done or you stop it.
- **In a new chat** it has a small chip of its own after the effort, so that you find it: "Specialists" with "Ask me first", otherwise "Specialists: by itself" or "Works alone". It never says only "Ask", because that is a mode. A screen reader hears the whole choice.
- **In a running chat** it is in the menu of the model. Only a choice that differs from your default is in that chip: "Opus 5.6, High, alone". No third level per project.
- **Words win:** "ask the designer", or "do this alone".
- A scheduled run and a watched pull request never start a team: nobody is there to stop it.

### "How much they ask", for a team that starts by itself

There is no card, so the choice stands beside "By itself", and only while that is on. It has the four ways of section 5, with the same names and words.

- **It starts at Accept edits.** One exception, as on the card: in a chat in Ask they ask too, until you choose something here. So nothing gets wider by itself.
- **In the menu of a chat,** new or running, one more row stands right below "By itself": "How much they ask: Accept edits", with the icon and the line of that mode. It opens a second menu with the four, as "More models" does. Escape goes back to the chip. One row, because the menu of a running chat is long already.
- **In Settings, Specialists** a chip stands below the text, with "How much they ask" above it and the line of the mode below it. After the line of Accept edits, while the user chose nothing: "In a chat in Ask they ask too." When the user chose Accept edits by name it counts in every chat, and the line says "Also in a chat in Ask." The words "This is how new chats start." come last and count for both.
- **The chip of a new chat** names only what is wider: "Specialists: by itself, Auto" or "Specialists: by itself, Full access", the last with the open lock and the colour of Full access. In a running chat the chip of the model does the same: "Opus 5.6, High, by itself, team: Full access", so that nobody reads it as the mode of your agent. Full access stands there also when it is your default. A screen reader always hears it whole: "When your agent may bring in specialists: By itself. How much they ask: Accept edits".
- **Full access asks for one yes** (section 5). In a chat that box stands where the messages of the reply box stand: below the box of a new chat, above that of a running one. In Settings it stands below the chip. Until the yes, what was chosen before counts, also for a message that you send meanwhile; sending closes the box.
- **It does not come back by itself.** Who chooses "Alone" or "Ask me first" and later "By itself" again is at Accept edits. This is so in a chat and in Settings.
- **While a team works,** the second menu has the heading "For the next team. The one at work is changed on its card."
- **When no agent on this computer has a mode,** it is grey, with the reason. When only some lack it, it can be chosen, and the opened plan says who got another one.
- **In Plan mode** there is a card also with "By itself", and the card has its own choice, which starts as in any chat.
- Not in the palette: nobody should get here by typing.

The lead's tool now says "usually do NOT use it". That becomes: a look when another eye sees what you would miss; a team when parts can be done side by side or need different skills in turn; otherwise do it yourself.

## 4. Three shapes

**A look** (our word; the screens say "checks"). One specialist, one question. No plan, no copy, no board: it reads the lead's copy as it is, and the pictures and files that the lead gives. In the chat it is one line:

> **Designer** is checking: "Is it clear who can see the shared garden?" · Working
> **Designer** checked this: 3 remarks ›
> **Designer** checked this: read the answer ›

It opens to the whole answer, "Why your agent asked: …", model and cost, and **Read along**, which is **See what it did** once it has ended. The pictures have their own colours; only the sign of a failure is red. At most three in one turn. It also works in a chat in your own folder and in Plan mode. When it fails: "Designer could not finish: Claude Code is at its limit. Your agent goes on without it."

**A line:** design, build, test, review. Each gets what the one before handed in. The engine refuses this now ("only costs more"). It stays refused when one specialist does all of it.

**Side by side,** as today. A plan can mix them.

## 5. The plan

One list instead of "Plan" and "Team", so that who, why and which model are in one row, under "First", "Then, side by side" and "At the end" (picture `plan-light-1440.png`):

> **Make the links** · Backend: links that nobody can guess · `Sonnet 5.6, High ▾`

- **The reason** is the lead's, at most 60 characters. The row opens to all that has to be done.
- **The chip changes who does it,** for this plan: specialist, agent, model, effort. When you put in one that is there already, it is a second one: "Frontend 2: you chose this one". That name then stands everywhere: the card, the approved plan, the board, messages and approvals. When the lead gives one specialist two tasks, the second says "Frontend again". Who only reads is grey for a task that changes files, with the reason.
- **A limit that is near** comes first, on a line of its own with a sign: "Claude Code has used 91% of its week. This team may reach the limit." From 80%.
- **Cost,** below it: "5 agents work on this, so it uses about 5 times as much as one. Your last three teams cost $2.10 to $5.80." A factor and your own past, never a predicted amount, which would look like a promise. Without a past only the factor. Also, when true: "The price of Codex is not known, so a limit does not count it."
- **Its agent is not there:** the chip has the one that comes instead. For a review: "Codex is not signed in, so an agent that built it also checks it."
- The lead can ask for Security as a second reviewer. The rest of the card stays as it is.
- **By itself:** no card but one line, "Started by itself: 4 tasks, 4 agents ›", that opens to the plan. Below it the card of the work. The stop button of the chat stops all. Nothing goes to the Inbox.

### When the lead chose the model or effort

The chip has what the lead chose. Only when that differs from the setting, a quiet line stands below the row, without a sign, because it is information and not a warning:

> **Make the links** · Backend: links that nobody can guess · `Opus 5.6, High ▾`
> Your agent chose this model: a mistake here lets strangers in. The setting gives Sonnet 5.6.

| It differs in | Line |
| --- | --- |
| Model | "Your agent chose this model: {why}. The setting gives Sonnet 5.6." |
| Effort | "Your agent chose this effort: {why}. The setting gives High." |
| Both | "Your agent chose this model and effort: {why}. The setting gives Sonnet 5.6, High." |

- **{why}** is the lead's, at most 60 characters. Puffin takes a full stop at its end away and puts its own. An effort that is not set is called "Default effort", as in the chip. When the setting names a model that is gone, the second sentence is left out.
- **Place:** below the chip, over the whole width, and after a warning such as "Codex is not signed in, so …". Who has two tasks has it once, at the first. A reviewer that you take out has none.
- **You change the chip:** the line is there only as long as the chip has exactly what the lead chose. Anything else is your choice, and needs no reason. It comes back when you choose the same again.
- **One click back:** the menu of such a chip begins with one row more. "Back to the setting", with "Sonnet 5.6, High" below it. When the chip has the setting, that row is "Back to what your agent chose", with "Opus 5.6, High" below it. It is there only for the specialist of the plan: another one that you put in starts with its own setting. When the setting cannot be chosen now, the row is not there.
- **In the plan afterwards,** approved or started by itself, the same line stands below the row in the opened plan, with "The setting gave …". It is there only when the lead's choice is what they began with and still have. The closed line does not count or name it.
- **In a look** it stands in the opened line and in its tab, right below "Worked for 12 s · Claude Code, Sonnet 5.6, Low · $0.02": "Your agent chose this model and effort: only three short texts. The setting gave Opus 5.6, High." The closed line stays as it is.
- When the lead asks for more than it may without your yes, Puffin refuses and says what the most is. The lead then asks again. It does not get the setting without a word, because its reason would not be true.

### How much they ask

The chip at the bottom left of the card. It counts for everyone who changes files. Who reviews only reads, always. When nobody changes files, as in a plan with only a review, the chip is not there.

| Name | Line in the menu, and the tip of the chip |
| --- | --- |
| **Ask** | "They ask before edits and commands, except what you always allow." |
| **Accept edits** | "Edits in their own copies go through. Most commands ask." |
| **Auto** | "Another model judges what they do, and not you. It can take what your agent writes for something that you allowed. A push or post that Puffin recognises still asks you." |
| **Full access** | "They ask nothing, also not before a push, a post or a change outside their own copies. Several can work at the same time." |

- **Not Plan:** they would change nothing.
- **It starts careful,** as before: at Ask in a chat in Ask, else at Accept edits. Auto and Full access are there only when you choose them. When the chat itself is wider, the card says why the team is not: "This chat is in Auto. The team starts in Accept edits, unless you choose otherwise below." With more workers for a team that is wider: "The team works in Full access. Who joins starts in Accept edits, unless you choose otherwise below." The line goes once you choose something else.
- **Icons and colour** are those of the modes in the reply box, in the chip and in the menu. So Full access has the open lock and its own colour, and the name stands beside it.
- **Auto asks for no extra yes,** as elsewhere. Its risk is in the line that you choose it by.
- **Full access asks for one yes,** in the box that a schedule has. It stands above the row with the buttons. The chip keeps the old mode until the yes, and "Approve and start" then starts with that old mode.

  > Everyone who changes files will do anything without asking, also push, post under your name and change files outside their own copy. Several can work at the same time. Puffin cannot take back what they do outside their copies.
  > **Use Full access** · Leave it as it is

  - When one builds: "Backend will do anything without asking, also push, post under your name and change files outside its own copy. Puffin cannot take back what it does outside its copy."
  - For a chat: "When your agent starts a team by itself in this chat, everyone who changes files will do anything …", and then the same words. In Settings "in a new chat" for "in this chat".
  - The focus goes to "Leave it as it is", so a second Enter changes nothing. Escape does the same. After either answer the focus is on the chip again. Choosing another mode closes the box.
  - The yes is for this card, or for this chat. Another specialist or agent in the plan does not ask again, because the sentence stays true. A new plan does, because it starts careful again.
- **An agent that does not have it** gets a more careful one. For Full access that is Accept edits, then Ask, never Auto: nobody chose Auto by name. For Auto it is Accept edits, then Ask. The card says who, with the reason, one sentence for all with the same one:
  - "Auto is not there for Backend, so it gets Accept edits. Claude Code does not offer Auto for this model."
  - "Full access is not there for Backend and Frontend, so they get Accept edits. Your organisation turned this off for Claude Code."
  - "… You turned this off in your Claude settings." Without a known reason: "… Codex does not have it."
- **When nobody in the plan could have it,** it is grey in the menu, with only the reason. When you change an agent after that choice, the chip keeps what you chose and the sentence above says what happens.

## 6. During and after

- **Finished is finished:** who handed in says "Done, will be reviewed at the end" and counts: "1 of 5 tasks done".
- **Wider than Accept edits can be seen all the time.** Ask and Accept edits are never named, because that is what you expect.
  - **The line of the plan** says what you chose: "You approved the plan: 5 tasks, 5 agents, Full access", or "Started by itself: 4 tasks, 4 agents, Auto". It stays, so you can see it later too. Opened, it also says who got another mode, in the words of the card.
  - **The card of the work** has a line below its progress, with the icon of the mode, for as long as the team is not done: "They work in Full access and ask nothing, also not before a push." Or "They work in Auto: another model judges what they do, and not you." When not all who build have it, their names stand there: "Backend works in Full access and asks nothing, also not before a push." There can be two such lines.
  - **How much they ask** is the first line of this part, in every mode, for as long as the team is not done, also after Stop: the words and a chip with what they have, such as "Accept edits". When they differ, the chip names each ("Auto and Accept edits") and its tip says "Not the same for all of them. Choose one for all." The chip opens the four, as on the card of the plan, with why something is not there and with the warning of Auto. It goes to all who change files, up and down (`docs/teams.md` section 5: the user decided this on 29 December 2026). Full access asks its yes on the card every time, with "Leave it as it is" focused. Lines below say who got something more careful and why, and, while those still work, for whom it only counts from the next turn.
  - **Let them ask** stands below the lines of those who are wider, with what it does: "“Let them ask” puts everyone in Auto or Full access in Accept edits. You can undo it." From the next step on, everyone who is wider works in Accept edits. The message says so ("From the next step on they work in Accept edits.") and has **Undo**. The line and the button go, and the focus goes to the card. It also works after Stop, before you choose Continue.
  - **Taking it back.** For as long as the engine can (`beforeLetAsk`), the card says what was there, such as "Before “Let them ask”, 4 agents had Full access.", with the button "Undo “Let them ask”". When one of them had Full access, both Undos ask the same yes: the one on the card below its line, the one of the message above the reply box.
  - **The mode in the reply box** says "Team: Full access", with the open lock and its colour, while a team has somebody at work in it. Otherwise it would say "Accept edits" while others ask nothing. Its menu is still that of your agent, and ends with "This is for your agent. The team works in Full access." and the row "How much the team asks", which opens the choice of the card. Its yes for Full access stands above the reply box. A screen reader hears "Mode: Accept edits. The team works in Full access". Not for Auto: the card says that.
  - **The page of a task** and what stands about one agent in the messages have it behind the status or the model: "Backend · Working · Full access".
- The card, board, messages and approvals show the specialist's name and picture, always both. Two of one kind: "Frontend" and "Frontend 2".
- You read along and write to your agent, as today; the messages call it "Your agent" too. In the messages, each has its line, its model and **See its instructions**.
- **Asked again:** a specialist remembers for as long as the chat lives, also after Accept. "**Frontend**, who worked here before, is checking: …". To build again it gets a new copy and hears what changed. When its session is lost: "Frontend starts fresh, with its last summary."

## 7. Limits

- At once three in a chat and six in all, fewer while the Mac is busy, as now; looks count. A plan has at most four who build, two who review, eight tasks.
- **A subscription at its limit:** "Frontend · Waits until 21:22, Codex is at its limit", with **Let Claude Code do it**. The others go on. Puffin never changes the agent by itself, because that uses up your other subscription.
- **Permissions:** never wider than you chose for the team, and wider than Accept edits only after you chose that by name. Your agent cannot choose it. In Ask, Accept edits and Auto a push or post that Puffin recognises asks you. In Full access nothing does. A rule that forbids something holds in every mode. Who reviews or looks can only read, whatever its setting says.
- **Keyboard and screen reader:** rows, chips and switches in reading order; stages are headings; a chip says "Backend: Claude Code, Sonnet 5.6, High. Change". The card of the plan takes the focus itself, so a second Enter starts nothing: from an empty message box, never from someone who is typing. Letters typed after it go to the message box. Below 520 px the chip goes under its row.
  - The line on what the lead chose is the description of the chip, so a screen reader hears it with the chip: "Backend: Opus 5.6, High. Change. Your agent chose this model: …". It comes after the chip in reading order.
  - The chip of the mode says "How much they ask: Full access". After a choice Puffin also says what it leads to, because that text stands elsewhere: "How much they ask: Auto. Auto is not there for Backend, so it gets Accept edits. …"
  - The box for Full access is a group with the name "Full access"; both buttons have its text as their description. "Back to the setting" is an ordinary row and not one of the choices, reached with the arrow up or Home.
  - Below 520 px the line on what the lead chose stands under the chip, as far in as the chip. The box takes the whole width, and its buttons go below each other when they do not fit. In the reply box "Team: Full access" becomes only the lock where the mode of today becomes only its icon; the tip and the name stay whole.

## 8. What changes, and what the engine gives

**In the rules of today:** `docs/brief.md` "the user approves both" (not in "By itself"). `docs/teams.md`: workers end after Accept (their copies do, their memory stays), a role is only a name, no word on cost, workers have no Auto and no Full access, the lead says nothing about models. `docs/plugins.md`: no kind of its own for roles.

**The engine:** keeps specialists (Puffin's, changed, own, per project, of plugins) and the text each run began with · says per agent which model is strong and which everyday, or else its default · `ask_specialist` with an answer of up to 8,000 characters, as long as a design that is handed in · a specialist and a reason per task in `propose_team`, where an unknown name is refused with the list · the choice per chat, and a start without a yes stored as such · only reading held by the engine · sessions that live past Accept · use per team.

For the choice of the lead: `fit` with its reason and the setting, only when they differ, and taken out of the plan when you chose something else · the lead is held to the setting where nobody is asked. A model that Puffin cannot compare counts as more.

For how much they ask: the choice per chat and for new chats, where "not chosen" differs from "Accept edits" · the mode that was chosen, kept with the answer, so that an old plan says nothing false · who got another mode in a plan, and why · a reason with each mode that an agent lacks, also when the organisation turned it off · Full access only with the sign that you read the sentence, as with a schedule · one request that brings a team down to Accept edits, at work or stopped, which can be taken back, and one that sets how much it asks, up and down.

**Order,** each useful by itself: the page and looks; the plan with specialists and lines; "By itself"; asked again.

## 9. Left out

- Tools or permissions per specialist: a second system of rights beside the modes. So also no mode per member: one choice for all who build.
- A mark on the card for a dearer model: the line says both names, and a price would be a guess.
- Teams that you save: a prompt does it.
- A Planner (that is the lead), a Researcher (agents have helpers for that), a Writer (copy the Designer).
- Talking to a specialist directly: two would give orders in one copy.
- The lead writing new specialists: it would write its own instructions.

## 10. For the user

**Should new chats start with "Ask me first" or "By itself"?** The wish says "without asking each time", so "By itself" is what they want in the end. I recommend to begin with asking, see a few plans, and then switch: one click.
