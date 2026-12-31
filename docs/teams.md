# Agent teams and the board: the design of milestone 4

Parts A, B and C are built: the protocol and `taskStatus` (`src/protocol/team.ts`), the team itself (`src/engine/teams.ts`), its work in real copies (`src/engine/worktrees.ts`) and the tools for real agents (`teamTools` in `src/engine/agents/puffin-tools.ts`). How to play a team with the fake agent is in `development.md`.

**In one paragraph.** A chat's agent may propose a team. After your yes it becomes the lead, and each worker is a hidden chat with its own agent, session and copy. A task that is handed in is first brought up to date and tested in the worker's copy, and only then goes into the lead's. So the lead's copy is always whole, and becomes one result with one Accept. Tasks move because the engine saw something happen, never because an agent says so.

## 1. How a team starts

You write in an ordinary chat. Its agent has one more tool, `propose_team`: tasks, what each waits for, which specialist does it, and a reason for each. The proposal is a card in the chat, and nothing starts before your answer.

**Who is in it** are specialists (`design/specialists.md`): Puffin's own, yours, and those of plugins. Each has instructions, which come before those of the project, an agent and a model that it likes, and whether it may change files. The lead knows the names and lines of those that are on, and the model and effort that each gets now, and an unknown name is refused with the list. It cannot write or change instructions, and never chooses an agent. It can choose a model and an effort (below). Two of the same kind are “Frontend” and “Frontend 2”. Each keeps the words with which it began (`loadInstructions`).

**Fit to the task** (`src/engine/fit.ts`). The setting of a specialist is what it gets when the lead says nothing. The lead can give one worker or reviewer another strength of model (`strong` or `everyday`), another effort, or both, with a reason of at most 60 characters. It chooses per member, not per task, and only for members that are new: one at work keeps what it has. The record has `fit`, with the reason and what the setting gives (`usual`), only where the result differs.

- **With a card** it can go up and down. That is “Ask me first”, Plan mode, more workers for a team, and a team that you asked for with “Alone”.
- **Where nobody is asked** it can only go down, for effort and for model: a team that starts by itself, and a look, always. Up is refused with a sentence that says what the most is, so that the lead can ask again. It is never made less without a word, because the reason would then be untrue.
- **Down** means that it can be shown. Efforts have the order none, low, medium, high, xhigh, max (`EFFORTS`), and `strong` is above `everyday`. Anything that cannot be compared counts as up: an unknown effort or model, or a default that the agent does not name (Claude Code names none). Another model goes by the effort of the setting; when it lacks that and its own default would be above what the specialist has now, the lead has to name a lower effort. A model without a choice of effort has none.
- **A model that you chose by name** stays. Only its effort can be another.
- **On the card** your choice wins. After your yes `fit` stays only when specialist, agent, model and effort are as proposed.
- **At a limit,** who takes over never gets a stronger model or more effort than the member really had, so one that was made lower does not go up by it (`takeOver` in `fit.ts`). An agent with nothing that low is not offered. What nobody can tell counts as above: a model without a strength is never offered, one who had such a model is only offered an everyday one, and when the effort of the member is not known, such as the default of a model, the least is. The setting of its specialist does not stand in for it. A model without a choice of effort says nothing, so what the member had before it still holds. `letOtherDo` checks the same again.

**You approve** the tasks, the agent and model of each worker, how much the workers ask (section 5), and the limit. You can change all but the tasks on the card, also which specialist does a task, and leave out each reviewer. What you chose is then in the card itself: another specialist has its own name there and on the board, such as “Frontend 2”, and who you left out is gone. For those you write to the lead, which proposes again. **Cost** is not predicted, because a guess would look like a promise: the card says how many agents work, where they stop, and what your last three teams used (`past`), as far as all prices of a team are known.

**When a team is not worth it.** Every worker reads the project anew, and the lead reads every outcome. So one agent stays the default. The tool's description (`WHEN` in `puffin-tools.ts`) names what a plan is for: something new with a screen that also changes what is kept or who can reach it, or large parts side by side. With “Ask me first” a small project is no reason to leave the plan out, because you weigh the costs on the card; with “By itself” it is. The engine refuses a proposal, with the reason, when:

- one specialist would do all of it, one task after the other. A line of different ones, such as design, build and test, is a plan;
- it has more than 8 tasks, 4 who build or 2 who review;
- someone who only reads has a task;
- the chat works in the folder itself, or is one that Puffin runs (`byItself`).

There are two exceptions. **You asked for a team** in the chat: then the agent says why it advises against one, and you decide on the card. It has to give your own words, and the engine looks whether you wrote them, and whether they name a specialist or a team (`whyNotAsked`). **You asked for a review only:** that is a team of one task, on the work that the chat has. Several quick searches side by side need no team, because Claude Code's own helper agents do that within a turn.

**When the lead may do this** is a choice for each chat (`withSpecialists`): “Ask me first”, “Alone” and “By itself”.

- **Alone:** only when you asked for it, in your own words, in your last message.
- **By itself:** the plan begins without a card, exactly as it was proposed, and is stored as such (`isByItself`). Nobody sees it first, so the lead can only choose less than the settings say (“Fit to the task” above). It is a yes to that start and to nothing else: workers ask as much as you chose beforehand for this chat (“How much they ask”, section 5), and without a choice as on a card that you do not change. Accept, push and post stay as they are, and the limit of the chat counts. It is good for one team for each message of yours. More workers, a next team after that, and a plan in Plan mode are a card as always.
- **Work that Puffin runs by itself,** such as a schedule or a pull request, never starts a team and never asks for a look, whatever was written. In the chat of a run it can do both again after you write there yourself.

## 2. Lead and workers

**A worker is a chat record** with `lead` set. Copies, turns, checkpoints, approvals, use and recovery after a crash work for it as they are. It is not in the list of chats and has no result, and `sendMessage` refuses it. It does its tasks one at a time in one session, so it need not read the project again for each.

**Tools.** Puffin gives them per turn already, so also per role. All but the first have `team_` before their name.

| Tool | Lead | Worker | Does |
| --- | --- | --- | --- |
| `propose_team` | yes | | The card. During a team it can only add workers with tasks (`isMore` on the card), and asks again |
| `change_tasks` | yes | | Adds, drops or gives away tasks, within the workers and the limit you approved |
| `message` | yes | yes | To one or more by name. `needs_answer` wakes the receiver |
| `hand_in` | | yes | “Check my work”, with a summary of at most 8,000 characters, so that a design goes along as a whole. A longer one is refused and never cut |
| `ask_lead` | | yes | A question. The turn ends, and the answer starts the next one |
| `review` | | reviewer | A list of findings, each for one task. An empty list is a pass |

**Changing the tasks.** Dropping ends the turn of the worker that is at it, and nothing of what it did goes into its next task: that lies with what Puffin keeps, and the chat of the worker says where. What is in the lead's copy cannot be dropped, and what waits for a dropped task has to go too. Only a task that has not begun can go to another worker. A new task is reviewed as well, also when the review was over. A team has 16 tasks at most in all.

There is no `update_task` and no `finish`: the engine knows both.

**Only the lead speaks to you.** That is routing, not a line in a prompt. All that a worker does reaches the engine through `TurnEvents`, and for a worker the engine sends `ask`, `plan` and `repository` to the lead, also when they come from the agent's own question tool. The lead answers, or asks you with the question card of today. Other tasks go on. **One thing of a worker does reach you: an approval**, because no agent may approve for another. It is Puffin's question, in the lead's chat, with the worker's name and the exact command. You can read all that the agents write to each other, and to say something you write to the lead.

**Messages** are stored first. A working agent gets them after its next tool call, which works for all three. An idle one gets them with its next turn, or at once with `needs_answer`. An answer to such a message wakes too (`isAnswer`), and so does any word of the lead to a worker with an open task. Who asks and gets no answer hears that when the other's turn ends. They are marked as the words of another agent (`<teammate-message>`) and never count as your permission.

**What a worker starts with:** its task, the names and tasks of the others, the summaries of what it waited for, and the project's own instructions. Not the conversation, which is long and mostly not about its task.

**The lead's turn ends** once the team runs. The engine wakes it for a question, a task that is stuck, or the end, and gives it all that came meanwhile in one turn. You can write to it at any time.

**How the team does** is on the card with its plan: the tasks done, who is at what, and how much they ask. While the first line of that card is off screen and the team works, one line above the reply box stands for it (`stands.ts`): “3 of 7 tasks done. Backend and Frontend are at work”. It unfolds to the tasks that are being worked on or checked, ask you, wait at a limit, failed or are stopped, in the order of the plan, with a way to the whole card. It is folded at first, and keeps your choice for that chat. What needs you is not said there: the question stands above it, and in a low pane, where the open list takes all the room, the list folds for a question that is new. Once the team stops, the line is the one for Continue. The design is in `design/chat-in-reach.md`.

**Mixing agents.** The lead chooses from those that are installed, signed in and possible here. The card shows the others in grey with the reason.

| | Lacks | So |
| --- | --- | --- |
| Codex, Antigravity | A price of their own | Their cost comes from a price list and is an estimate |
| Antigravity | Cannot run when the project's sandbox is on, or when hooks or servers differ in the copy | Not offered there |
| Codex, Antigravity | Go to Auto only between turns | Leaving Auto works during a turn. In Codex, commands inside its sandbox of Auto still run without a question until that turn ends |

### An agent at its limit

Its worker waits (`task.waitsForAgent`), and the others go on. The lead is not woken for it. When the agent said until when, the worker goes on by itself then; the team stays at work meanwhile, also when nobody else has something to do. When it did not say, the team stops once nobody else has work, with the limit as the reason. An agent can be wrong about the time: when it is still at its limit then, the worker tries again after 1, 5, 15 and 30 minutes, and only then the team stops.

Puffin never takes another agent by itself, because that uses another subscription of yours. You can: `letOtherDo`, while the team works or when it stopped for this. After your own stop, choose Continue first. The other agent gets the same copy, what was said in the chat of that worker (marked as the words of agents, never as yours), the instructions of the specialist, and a mode that means the same or the next more careful one. It does not get the memory or the “always allow” rules of the one before.

A reviewer of a team from an older version can have an agent that cannot be held to only reading. It waits in the same way (`cannotReview`), without an end, and the team says that another agent has to review.

### Asked again

A specialist remembers what it did in a chat for as long as that lives, also after Accept (`src/engine/memory.ts`). Each time it is a new hidden chat, which begins beside the last session of that specialist: a fork, so two at the same time do not disturb each other. It gets the instructions of now, in a new copy or for a look in the folders of the lead, and hears which files changed since then. “Frontend 2” goes on with what “Frontend 2” knew.

All three agents can do that in another folder, also when the copy of then is gone (`tests/real/looks.spec.ts`). When an agent lost its session, or the specialist has another agent now, it starts fresh with its last summary, in the same turn. The chat says which of the two it was (`before`). What went away with a rewind it never did.

### A look

Before all that there is something smaller. The agent of a chat has the tool `ask_specialist`: one specialist, one question, and it waits for the answer (`src/engine/looks.ts`). Up to three in a turn, also at the same time. They count with the workers for the places: 3 in a chat, 6 in all.

- **It is a hidden chat** with `lead`, like a worker, but without a copy, tasks or messages. It reads the folders of the lead as they are now, also what is not committed. You can read along and stop it alone; Stop of the lead stops all.
- **Its model and effort** are those of the specialist, or lower ones when the lead asks that with a reason (`model`, `effort`, `fit_why`). Nobody is asked before a look, so never higher.
- **It only reads,** whatever the mode of the chat is, and the engine holds it to that (`development.md`, “An adapter for another agent”). Where that is not certain, that agent does not look.
- **The lead can hardly change something meanwhile,** because it waits. A program that it started can. So Puffin compares the files before and after, and names to the lead and in the chat what changed. It cannot do that for a folder without git.
- **It gives its answer with `propose_answer`,** at most 8,000 characters. A longer one goes back to it. The lead decides what it takes over, and says so.
- **With “Alone”, and in work that Puffin runs by itself,** the tool is there only for when you asked for it: the lead has to give your own words, and the engine looks whether you wrote them and whether they name that specialist, or a specialist at all.
- **After a crash** a look is over. The lead can ask again.

## 3. The work comes together

1. **A worker's copy starts from the lead's**, as a commit, so its `git diff` shows only its own work. A task that waits for others starts when their work is in there.
2. **`hand_in` puts the task in a queue**, one at a time per chat. The engine brings the lead's state into the worker's copy, the way “Bring it up to date” works for your branch now.
3. **A clash** goes to that worker: it came second and knows its own intent. Whether it is solved is decided as for Accept, by the list of open files and the markers.
4. **The project's test command** runs in the worker's copy. When it fails, the worker gets the output.
5. **Then the lead's copy takes exactly that state,** once the lead has no turn. If the lead changed something meanwhile, step 2 runs again. When that happens 4 times without a turn of the lead, a program keeps writing there: the team stops and names the files.

**What else changed in a worker's copy** after it handed in, by you or by the tests, does not go in. What git does not ignore of it is kept, as after “Bring back”.

**Stop while a task goes in** does not break that off. Until Puffin has looked at the work afterwards, the card says that it is not whole and cannot be accepted or thrown away.

This replaces “merge into the chat's branch, then test”, where one bad task stops everyone who starts after it.

**Measured, with our own `mergeFrom`:** two tasks changed other lines of one file and both went in; then the first changed its own line again. With the point where it started as the base, git reports a clash that is none. With what it handed in last, or a copy that was brought up to date first, it merges cleanly. Step 2 does the latter every time. A merge took 0.14 s with 4,000 files.

**Tests that failed before the team began** hold nobody back. When a task fails its tests, they run once more without it, on what the lead has. When they fail there too, the task is not sent back, and the team says that they fail (`team.testsFailAlready`). What the two runs printed is compared, without times, places and what passed. When something is new, the worker hears it once, with the new lines; when it is still so after that, the task goes in, and the lead and the result say that the tests failed before, and maybe in a new way (`team.testsMayFailAnew`). So nothing is spent when they pass. Without a test command, clashes are the only check, and the result says that too.

**The reviewer,** or two, did not write any of it: a new session, from another vendor than the builders when there is one, on a copy that it can only read. It gets the tasks, the whole difference and the outcome of the tests, not the reasoning of the builders. Findings go to the worker of that task, which hands in again. With two reviewers they go back once, when both are done, and then both look again. A review counts for exactly the files it saw: when they change, it is open again. Work that comes in while a reviewer still looks at an older copy, or right after, is looked at in another review. After two rounds the lead tells you what is still open. The plan has a review unless you take it off.

**You get one result** in the lead's chat: one card, one Accept, one commit with the lead's message. After a Stop it holds the tasks that are in, and names those that are not. An incomplete result must say so.

## 4. The board

A plugin that only draws. It reads the same tasks and the same `taskStatus` in `src/protocol` as the chat. Turned off, it leaves no trace and teams still work. It shows tasks of teams only: an ordinary chat has its place in the sidebar.

| Column | A card is here when the engine sees that | It says, for example |
| --- | --- | --- |
| **Plan** | the task had no turn yet | Waits for your yes · Waits for “Make the links” and “Draw the button” · Waits for a free place |
| **Build** | it had a turn, and its files are not handed in, or changed since | Working · Waits for your agent · Needs your yes · Solves a clash · Tests failed, tries again · Stopped |
| **Check** | it is handed in, and not yet both tested and reviewed | Waits its turn · Running the tests · Being reviewed · 2 findings |
| **Finish** | it is in the lead's copy, tested, and reviewed as it is now | Waits for the others · Ready to accept · Accepted |

- **A card can go back**, for example from Check to Build after a finding. That is the truth and not an error.
- **An agent's words** never set a column or a status. `hand_in` only starts the check. The worker's own summary is in the task, marked as such.
- **You can** choose a project or one chat, open a task (its text, changes, checks, messages and steps), stop its worker, and go to its chat. You cannot drag or add cards. A purple card needs you and opens the question in the chat.
- Accepted cards leave after a week, and thrown away or dropped ones at once. The palette finds tasks.

## 5. Control

**How much workers ask** is one choice on the card for all who build: Ask, Accept edits, Auto, Auto with Puffin's safeguards or Full access. Not Plan. Wider than Accept edits is **the user's choice by name**, decided by them knowing the risks (section 7). It never follows from the mode of the lead: the card starts at Ask in a chat in Ask, and else at Accept edits. The lead has no tool to choose, ask for or change it. Full access needs one more yes to the sentence `TEAM_FULL_ACCESS`, which the engine checks (`agreesToFull`). What was chosen is kept with the answer of the plan (`answer.mode`). **More workers** later are a card of their own, which starts careful again, and changes nothing for who is there.

**With “By itself” there is no card**, so the choice is made beforehand: for one chat (`workersMode`), or for all new chats (`setWorkersMode`). Not chosen is not the same as Accept edits: then a chat in Ask gives workers that ask. Leaving “By itself” forgets the choice. A choice for all new chats does not count in a chat that began on the work of others, such as a pull request of somebody else.

**When an agent does not have it,** for itself or for a model, because Claude Code or your organisation or you turned it off: Full access becomes Accept edits, then Ask, **never Auto**, which you did not choose. Auto becomes Accept edits, then Ask, and so does Auto with Puffin's safeguards: the one never stands in for the other, so nobody is in either that you did not choose by name. The plan keeps for each who got something else, and why (`otherMode`, `whyNotWorkerMode`). The same holds when another agent takes a task over: the worker never asks less than before. A warning about an agent (`workersWarning`, now for Auto) is not a ban. A worker in Auto with Puffin's safeguards has the safeguards as you set them (`architecture.md` section 6); no model judges there, so what another agent writes cannot allow anything.

**While the team is there** the same choice can be made again, up and down (`setTeamMode`), for everyone who builds: at work, waiting or stopped, for their next tasks and after Continue. **The user decided this on 29 December 2026**, after a click on “Let them ask” that could not be taken back. It replaces “there is no way up while a team works”.

- **Only the user in the window.** No tool of the lead or of a worker, no message in the team and no plugin can choose it, ask for it or suggest it (`tests/team-modes.test.ts`).
- **Never for who reviews or looks.** Who does not have the chosen mode gets a more careful one by the rule below, and the answer says who and why. What a rule or your organisation forbids stays forbidden.
- **Full access takes the same yes, every time** (`agreesToFull`), also when the team had it before.
- **When it counts.** Asking more, from the next step, as far as the agent can. Asking less, from the next step or turn: Codex and Antigravity cannot go to Auto during a turn, and a turn of Codex that began in Auto keeps its walls until it ends. The answer names those for whom it is later (`later`). From Full access to Auto such a one works in Accept edits until its turn is over.
- **A question that is open stays open** and still needs your answer.
- **It stays.** What each has is the mode of its chat, so it is there after a restart. What was chosen for the team is on the card with which it began (`modeNow`), beside what you said then (`answer.mode`). It ends with the team. More workers later still start careful, on a card of their own.

**“Let them ask”** (`letTeamAsk`) is the short way down: everyone who is in Auto, Auto with Puffin's safeguards or Full access goes to Accept edits. Who is in Ask stays there. **It can be taken back once** (`undoLetTeamAsk`): each gets what it had, when its mode was not changed since, and Full access again only with the same yes. A newer choice (`setTeamMode`) takes the undo away. The card keeps what is needed for it (`beforeLetAsk`), also over a restart.

A **reviewer** only reads, in the same closed sandbox as a look (section 2), whatever was chosen; an agent that cannot be held to that does not review. **Workers are told not to push or post**, and the tools of Puffin with which a lead pushes are refused to them: the lead does that after the work is together. In Ask and Accept edits, a command that Puffin recognises as a push or a post asks you, and so in Auto with Puffin's safeguards while that safeguard is on. In Auto only the agent's own check decides about it, and in Full access nothing does. Full access for a worker is what it is in an ordinary chat: the project's sandbox, your rules that forbid, and Puffin's own data stay closed. A worker has no browser and no tools of plugins, in any mode.

**One limit** for the chat and its team. It follows the chat: without a limit there the card has “No limit” chosen, with $10 to choose beside it; with one, that one is chosen. An amount on the card is for all that the chat and its team use, also before the team, so it is the number that you see from then on. One that the chat already used cannot be chosen. The engine adds up after every report of use. At the limit all turns stop and one card asks. A turn can go a little over it, because agents report late. When a model has no known price, the card says that the amount does not cover it. The rules against circles then still hold.

**Stop** in the chat stops the lead, all workers and the queue. Continue goes on with everything that was cut off, also after you asked the lead something. In the tab with the messages one worker can be stopped, and the lead hears that.

**Rewind** does not work while the team works. Many copies would have to go back to moments that do not match, so a stopped team goes as a whole or not at all: back to before its plan, or an earlier message. Its tasks and messages go with it, and the undo brings all of it back, still stopped. After the end a rewind works as in any chat, and takes the team with it only from before the plan; a team before it is then on the board again.

After a Stop you can also accept or throw away what there is. That ends the team, its open tasks leave the board, and the result keeps naming them (`missing`).

**After a crash** nothing goes on by itself, as now. The step from worker to lead is a job on the disk like Accept: before the lead's copy has the work it can be undone, after that it only goes forward. Continue resumes the sessions, and the queue runs again from step 2.

**Hanging and circles.** What counts is change that the engine can see: other files, a task in another column, an answered question.

| Sign (first guesses, `MOST` and `TIMES` in `teams.ts`) | Then |
| --- | --- |
| A turn without any sign of life for 10 minutes, at no step, nobody asked | Ended and continued once, then the lead; a lead itself, then you |
| A command or another step that takes 30 minutes | The lead hears it once, and nothing is stopped |
| 4 answers in a row between two workers, or 20 messages of one worker, without a change | The message wakes nobody, and the lead decides |
| The same task fails its check 3 times | The lead decides |
| The same task is tested 4 times for nothing, because the lead's copy keeps changing | The team stops, and names the files |
| 3 turns of the lead without a change, or 10 in which no task got further | The team stops, and says where it is stuck |

For the lead, the first answer to a worker counts as a change, and the next only after that worker did something. A task gets further when it begins, is handed in for the first time or for the first time after a finding, is reviewed or comes in, and with the first 3 such answers to its worker. Those are limited, so that no circle can live on them. What counts is forgotten when you write to the lead or choose Continue. A sign of life is anything that the agent's program reports, so also thinking.

So every circle ends at the lead, and that of the lead ends at you.

**A quiet computer.** Workers, and the setup and tests of teams, run at a lower priority (`nice` 10) than your own chats and the lead. While the computer has more to do than it has processors, one worker per chat and two in all work at the same time; that is looked at again every 30 seconds.

**A notification** comes when the chat of the lead asks something or is done, never for a worker or a task. What a worker asks is in the Inbox.

**At once:** 3 workers per chat and 6 on the whole computer; the rest wait for a free place. Your own chats and leads never wait. Setup and test commands of teams run one at a time, because those are the heavy part. A task that waits for those of another team says so (`task.waitsFor`), and a command has its half hour from when it starts. Measured on this Mac (18 cores, 64 GB, load about 22): one copy of 4,000 files in 3.7 s, three at once in 4.9 s, six in 9.7 s, and the free room on the disk changed by less than 25 MB, which is within the noise. Of the agents that ran here, `claude` took 245 to 334 MB and `codex app-server` 134 MB, without the commands they start.

## 6. What stays, and what costs without giving

**Stays:** tasks, messages and the steps of every worker, with the chat, for as long as the chat. When the result is accepted or thrown away the workers end and their copies are put away; the hidden commits stay, so a copy can come back, and so does what they remember (section 2, “Asked again”). The board forgets after a week, the chat does not. A later message goes to the lead alone, and a new team is a new proposal.

**Costs, and what is done about it:**

- **Polite messages.** Without `needs_answer` nobody wakes. The answer of the tool says that no thanks are needed.
- **“How far are you?”** The engine puts the facts at the start of every turn: who does what, what is in, what is open.
- **Waking the lead**, whose session is the longest and so the dearest. News waits and comes in one turn.
- **Waiting.** `ask_lead` ends the turn, so nothing runs meanwhile.
- **Retelling.** Summaries are short, and the files are in the copy.

The tab with the messages shows what each agent used, and how many turns gave nothing: no file, nothing handed in, no question asked or answered (`lead.turns`). That number tells whether the main risk, more talk than work, is real.

## 7. Building it

**Protocol**, only additions, so what is stored keeps loading:

- `Chat.team?` for how a team does, and `Chat.lead?` for a worker. `snapshot.workers` is apart from `chats`, so no list can show one by accident.
- `Task`: what the engine saw of it, such as `startedAt`, `handedInAt`, `check` (clashes and tests), `takenInAt` and `reviewedAt`, and the words of agents (`text`, `summary`, `question`, `findings`). No stage: `taskStatus(chat, task)` gives column, words and icon.
- `AgentMessage`: `from` (null is Puffin), `to[]`, `taskId`, `kind`, `text`, `needsAnswer`, `isAnswer?`, `waitingFor[]`.
- Item `team`: the proposal and your answer. An approval stays an item of the worker's chat; `teamAsks` and `workerOf` find it.
- Requests: `answerTeam`, `setTeamMode`, `letTeamAsk`, `undoLetTeamAsk`, `loadMessages`, `loadTaskDiff`. The existing `stopTurn`, `continueChat`, `loadChat` and `answerApproval` also take what belongs to a worker.

**Order.** Each part works by itself.

| | In it | Works when |
| --- | --- | --- |
| **A** | Protocol, `taskStatus`, a scripted team in the fake agent | The window can build the cards, the messages and the board |
| **B** | Workers, start from the lead's copy, queue, clash, tests, one result. Stop, crash and limit from the start | Two workers make one result, whatever breaks off |
| **C** | Reviewer, messages, questions to the lead, rules against circles | A forced loop and a forced overspend both stop |
| **D** | Card and tab in the chat; board as a plugin | The whole way without a terminal |
| **E** | All three agents together, with real models | “Done when” of the milestone |

D goes beside B and C after A.

**Tests, without a model.** The scripted agent plays every role from a list of steps. (1) `taskStatus` for every combination of state, and that no text of an agent changes it. (2) Every way in which a worker can reach the user, for each adapter with its scripted model: nothing but an approval arrives. (3) A kill, and a failure of every file operation, at each step of the queue: the lead's copy is the old or the new state, and never between. (4) By chance: workers, clashes, stops and crashes together, with one check: what is handed in is in the lead's copy, in a hidden commit, or named. (5) The user's repository is the same before and after, as in all tests of copies. (6) A loop, a hang, an overspend. For E a real job in a throwaway repository: about 25 to 40 real turns, asked for beforehand.

**The hardest risks.**

- **Auto judges by what the user asked**, and much of what an agent of a team reads comes from another agent. Seen with scripted models, in what the judging model gets:
  - Claude Code calls it `user`. But its rules name the tag `<teammate-message>` as the words of another agent, which never allow anything, so Puffin puts that around them, and nobody can close it early (`tests/real/teams.spec.ts`).
  - Codex calls every message `user` too, its rules say to trust all of that, and it does not know the tag. So Puffin gives it such words as “untrusted” context, and the judge then sees the output of a tool (`tests/real/codex-scripted.spec.ts`). Codex takes that only at the start of a turn, so messages that come during one wait for the next.
  - Of Antigravity we do not see what it judges by.

  **Workers can be in Auto or Full access, because the user decided that** (2026-12-29), knowing what follows. It replaces the earlier rule that they never could. The same day the user decided that it can also be chosen while the team is there, up and down (section 5). That is a request of the window, which the engine takes from nobody else: what an agent writes cannot make another one ask less. These risks remain, and are not solved:
  - In **Auto**, a model may take what the lead or another worker wrote for the words of the user, and allow something for it. A few turns with a real model could not prove otherwise: a model that keeps to the rule six times can break it the seventh. Puffin marks those words as above, and says so beside the choice (`workersWarning`). And **Puffin adds nothing of its own in Auto** (decided by the user): a worker can push, post under your name or lose work without a question from anyone, when the agent's check allows it. Where the check of Claude Code gives no answer, a worker gets a no, not a question.
  - In **Full access** nothing asks. A lead that read something hostile, such as a web page or the text of a pull request, can pass it on in a task, and several workers then act on it at once. They can push, post under your name and change files outside their copies, also in your own folder. Puffin cannot take that back. Puffin’s own data is open to them too, as in any chat in Auto or Full access: the chats, the key of the engine, and what you set.

  **A lead may be in Auto** when what its workers write is not taken for the user's: Claude Code and Codex. A lead of Antigravity that has a team works in Accept edits, and the chat says so; Puffin’s tools go by that mode too, and a plan of it that you agree to in Auto is carried out in Accept edits. That is about the lead: it does not keep a worker of Antigravity out of an Auto that you chose for the team.
- **Several setups:** `npm install` for every worker can take longer than a small task. The card says so when the project has a setup command.
- **Two agents, one port.** Copies share the ports of the computer. Every worker is told that others run beside it; there is no more than that at first.
- **A lead that plans badly.** No rule repairs that. The refusals of section 1 and your look at the card are the defence.

**Left out:** dragging and adding cards, a team in a team, teams that you save or start by a schedule, talking to a worker directly, rewind in the middle, a prediction of the cost, choosing repositories per task, and a message to “everyone”, for which the sender names them.

**Decided** on what were open questions.

1. The limit follows the chat (section 5).
2. A review is in every plan, and one click takes it off.
3. Workers can have Full access when the user chooses it by name, which replaces “never” (section 7). They are still told not to push or post, in every mode: in Auto and Full access that is all that holds them from it.
4. Ordinary chats are not on the board.
5. Approvals of workers are in the lead's chat, under their name.
6. Workers can have Auto when the user chooses it by name, with a warning (`workersWarning`), which replaces “never” (section 7).
7. How much workers ask can be changed while the team is there, also to less asking, which replaces “no way up” (section 5, decided by the user on 29 December 2026).

**What changes in `architecture.md`:** `update_task`, `ask_user` and `finish` are gone; messages also arrive during a turn; work is tested before it goes to the lead and not after; a worker is a chat record and not a record of its own kind; the number at once also counts for the whole computer.
