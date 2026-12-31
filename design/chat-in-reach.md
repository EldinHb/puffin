# What stays in reach in a chat

An open result, work that was stopped and a team at work stay in reach while the chat goes on. Sketch: `prototype-reach/index.html`, with the links at its top for each state and theme. Pictures: `screenshots/chat-in-reach/`. Texts between quotation marks are the texts of the app; names and numbers in them are examples.

**One rule.** *Everything stays where it was made, with its buttons, for as long as it counts. While it is not on screen, one line above the reply box stands for it.* Questions have worked like this since `Asks.tsx`. Now the work does too.

**Why above the reply box, and not top left or right.** A small window at the top lies over text, and a bar at the top pushes the text down when it comes. Above the reply box neither happens: the text keeps its place, in every width. It is also where you look when you wonder “and now?”.

**Why the card does not move to the end.** A card that jumps away from its turn moves the text of who is reading, and on every question it would go and come again.

# 1. The line

New: `Stands` in `src/ui/chat/Stands.tsx`, and `stands.ts` with the function that decides (no React, so a quick test can prove it). `ChatTab` draws it right after `Asks`, under the same conditions: the chat is loaded and not `byItself`.

**There is never more than one line about the work**, and never more than two lines in all: what the chat asks, and below it how the work stands. The first of these that is true:

| | When | Line | Buttons | A click on the text |
| --- | --- | --- | --- | --- |
| 1 | `team.state` is `working` | **3 of 7 tasks done.** Backend and Frontend are at work | | unfolds the small team view (section 4) |
| 2 | It can continue, and there is an open result | **Stopped. Ready to accept:** 4 changed files | Continue, × | goes to the result |
| 3 | It can continue | **Stopped:** Add an export of all plants to a file | Continue, × | goes to where it stopped |
| 4 | There is an open result | **Ready to accept:** 4 changed files | | goes to the result |

- **Each half needs its own place to be off screen.** In row 2 with the card on screen and the stop not, the line is that of row 3, and the other way round that of row 4.
- **Going there** is `goToAsk` as it is: it scrolls, a ring flashes, and the focus is on the card itself, so a second Enter accepts nothing. The line goes, because its card is on screen now.
- **The way back.** After such a jump “To the newest” (`.newest`) shows until the end is reached, also when nothing new came. Today it only comes with new text. This counts for a jump from the line of the questions too.

**Look.** `<section class="stands" aria-label="Work of this chat">` with a `.standline`: a button `.askline` (icon 18 px, `.t`, arrow), then the buttons beside it, never inside it. The background is `--card`. It never has the colour of “Needs you”: finished work can wait. All rules are in `prototype-reach/styles.css`, below “What goes into chat.css”; copy them. They use only tokens, so dark and Ledger need nothing more.

**The arrow** is `arrow_upward`, or `arrow_downward` when the place is below what is on screen. For that `outOfView` also keeps on which side something is. Use it for the questions too: today their arrow always points up. For the team it is `keyboard_arrow_down`, turned with `.up` while folded.

# 2. The result

**The line leads to the card and does not accept.** A yes needs what the card says: the branch and its name, clashes, tests, an Accept that is not finished, what is missing of a team, open questions. So: one click to the card, one on Accept.

**What it is about:** the last `result` with the state `open` or `partly-accepted`. Not `shown`, `replaced`, `accepted` or `thrown-away`. In Plugin Studio there is none while `isSmooth` (as in `Outcome`), because its preview stands beside the chat with the way on.

**Its words** are those of the card, from one function that both use: `dealing?.name ?? resultStatus(item).text`, then `plural(n, 'changed file')` over the repositories that are not accepted yet.

| State | Icon | Line |
| --- | --- | --- |
| Open | `check_circle` filled, `.good` | **Ready to accept:** 4 changed files |
| Tests run | `WorkingMark` | **Running the tests:** 4 changed files |
| Tests failed | `error`, `.bad` | **Tests failed:** 4 changed files |
| Clash, or its branch has newer commits | `error`, `.bad` | **Cannot be accepted yet:** 4 changed files |
| Accept is not finished | `error`, `.bad` | **Accepted in part:** 2 changed files. Or **Accept was broken off:** 4 changed files |
| Accept is busy | `WorkingMark` | **Accepting:** 4 changed files |
| The agent works, for example on your question | `difference` | **Not accepted yet:** 4 changed files |

- **While the agent works the line stays**, so you see that asking something took nothing away. The card keeps its title “The agent goes on with this” and gets, where its buttons stand otherwise, a `p.dim`: “You can accept this when the agent is done. If it changes files again, a newer result takes its place.” With a team at work: “… when the team is done. …”.
- **When the turn changed no files,** the buttons are back in the same card, and what you typed as a branch or message is still there (`typedBranches`, `messages.ts`).
- **When it did,** the older card becomes its one line, as now, and the line above the reply box is about the new one.
- **It goes** when the result is accepted or thrown away. It has no ×: throwing away is on the card, and can be undone.
- Several repositories: one line, all files counted together.

# 3. Continue

**The word stays “Continue”**, everywhere. It stands in two places at most: at the stopped turn, as now, and in the line while that is off screen.

**When it is offered:** `unfinishedTurn(chat)` of the engine gives the turn. It is gone once you choose it, choose “Leave it stopped”, rewind past it, or a later turn makes a new result. A question in between takes nothing away. While the agent works there is no button and no line of this kind; both are back after it.

- **At the turn** (`Ending`): `canContinue` is now “this is the unfinished turn” instead of “this is the last turn”. What still belongs to the last turn only: the ways on at a limit (`WaysOn`, `GoesOn`) and “Your last message is not sent yet”.
- **In the line,** `.tonal`: “Continue”, with `aria-label` “Continue with “Add an export of all plants to a file””. It calls `continueChat`, as at the turn.
- **×**, `.icon` with `close`: `aria-label` and tip “Leave it stopped”. It calls `dismissContinue`. The line goes, or becomes that of the result, and the button at the turn goes too. `showSnack`: “It stays stopped. Write to the agent if it should go on after all.” There is no Undo, because a message does the same.

**The words after “Stopped:”** are the first line of the message that began that turn, through `visible`, in a `<bdi>`, cut by the line and not by us. A turn that Continue began has the words of the turn in `turn.continues`. Without words, for example only files, the line is just **Stopped**, and the button “Continue with what was stopped”.

| How it ended | Icon | Begins with |
| --- | --- | --- |
| You or the engine stopped it | `pause_circle` | **Stopped:** (with a result: **Stopped. Ready to accept:**) |
| It failed | `error`, `.bad` | **Failed:** (**Failed. Ready to accept:**). A click on the text shows why |
| At the limit of the chat or of the agent | | No line. Their own cards say how to go on |

**After Continue** the chat goes to its end, as after sending: `ChatTab` gives `Stands` the same `toEnd` as the composer, and `Ending` uses it too. (`TurnBlock` is a `memo`, so give it a function that stays the same.) The focus goes to the reply box and a screen reader hears “It goes on”. What stands in the reply box stays there.

**When there was talk in between,** the new turn begins with a `p.dim`, icon `play_arrow`: “Goes on with “Add an export of all plants to a file”.”, cut at 80 letters, or “Goes on with what was stopped.” Not when the turn before it is the stopped one or another Continue of it: then it is plain.

**A stopped team** has one Continue, the one of the team, never two.
- `TeamStopped` stays at the end of the chat, below later talk. When its Continue is off screen, the line is **The team stopped:** 3 of 7 tasks done, or with a `problem` **The team got stuck:** 3 of 7 tasks done, with `error`. With a result: **The team stopped. Ready to accept:** 12 changed files.
- Its button is “Continue with the team” for a screen reader. A click on the text goes to `TeamStopped`, which says why. When the last turn itself was stopped, that is its `Ending`.
- **It has no ×.** Only Continue lets a team go on, so nobody may lose that by a slip. Accept or throw away its result to end it; the card says so already.

# 4. The small team view

It is there while the team works and the first line of its card (`AtWork`) is off screen.

**Folded, one line.** `WorkingMark`, or `groups` when nobody works. In bold “3 of 7 tasks done.” (`progressOf`), then the first that is true:

| When | Words |
| --- | --- |
| One agent has a task with the state `working` | Backend: Build the small team view |
| Two or three | Backend, Frontend and Tester are at work |
| More | 8 agents are at work |
| Only the lead has a turn | Your agent is at work |
| Somebody waits for its agent (`limit`) | the text of its status: Waits until 14:00, Claude Code is at its limit |
| Otherwise | nothing |

**Who needs you is not said here:** the question itself is right above it, or on screen. Said twice, it would look like two.

**Unfolded.** The same button stays at the top (`aria-expanded`, arrow down). Below it:
- **Who is at something now**, with `Tasks` of `AtWork.tsx` (export it): the tasks that are working, being checked or reviewed, asking you, at a limit, failed or stopped. In the order of the plan, never sorted again. A click opens the task beside the chat, as in the card. Title and status take one line each, with the whole title as tip.
- **One last row that does not scroll:** in `.dim` “3 done, 1 still to come”, without a part that is 0, and at the right `.text` “Show the whole team”, which goes to the card. How much they ask and what they say to each other is there.
- When nobody is at anything, the list is left out.

**It is at most 40% of the pane high** and scrolls inside, so 34 tasks take no more room than 4. It is folded at first. Your choice stays for the chat, also over a restart: `savedStore<string[]>('team-open', …)`, as `unfolded` in `asks.ts`.

| What happens | What you see |
| --- | --- |
| The team is proposed, or asks for more workers | The line of the questions, as now: “Needs you: …”. No team line before the team begins |
| A worker asks for approval | The question above it, in its colour. In the unfolded list its row says “**Asks for approval**” in bold |
| A task fails or one agent is stopped | Its row says “**Failed**”, in bold, or “Stopped”, as in the card. The line stays: your agent deals with it |
| The user or a problem stops the team | The line becomes that of section 3. An unfolded list goes |
| All tasks are done, the lead still works | **7 of 7 tasks done.** Your agent is at work |
| The team is done | The line goes. With a result off screen it becomes **Ready to accept:** 12 changed files |

# 5. Together, without filling the room

From top to bottom: what `ComposerNews` has, the questions, the work, the reply box. The work stands lowest because it stays longest: a question that comes above it moves nothing you were about to click.

- **At most one thing is unfolded.** While a question is unfolded (`.asks.open`) the line of the work is hidden. When it is folded again, the work is back as it was.
- **In a low pane** (420 px or less, which is a laptop at 200%) only one line shows, and a question goes first. The unfolded team takes all the room above the reply box, as an unfolded question does; folding brings the chat back.
- **In a narrow pane** (`@container foot`, 480 px or less) the line takes two rows instead of losing its words. At 300 px or less the icon and arrow go when there is a Continue; the words and both buttons stay.

Measured in the sketch, in pixels: one line is 38 high, two are 76 with 8 between them, and in a narrow pane one is at most 50. In a pane of 420 by 330 the chat keeps 171 to 182 of its height with one line.

# 6. Nothing jumps

- **On screen or not:** `useOnScreen`, with the places of the work added to its list. For the team card its first line counts, as now. For a result, a stopped turn and `TeamStopped` the **buttons** count, since those are what you need: put `data-reach="<id>"` on a fixed element around them (in `OpenResult` around everything below `Trouble`, so it stays while `AcceptWays` loads or the agent works). It is on screen when its lower edge is.
- **The ids** are those that `Entering` has already: the item of the result, `<turn>-end`, `<item>-team`, `<item>-stopped-<messages>`. `wanted` in `Conversation.tsx` has to find these too, also in a turn that is not drawn yet.
- **The line comes and goes at once,** without an entrance. The scrolling part gets shorter from below, so what you read stays where it is; who is at the end stays at the end.
- **Unfolding** uses `enter(…, 'open')`, which does nothing with reduced motion. `WorkingMark` stands still then by itself.
- **A click that was meant for before does nothing:** when Continue appears in a line that was there already, such as when a team stops by itself, the `.standline` gets `data-answers` and `arrived`, as in `AcceptWays`.
- The line is drawn from `useMade`, so words that stream do not draw it again.

# 7. Keyboard and screen reader

- **Control B, W**, in the palette “Go to the work of this chat” (also found by: result, accept, continue, stopped, team, tasks). It puts the focus on the line, or on the card itself when that is on screen. It never accepts or continues by itself. When there is nothing: “Nothing in this chat is at work, stopped or ready to accept.” `Q` stays for the questions. Settings, Keyboard lists it by itself.
- **Tab** goes through the text, Continue, ×, then the reply box. Unfolded: the line, the tasks, “Show the whole team”.
- **Escape** in the line folds the team if it is unfolded, and goes to the reply box, as with the questions. It has its own handler beside `onAsksKey`.
- **Unfolding keeps the focus on the same button.** When the row with the focus goes because its task is done, the focus goes to that button.
- **While the focus is in it, scrolling never takes the line away.** When what it stands for is over, it goes, and the focus goes to the reply box.
- **Nothing is read out by itself** when the line comes or the team gets further: that would talk through the answer. What needs you is still said, by `useNews`.
- The text button ends with `.sr` “Show in the chat”, except for the team, where `aria-expanded` says it. Icons are `aria-hidden`; each state is in words, never only in a colour.

# 8. When something goes wrong

- **Continue or “Leave it stopped” is refused:** `attempt` shows why above the reply box, in the words of the engine. The line stays. While the request is on its way both are `aria-disabled`.
- **The engine does not answer:** the bar that Puffin has for this. The line stays as it was.
- **Rewind:** a result or stop that was rewound takes its line along. Undo brings both back.
- **A chat that is still loading** has no line.

# 9. Found on the way, and part of this

- **`.howmuch .asks`** in the team card has by accident the same class as the strip of the questions. So Escape on “How much they ask” jumps to the reply box, and the ring of its button is cut off. Call it `.howasks`, in `AtWork.tsx`, `team.css` and the tests.
- The arrow that always points up, and the missing way back after a jump: section 1.

# 10. When it is right

1. A result, then a question that changes nothing: during the answer “Not accepted yet”, after it “Ready to accept”. One click, then Accept, and it is accepted.
2. Stop, ask something, Continue in the line: the work goes on, and the chat says with what. The same after a restart.
3. Stop with changed files, then a question: one line with both. × leaves only the result.
4. A team at work, scrolled away: the line counts along, and unfolding, a task and “Show the whole team” work by keyboard alone.
5. A question of a worker during that: two lines, and one at 200%.
6. While text streams and lines come and go, `scrollTop`, the first turn and the reply box stay where they are (`places` in `asks.spec.ts`), and typing goes on.
7. No weak text in light, dark and Ledger (`weakText`).

# Doubts

- **Whether the line should be there while its card is just below the screen.** Yes: one rule is easier to trust than two.
- **Whether Accept could stand in the line when all is well.** No. The branch is part of the yes, and “all is well” is what the card is there to show.
