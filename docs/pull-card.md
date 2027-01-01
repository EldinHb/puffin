# The card of a pull request: the design

Not built yet. This is what the user sees and reads. How merging works underneath is in [tools.md](tools.md), "Auto merge" and before it.

**What the user wants to know, in this order:** can it be merged, and if not, who has to do what. Is it merged. Is the branch gone. Is my work done.

**The answer:** one card for each pull request, in the chat that opened it. It stays there and changes along, from open to merged to a branch that is gone. When it is off screen and has something to say, one line above the reply box leads to it.

In the texts, `{n}` is the number, `{base}` the branch it goes into, `{branch}` its own branch, `{who}` a login or names as `listed` gives them, `{login}` who is signed in. All words stand here exactly as they are shown. The word is always **auto merge**, as the engine and GitHub say it, and never "merge by itself".

# 1. Where it stands

- **In the chat,** in the place where "The pull request is open." stands now: below the turn that opened it. A pull request item with three opened pull requests gives three cards, 12px apart, in the order of the item.
- **Opened in another way,** such as by an agent with `gh`: the chat knows the pull request from its branch. The card then stands at the end of the turn whose result was first accepted into that branch. Without such a result it stands at the end of the chat, below the last turn, and moves along with the end.
- **Once.** One pull request has one card in a chat. The parts above the reply box that are there now (`MergeInChat`, and "Watches pull request …") go away: the card has what they said.
- **The same card elsewhere.** The tab of the pull request and the Inbox show the same part from the checklist down, in the place of `MergePart` and `MergeOf`. There the title and the branches stand above it already, so they are left out.
- **Beside a card of an agent** that waits for a yes ("ready"), the pull request card does not come a second time. The card of the agent steps back as it does now ("Answering is up to you. Merging does not send what is below.") once this one offers a merge.
- **Not the user's own:** no card. That stays as it is.

What is still to be opened keeps its card "Pull request to open". When some opened and one did not, the cards of the open ones come first, then the notice with why, as now. "You put the rest away…" stays too.

# 2. What it looks like

```
┌────────────────────────────────────────────────────────────────┐
│ ⏲  Pull request 52: waits for approval                      ⟳  │  heading, Look again
│ “Open the roof when it is warm”                                │  opens its tab
│ garden/greenhouse, open-roof into main                         │
│                                                                │
│ ⏲  Nobody approved it yet. A review of noor is asked           │  the four facts
│ ✓  All 6 checks passed                                         │
│ ✓  No open comments                                            │
│ ✓  Can go into main                                            │
│                                                                │
│ How it goes in                            [ As one commit ⌄ ]  │  choices for a merge
│ ☐  Delete the branch after the merge                           │
│    On GitHub and on this computer                              │
│                                                                │
│                       Merge anyway     [ Turn on auto merge ]  │  buttons, main one last
└────────────────────────────────────────────────────────────────┘
```

From top to bottom, and nothing else:

1. **Heading**, `h3`: icon, and the state in words. At its right the icon button `sync`, "Look again".
2. **Title**, as a quotation (`Theirs`), in a `.link` button that opens the tab of the pull request. Below it, small and dim: `{repository}, {branch} into {base}`.
3. **Notice**, only when something went wrong (section 9).
4. **The four facts** (section 4).
5. **What is not in it yet**, only when there is something (section 5).
6. **Auto merge**, only while it is on, or was turned off by itself (section 7).
7. **The choices for a merge** (section 6), only while a merge or auto merge can be chosen.
8. **Buttons**, `.row.end`. The main one is last and at the right.
9. Where agents work on it, one dim line: "An agent watches it. The agent of this chat hears what was done there, not what others wrote."

A question for a yes takes the place of 7 and 8, inside the card. The facts stay above it, so the user sees what they say yes to.

**Built from what is there:** `.card.proposal` with one more class `pullcard`, `.setting`, `.tickline`, `Chip` with `openMenu`, `Notice`, `Entering`, and `.approval.merging`. New is only the list of facts:

- `ul.pullfacts`, no dots, 6px between rows. A row is a grid of `18px 1fr auto`, 10px between: icon, words, and at most one `.link` button. Text is `--t-body`, `--on-surface`. Rows align at the top, so a second line of words stands under the first and not under the icon.
- No lines between the parts. The 12px of `.card` is enough.

# 3. The states

The first row that fits, from the top, gives the heading. So what needs the user comes before what waits for others, and all the rest still stands in the facts.

"Auto" is the button **Turn on auto merge**. "Anyway" is **Merge anyway**. They only come when section 6 and 7 allow them. While auto merge is on, "Auto" is gone and the card has "Turn off" instead.

| | When | Icon | Heading | Main button | Other buttons |
| --- | --- | --- | --- | --- | --- |
| A | Merged | `check_circle` filled, good | Pull request {n} is merged | none | section 8 |
| B | Closed without a merge | `close` | Pull request {n} was closed without a merge | none | Open on GitHub, section 8 |
| C | The merge is on its way | working mark | Merging pull request {n}… | none | none |
| D | Never known yet | `sync` | Pull request {n}: asking GitHub how it is… | none | none |
| E | An agent works on it, reviews it or waits its turn | working mark; `schedule` when it waits | Pull request {n}: an agent is at work | none | What the agent did |
| F | A card of the agent waits for the user | `front_hand` | Pull request {n}: the agent waits for you | **Go to its question** | Anyway |
| G | Draft | `edit` | Pull request {n} is a draft | **Ready for review** | none |
| H | Clashes | `error`, bad | Pull request {n} clashes with {base} | **Ask the agent to solve it** | none |
| I | Somebody asks for changes | `forum` | Pull request {n}: {who} asks for changes | **Look at the comments** | Anyway, Auto |
| J | A check failed | `error`, bad | Pull request {n}: a check failed | **See the checks** | Anyway, Auto |
| K | Open comments | `forum` | Pull request {n} has {2 open comments} | **Look at the comments** | Anyway, Auto |
| L | In the merge queue | `schedule` | Pull request {n} is in the merge queue | none | Open on GitHub |
| M | Behind, and the repository wants it up to date | `arrow_downward` | Pull request {n} needs the newest commits of {base} | **Get them into the branch** | Auto |
| N | Checks run | `schedule` | Pull request {n}: checks run now | **Auto** (tonal) | Anyway |
| O | No approval that counts | `schedule` | Pull request {n}: waits for approval | **Auto** (tonal) | Anyway |
| P | No check ran | `schedule` | Pull request {n}: no check ran | Anyway (tonal) | Auto |
| Q | The branch has a merge queue | `rule` | Pull request {n} goes in through the merge queue | **Open on GitHub** | none |
| R | The user may not merge there | `rule` | Pull request {n} is ready, and somebody else has to merge it | none | Open on GitHub |
| S | Another rule of the repository | `rule` | Pull request {n}: a rule of the repository holds it up | **Open on GitHub** | Auto |
| T | GitHub still works it out | `sync` | Pull request {n}: GitHub is still looking whether it can go in | none | none |
| U | Ready, auto merge by Puffin on, not paused | working mark | Pull request {n} is ready and goes in now | none | none |
| V | Ready | `merge` | Pull request {n}: ready to merge | **Merge** (filled) | none |

Rules for the table:

- **Filled** is only Merge in row V. Every other main button is tonal, and every other one is `text`. So one look at the card says whether there is something to merge.
- R only when the other facts are done. Before that, N, O and so on come first, and the last fact says that somebody else has to merge.
- Q the same: the rows above it come first.
- With several people who ask for changes: "{noor and kim} ask for changes".
- E has "What the agent did" only when its chat is there. F goes to the card of the agent and puts the focus on it.
- "Not this one" is gone from the card. A card does not nag, so there is nothing to silence. It stays in the Inbox, where the row waits for an answer. In the chat, one that was left is simply V.

What the less obvious buttons do:

| Button | What happens |
| --- | --- |
| **Ready for review** | Goes out at once, without a question: it names what it does, and GitHub can make it a draft again. Busy: "Marking it…". Then the card is in its next state. |
| **Ask the agent to solve it** | Puts this in the reply box, below what is written there already, and the focus after it. It sends nothing: "Bring the newest commits of {base} into {branch} and solve the clashes. Keep what both sides meant." After Accept, the card offers to push (section 5). |
| **Get them into the branch** | GitHub's own "Update branch", with the commit that the user saw. Busy: "Getting them…". Small, above the buttons: "This adds a commit to {branch} on GitHub. An approval can end by that." |
| **Look at the comments** | Opens the tab of the pull request beside the chat. |
| **See the checks** | Opens the checks on GitHub, in the browser. Command-click is the same. |
| **Look again** | Asks GitHub now. The icon turns. A screen reader hears "Looking again", then the heading, also when nothing changed. |

# 4. The four facts

Always these four, always in this order, also when all are done. Each is **done**, **waiting** or **in the way**.

| | Icon | Colour | A screen reader hears first |
| --- | --- | --- | --- |
| Done | `check_circle`, filled | `--good` | Done: |
| Waiting | `schedule` | `--on-surface-variant` | Waiting: |
| In the way | `error` | `--error` | In the way: |

The three icons have three shapes, and each sentence says it without its icon. The words for a screen reader stand in `.sr` before the sentence. Waiting is what can come by itself or from others. In the way is what somebody has to change.

**1. Approval**

| When | Is | Words | Link |
| --- | --- | --- | --- |
| Approved on the newest commit, by who counts | done | Approved by {who} | |
| Approved, but an earlier commit | waiting | {who} approved an earlier commit. The newest one waits for approval | |
| Asked for a review | waiting | Nobody approved it yet. A review of {who} is asked | |
| Nobody asked | waiting | Nobody approved it yet | |
| Nobody asked, and the repository needs none | waiting | Nobody approved it. The repository does not ask for it | |
| Only a bot | waiting | Only a bot approved it, and that does not count | |
| Approved before it got another branch to go into | waiting | {who} approved it before it went into {base} | |
| Changes asked | in the way | {who} asks for changes | Look |
| More reviews than Puffin reads | in the way | It has more reviews than Puffin can read | On GitHub |

**2. Checks**

| When | Is | Words | Link |
| --- | --- | --- | --- |
| Passed | done | All {6} checks passed. With one: The check passed | |
| Run | waiting | {2} of {6} checks still run. With one: The check runs now | |
| Failed | in the way | {1} of {6} checks failed. With one: The check failed | See the checks |
| None ran, or all were skipped | waiting | No check ran, so nothing says that it works | |

One that failed counts before those that still run. When the numbers are not known: "All checks passed", "Checks run now", "A check failed".

**3. Comments**

| When | Is | Words | Link |
| --- | --- | --- | --- |
| None open | done | No open comments | |
| Some open | in the way | {2 open comments} | Look |
| An approval came with words | in the way | {who} wrote something with the approval | Look |
| More than Puffin reads | in the way | It has more comments than Puffin can read | On GitHub |
| An answer of the agent waits | in the way | An answer of the agent waits for your yes | Go to it |

**4. Can go into {base}**

| When | Is | Words | Link |
| --- | --- | --- | --- |
| GitHub allows it | done | Can go into {base} | |
| Held up by its rules, and 1, 2 or 3 is not done | waiting | Can go into {base} once the rules of the repository are met | |
| GitHub works it out | waiting | GitHub does not say yet whether it can go into {base} | |
| In the queue | waiting | Is in the merge queue for {base} | |
| Draft | in the way | Cannot go into {base} while it is a draft | |
| Clashes | in the way | Clashes with {base} | |
| Behind | in the way | Needs the newest commits of {base} first | |
| Needs the queue | in the way | Goes into {base} through the merge queue, on GitHub | |
| Held up by its rules, and 1, 2 and 3 are done | in the way | Another rule of the repository holds it up. GitHub says which one | On GitHub |
| The user may not merge there | in the way | Your account cannot merge into {base} | |
| The repository allows no way to merge | in the way | The repository allows no way to merge it | |

While auto merge is on with a tick left out, that fact ends with ". Auto merge does not wait for this".

The links "Look", "See the checks", "On GitHub" and "Go to it" have a full name for a screen reader: "Look at the comments of pull request {n}", "See the checks of pull request {n} on GitHub", "Open pull request {n} on GitHub", "Go to the answer of the agent". A link that is already the main button is left out of the row.

When the pull request is merged or closed, the four facts go away. They were about the way there.

# 5. What is not in it yet

Work that would stay behind when the user merges now. Between the facts and the choices, each a `.setting`, only when it is so:

| When | Words | Button |
| --- | --- | --- |
| Accepted commits are not pushed | **{2 commits} of {branch} are not in it yet.** Small: They are only on this computer. | Push it to pull request {n} (as now, with its own question) |
| A result is not accepted | **A result of this chat is not in it yet.** Small: You have not accepted it. | Go to the result |
| Others pushed too | **{branch} has other commits here than on GitHub.** | Look at the branch (opens "Branches of this chat") |

Then row V is not "ready to merge" but, with the icon `difference`: **Pull request {n} is ready, but not all of your work is in it**. Its main button is that of the first line here. "Merge anyway" is beside it.

# 6. Merging

## The choices

They stand above the buttons whenever Merge, Merge anyway or Turn on auto merge is there.

**How it goes in**, a `.setting` with a chip. Its menu has only the ways that the repository allows, GitHub's default for this user first. What the user chose last for this repository does not count: the default of GitHub does, each time.

| Way | In the menu and on the chip | Small, in the menu |
| --- | --- | --- |
| squash | As one commit | All commits become one. GitHub calls it squash. |
| merge | With a merge commit | All commits stay, and one more joins them. |
| rebase | Commit by commit | Each commit goes on top of {base}. GitHub calls it rebase. |

With one way there is no chip, only its words, and small: "The only way that this repository allows."

**Delete the branch after the merge**, a tick (`.tickline`). Small below it, by what can be:

| When | Small |
| --- | --- |
| It is on GitHub and here | On GitHub and on this computer |
| It is not here | On GitHub. It is not on this computer |
| The repository deletes it itself | On this computer. GitHub deletes its own by itself |
| The branch is of another repository (a fork) | On this computer. On GitHub it stays, because it is in {repository} |

It is not ticked the first time. After that a new pull request begins as the user left it last in this repository. *Why: nobody loses a branch by a tick that they never saw, and who wants it always sets it once.* The engine keeps the choice for each pull request, not the window, because it also counts for a merge that goes by itself. A click on the tick counts at once (`setRemoves`), without a question. When the engine says why it cannot be (`after.not`), the tick is off to click and that sentence stands below it.

## The question

**Merge** and **Merge anyway** send nothing. They ask, with the fixed look of an approval. The focus is on Cancel, and Escape is Cancel.

Ready:

> 🛡 Puffin asks for your approval
> **Merge pull request 52 into main?**
> “Open the roof when it is warm”, commit `a1b2c3d`
> ✓ noor, who can write there, approved exactly this commit
> ✓ All checks passed on this commit
> ✓ No comment is open
> It goes out as sam, as one commit. Then Puffin deletes `open-roof`, on GitHub and on this computer. A merge cannot be taken back from here.
> [Cancel] [**Merge 52 into main as one commit**]

Without the tick the middle sentence is "The branch stays."

**Merge anyway** is there when GitHub allows the merge and only Puffin would wait: the engine's stops all have `isForUser`. It is always a second question that names each of them:

> 🛡 Puffin asks for your approval
> **2 things are in the way. Merge into main anyway?**
> “Open the roof when it is warm”, commit `a1b2c3d`
> • Nobody approved the newest commit.
> • Its checks are not done.
> It goes out as sam, … as above.
> [Cancel] [**Merge 52 into main anyway**]

With one thing, that sentence is the title, as now: "Its checks are not done. Merge into main anyway?" What is in section 5 is one of the things: "2 commits of open-roof are only on this computer. They stay behind." So is the answer of an agent, with the sentence that is there now ("Merging does not send it. …").

When GitHub does not allow it, "Merge anyway" is not there. Puffin does not go around the rules of a repository, and the last fact says what holds it up.

**When something changes while the question is open** (another commit, branch, way, or thing in the way), it is asked anew: the text changes, the focus goes to Cancel, and a click within the usual moment does nothing. A screen reader hears "Something changed. Read it again."

**After the yes:** the button says "Merging…", and the card goes to row C. When GitHub says that it is merged, row A. Nothing says "merged" before that.

# 7. Auto merge

## Turning it on

**Turn on auto merge** opens this question in the card. It has the ticks inside, so there is one step and not two.

> 🛡 Puffin asks for your approval
> **Turn on auto merge for pull request 52?**
> “Open the roof when it is warm”, commit `a1b2c3d`
>
> **Wait for**
> ☑ An approval
>   Of somebody else who can write there, for the newest commit
> ☑ All checks
>   Each one that runs on the newest commit has to pass
>
> **Who merges it**
> ◉ Puffin
>   While it runs on this computer. It keeps to your ticks
> ○ GitHub
>   Also while Puffin is closed. Only the rules of the repository count, not your ticks
>
> *what it means, see below*
> [Cancel] [**Turn on auto merge for 52**]

- Both are ticked at first. In a repository where no check ran on this commit, only the approval is. "All checks" can still be ticked then, and says: "No check has run yet. It waits until one does."
- **At least one.** With none ticked, the yes is `aria-disabled` and this stands above it, `role="status"`: "Tick at least one."
- **Puffin first,** also where GitHub could do it. *Why: only then the ticks hold, and those are what the user came for.* So the window chooses Puffin whenever it is in `can`, whatever comes first there.
- **GitHub chosen:** the two ticks stay in sight, off to click, and keep what they were for when Puffin is chosen again.
- **Only one of the two can do it:** no choice, but one line in its place. "Puffin merges it, while it runs on this computer. GitHub cannot do it here now." Or: "GitHub merges it, also while Puffin is closed. Only the rules of the repository count." With only GitHub the ticks are not there either, because they would change nothing.
- The ticks and choices use the look of `.approval .also`. They are native inputs in two `fieldset`s, with "Wait for" and "Who merges it" as `legend`.

What it means changes along with the ticks. It stands in `.why`, and these words take the place of `AUTO_MERGE`:

| Chosen | Text |
| --- | --- |
| Puffin, both | Puffin merges it into {base} as {login}, once it is approved and all checks passed. |
| Puffin, approval | Puffin merges it into {base} as {login}, once it is approved. Checks do not count: it also goes in while they run, or when one failed. |
| Puffin, checks | Puffin merges it into {base} as {login}, once all checks passed. Nobody has to approve it. |
| GitHub | GitHub merges it into {base} as {login}, once the rules of the repository allow it. When they ask for no approval, it goes in without one. Commits that come later go along. |

Then always, for Puffin: "It waits while somebody asks for changes, a comment is open, or work of an agent waits for you. The rules of the repository always count. A commit that comes later has to meet the same."

Then for both: the way and the branch ("It goes in as one commit. Then Puffin deletes `open-roof`, on GitHub and on this computer."), "A merge can start a release, and cannot be taken back from here.", and `NOT_TRIED.autoMerge` while that is not null. With GitHub and the tick to delete: "Then Puffin deletes `open-roof` once it sees the merge, so not while it is closed."

*Why comments and a request for changes always hold it, and are no ticks: they are a person who said "not yet". The user can still merge anyway, with their own click.*

**When nothing it waits for is left,** such as after the approval is unticked, it would go in at once. Then the first sentence is "Nothing of this is in the way, so it goes in right after your yes.", in bold, and the button says **Merge 52 now**.

It cannot be turned on for a draft, with clashes, with a merge queue, without the right to merge, or while GitHub works it out. The button is then not there. Heading and facts say why already.

## While it is on

A `.setting` between the facts and the buttons. The way is not there any more, because the user said yes to it: turn auto merge off to choose another. The tick "Delete the branch after the merge" stays, and can still be changed.

> **Auto merge is on** · *small:* Puffin merges it once it is approved and all checks passed, while it runs. As one commit. — [Turn off]

| When | Small text |
| --- | --- |
| Puffin | Puffin merges it once {it is approved and all checks passed / it is approved / all checks passed}, while it runs. {As one commit}. |
| GitHub, by the user | GitHub merges it once the rules of the repository allow it, also while Puffin is closed. {As one commit}. |
| GitHub, by somebody else | GitHub merges it once the rules of the repository allow it. {kim} turned it on. {As one commit}. |
| By the choice for the project | Puffin merges it by itself, as you chose for this project. It waits for an approval and all checks. {As one commit}. |

- **Paused.** The title is "Auto merge is paused", the icon in front of it `pause_circle`, and the small text ends with "Pull requests are paused, so it waits." The button **Go on with all pull requests** stands beside "Turn off". GitHub does not know of a pause: there the title stays "Auto merge is on".
- **Merge anyway** stays in the card, for who does not want to wait.
- **Turn off** needs no yes. Busy: "Turning off…". Then the choices and the button are back, and the focus is on "Turn on auto merge". When only Puffin stopped and GitHub can still merge it, the notice of the engine says so, and "Turn off" stays.
- **GitHub refused the merge.** Auto merge stays on. The notice says what GitHub said, and then "Puffin tries again when something changes."

## Turned off by itself

In the same place, `role="status"`, icon `pause_circle`: **Auto merge is off.** Then the sentence of the engine, such as "It goes into another branch now, so Puffin turned auto merge off." The button "Turn on auto merge" is below, as always. The line goes away when the user turns it on, or merges.

# 8. After it

## Merged

Heading A, the title, and one line:

| Who | Words |
| --- | --- |
| Puffin sent it (`byPuffin`) | Puffin merged it into {base} for you. |
| The user, in another way, such as the website or GitHub's auto merge | It was merged into {base} under your name. |
| Somebody else | {kim} merged it into {base}. |
| Nobody knows who | It was merged into {base}. |

After it, dim: the time as `dayAndTime` gives it, and `commit a1b2c3d` as a link to that commit on GitHub. What is not known is left out, also "into {base}". All of this stays, also after a restart and a year later.

## The branch

Below that, two rows, `role="group"` with the name "The branch {branch}": first GitHub, then this computer. Each says only what Puffin saw. The icons and the words for a screen reader are those of the facts.

| When | Icon | On GitHub | On this computer |
| --- | --- | --- | --- |
| Not known yet | `sync` | Looking whether {branch} is still on GitHub… | Looking whether {branch} is still on this computer… |
| Still there | `call_split` | {branch} is still on GitHub | {branch} is still on this computer |
| Being deleted | working mark | Deleting {branch} on GitHub… | Deleting {branch} on this computer… |
| Will be deleted, and waits | waiting | {branch} is still on GitHub, and will be deleted. {why} | {branch} is still on this computer, and will be deleted. {why} |
| Deleted by Puffin | done | {branch} is deleted on GitHub | {branch} is deleted on this computer |
| Deleted by GitHub itself | done | GitHub deleted {branch} by itself, as this repository does after a merge | |
| Gone, and nobody knows by whom | done | {branch} is not on GitHub any more | {branch} is not on this computer any more |
| Never was here | none, dim | | {branch} was never on this computer |
| It stays, for a reason | in the way | {branch} is still on GitHub. {why} | {branch} is still on this computer. {why} |
| Could not be deleted | in the way | {branch} is still on GitHub. Puffin could not delete it: {why} | {branch} is still on this computer. Puffin could not delete it: {why} |
| No answer | `cloud_off` | Puffin cannot see now whether {branch} is still on GitHub | |
| In a fork | none, dim | {branch} is in {repository}, so it stays there | |

- **{why}** is a sentence of the engine, such as "It is open in your folder. Switch to another branch first.", "Pull request #61 is open and goes into it, so it stays there." or "Pull requests are paused."
- **Both deleted by Puffin** is one row: "{branch} is deleted, on GitHub and on this computer".
- **One button** below the rows, tonal, whenever Puffin can delete it in at least one of the two places (`canRemove`). It names where: **Delete it on GitHub and here**, **Delete it on GitHub**, or **Delete it here**. After a failure it is **Try again**. *Why one: nobody asked to keep it in one of the two, and Clean up branches can do that.*
- Beside it, `text`, only when the branch stays because of commits that {base} does not have: **Clean up branches**, which opens that part of "Branches of this chat" with this branch.
- **After a lost answer** Puffin looks first. Until it knows, the row says "Puffin does not know yet whether {branch} is deleted {on GitHub | on this computer}." with why, and never "deleted". "Look again" stands below it.
- The order: first the merge is known, then GitHub, then this computer. When GitHub fails, this computer still goes on.
- **Only the commit that was merged is ever deleted from the card.** When somebody pushed to the branch after it, or commits here were never pushed, it stays: "It has commits that came after the merge."

**No question before it.** {base} has all of what goes, so nothing is lost, and the button says what it does and where. Only merging and auto merge ask for a yes. What {base} does not have goes through "Clean up branches", which asks, and says how to get it back.

## Closed without a merge

Heading B, the title, and: "Its work is not in {base}. You can open it again on GitHub." Then the rows of the branch, with only the button **Clean up branches**, because {base} does not have it. Once it is opened again, the card is a live one again, with auto merge off.

# 9. When something is wrong

The facts stay as they were, so the card never becomes empty. A `Notice` stands below the title. Merge, Merge anyway, Turn on auto merge, Ready for review and the buttons for GitHub's branch are gone for as long as it is so. "Turn off" stays and always works for Puffin's.

| When | Notice |
| --- | --- |
| No connection | No connection. This is how it was at {14:02}. Puffin looks again by itself. |
| Nobody signed in | Nobody is signed in to GitHub. Run `gh auth login` in a terminal. This is how it was at {14:02}. |
| GitHub wants fewer questions | GitHub takes no more questions until {14:40}. This is how it was at {14:02}. Puffin looks again by itself. |
| GitHub does not show it any more | GitHub does not show this pull request to your account any more. This is how it was at {14:02}. |
| Never known, and one of these | the same without "This is how it was…". Heading: "Pull request {n}", icon `cloud_off`. No facts |
| Asked for more than 5 seconds, never known | Heading D stays. Below it, dim: "GitHub takes long to answer." and **Open on GitHub** |
| The plugin Git is off | The plugin Git is off. Turn it on under Plugins to go on with this. No facts and buttons. What was merged already still says so |

After a click:

| When | Notice | And then |
| --- | --- | --- |
| Something else is there by now | Look at it again, it changed. | The card shows how it is now |
| GitHub refused the merge | GitHub did not merge it: {what GitHub said} | The buttons are back |
| No answer | GitHub did not say whether it took the merge. Puffin looks whether it is there. | Heading: "Pull request {n}: not known whether it is merged", icon `sync`. No Merge until Puffin knows |
| Somebody was first | none | The card is "merged", with who did it |

A notice goes away when what it is about works, or when the state changes.

# 10. When the work of the chat is done

One message at the end of the chat, below the last turn, as "The team stopped" stands there. Not in a card: with two pull requests it is about both.

**Done** is when all of these are so: each pull request of the chat is merged, no result waits, nothing is left to push, each branch of the chat with commits had a pull request, no agent or team works or was stopped halfway, and nothing asks the user something. A branch that is still there does not count: that is tidying, and its row has the button.

> ✓ **The work of this chat is done.** Pull request 52 is merged into main. A new message starts a new branch from the default branch.

With more: "Pull requests 52 and 53 are merged." With more than three: "All 5 pull requests are merged." The icon is `check_circle`, filled and good.

**Not done, and at least one is merged.** Icon `merge`, no bold:

| When | Words | Button |
| --- | --- | --- |
| One is open | Pull request 52 is merged. 53 is still open: {waits for approval}. | Go to 53 |
| More are open | 1 of 3 pull requests is merged. 53 and 54 are still open. | Go to 53 |
| One was closed | Pull request 52 is merged. 53 was closed without a merge, so its work is not in {base}. | |
| A result waits | Pull request 52 is merged, but a result of this chat is not accepted yet. | Go to the result |
| Commits came after the merge | Pull request 52 is merged, but {2 commits} of {branch} came after it and are not in {base}. | Look at the branch |
| A branch has no pull request | Pull request 52 is merged. {branch} has no pull request yet. | Look at the branch |

When more than one of these is so, the lowest in the table counts: what could be lost comes first. After {waits for approval} stand the words of the heading, without the number.

With none merged there is no message. The cards say it.

**What a new message starts.** The last sentence, in both cases, is what the chip at the message box says too:

- The branch where the chat stands is merged: "A new message starts a new branch from the default branch." Only when every branch that the chat goes on with is merged. And it does: before the message goes to the agent, Puffin does what **Start something separate** does now. The chip already says "New branch, from {base}". Nothing changes in the copy before the user sends something, so a program that runs there goes on.
- It cannot, such as without a connection: the message is not sent and stays in the box, with the notice that "Start something separate" gives.
- Otherwise: "A new message goes on with {branches}."
- While something is closed or not accepted, this sentence is left out.

When the user sends something new, the message goes away. It comes back when all is merged again.

# 11. The line above the reply box

One line, in the look of `.stands`, for the card that is off screen. It goes to the card, and does nothing else: the yes belongs beside what it is about.

- **One line for all work of the chat.** When a team works, a result waits, or something was stopped and is off screen, that line stands there and this one does not. *Why: that work is not in the pull request yet, so it goes first, and two lines push the chat away.*
- **Only while the card is off screen,** by the same rule as the line that is there (`useOnScreen`, first line of the card).
- A click, Enter or Space goes to the card, flashes it, and puts the focus on it (`goToAsk`). The arrow says whether it is above or below.

| When | Icon | In bold | Then |
| --- | --- | --- | --- |
| V | `merge` | Pull request {n}: | ready to merge |
| V, with section 5 | `difference` | Pull request {n}: | ready, but not all of your work is in it |
| U and C | working mark | Pull request {n}: | is being merged |
| F | `front_hand` | Pull request {n}: | the agent waits for you |
| H | `error` | Pull request {n}: | clashes with {base} |
| I | `forum` | Pull request {n}: | {who} asks for changes |
| J | `error` | Pull request {n}: | a check failed |
| K | `forum` | Pull request {n}: | {2 open comments} |
| M | `arrow_downward` | Pull request {n}: | needs the newest commits of {base} |
| Auto merge went off by itself | `pause_circle` | Pull request {n}: | auto merge is off |
| Auto merge is on, and it waits | `schedule` | Pull request {n}: | goes in by auto merge once {it is approved and all checks passed} |
| The same, by GitHub | `schedule` | Pull request {n}: | goes in by auto merge once the rules of the repository allow it |
| The same, by Puffin, while pull requests are paused | `pause_circle` | Pull request {n}: | auto merge is paused |
| A branch could not be deleted | `error` | Pull request {n} is merged, | but {branch} is still there |
| Done | `check_circle`, good | The work of this chat is done. | A new message starts a new branch from the default branch |

**None** for all else: a draft, a wait for others without auto merge, checks that run, the queue, no right to merge, not known, no connection, closed, or merged with something else still open. Those need nothing from the user now.

With several, the first in this table counts, and at the right stands, small, "{3} pull requests". The line of "Done" goes to the message of section 10.

# 12. Several in one chat

- Each has its own card, its own choices and its own auto merge. Nothing merges two at once.
- The heading has the number, so each can be told apart by ear. When they are of more than one repository, the heading says it: "Pull request 52 of greenhouse: ready to merge".
- An open question in one card stays open when another card changes.
- A card that changes does not move the chat under who reads. When it grows above what is in view, the place is held (`holdPlace`).

# 13. Narrow, long and large

By the width of the chat, not of the window.

- **Under 480px:** the chip of "How it goes in" goes under its words, at the left. A link of a fact goes under its sentence. The buttons wrap, and each may be as wide as the card.
- **Under 320px:** the title of the card wraps, and "Look again" stays at the right of its first line.
- Nothing is cut off with "…" in the card, and nothing scrolls sideways. Names of branches, repositories and people may break anywhere (`overflow-wrap: anywhere`). Buttons with a branch in them wrap too, as `.merging` does now. In the line above the reply box the text is cut, with two lines under 480px, as it is there now.
- More than three people: "{noor}, {kim} and 2 others".
- With the text of the system at 200%, all of it still works: only `min-height`, no fixed heights.

**Light and dark.** Only tokens, and the fixed colours of `.approval`. `--good` and `--error` stand on `--card`, and the text beside them is `--on-surface`. Dim text is `--on-surface-variant`. Check with `weakText` in both, at 1440 and 620 wide, for V, J, auto merge on, merged with both rows, and each question. With `prefers-reduced-motion` the working mark stands still, and its words say that it works.

# 14. Keyboard and screen reader

**Order of Tab:** Look again, title, links of the facts, buttons of section 5, Turn off, way, tick, other buttons, main button. It is the order in which it stands there. The menu of ways goes with the arrows, and Escape gives the focus back to its chip.

**Where the focus goes.** Only when it was in the card. Who types in the message box keeps it.

| After | Focus |
| --- | --- |
| Merge, Merge anyway, Turn on auto merge | Cancel in the question |
| Cancel or Escape | The button that asked. When that is gone, the heading |
| Yes to a merge | The heading, which then says "Merging…". It stays there when it says "is merged" |
| Yes to auto merge | Turn off |
| Turn off | Turn on auto merge, or the heading when that is not there |
| Delete the branch | The group of the two rows, which says how it goes. When it fails, Try again |
| Something was refused | Stays on the button when that is still there, else the notice |
| Go to … and the line above the reply box | The card that it goes to |
| The state changes by itself and the button with the focus goes | The heading |

The heading, the rows of the branch and the card take the focus with `tabIndex={-1}`, without an outline of their own for the heading.

**What a screen reader hears.**

- The card is a `section`, named by its heading. The facts are a list, named "What it needs before it can go in".
- A change is said once, with `say`, and only while this chat is in view: the new heading, and nothing of the rest. Not for a change between two waiting states (N, O, P, T), or it would talk all day. What needs the user, or is ready, or is over, is said.
- After the user's own actions: "Pull request {n} is merged", "Auto merge is on", "Auto merge is off", "{branch} is deleted on GitHub". Never before it is known.
- `role="alert"` is only for a `Notice`. No `aria-live` on the card itself.
- Names of icon buttons: "Look again at pull request {n}". Of buttons that are the same in two cards, the name has the number: "Merge pull request {n}", "Merge pull request {n} anyway", "Turn on auto merge for pull request {n}", "Turn off auto merge for pull request {n}", "How pull request {n} goes in: {as one commit}".

**A click that was meant for something else.** When a button comes in the place where another one stood (Merge where "Turn on auto merge" was), the row gets `data-answers` and `arrived`, as now, so that a click in that moment does nothing.

# 15. What the card has to know

The names are those of `src/plugins/git/contract.ts`, as Backend settled them.

| On the card | Comes from |
| --- | --- |
| The facts, and "Merge anyway" | `merge` with its `stops`. `isForUser`: the user can go over it. `waits` ("approval" or "checks"): only not there yet, so the fact is "waiting" and not "in the way" |
| The menu of ways | `merge.ways` and `autoMerge.ways`. `mergePull` names the `way` that was chosen, the things that the user goes over in `over`, and the tick in `removes` |
| The tick to delete | `after`: `removes`, `byGitHub` for a repository that deletes branches itself, `not` with why it cannot be. `setRemoves` changes it |
| Auto merge | `autoMerge`: `can` for who can do it, `waitsFor` for the ticks. `setAutoMerge` names `by`, `way`, `waitsFor` and `removes`. Without any tick it is refused |
| Merged or closed, by whom, when, which commit | the topic `endedPulls` for this chat |
| The two rows of the branch | `there` and `here` of that, each with `is`, `why` and `canRemove`. "going" with a `why` is "will be deleted, and waits" |
| Delete the branch | `removeMerged`. It takes both places, each only where it can |

**Needed too, and not in what Backend named:**

| Needed | For | Without it |
| --- | --- | --- |
| The facts also while GitHub does not allow a merge, and why not as a word: draft, clash, behind, rules, needs the queue, in the queue, no right, no way, not known | sections 3 and 4 | the sentence in `blocked` as the fourth fact, and heading S |
| How many checks passed, run and failed | fact 2 | the words without numbers |
| Who approved an earlier commit, whether the repository needs a review, and whether only a bot approved | fact 1 | "Nobody approved it yet" |
| The tick of a new pull request begins as it was last in this repository | section 6 | it is off each time |
| Calls: ready for review, update the branch, look again now | section 3 | **Open on GitHub** in the place of the first two, and no "Look again" |
| A message in a chat whose branch is merged first starts a new branch | section 10 | the last sentence is "Start something separate for new work.", with that button |

Rules that hold in the engine, whatever the window shows: a merge names commit, base, way, the tick and the things in the way as the user saw them. Only the commit that was merged is deleted. Each goes out once, and after a lost answer Puffin looks before it sends again. The default branch, a branch that people share, and one from which or into which another pull request is open are never deleted.

# 16. Words that go away

| Now | Becomes |
| --- | --- |
| The pull request is open. | the card |
| Pull request {n} can be merged, approved by {who}. / Merge it now | the card, and the line above the reply box |
| Merge by itself when it is ready | Turn on auto merge |
| Merges by itself when it is ready | Auto merge is on |
| Puffin turned off merging by itself. | Auto merge is off. |
| Let GitHub merge {n} by itself? / Let Puffin merge {n} by itself? | Turn on auto merge for pull request {n}? |
| It cannot merge by itself. {why} | nothing: heading and facts say why |
| It cannot be merged yet | the heading |
| The branch stays. | only without the tick |
| Merged. Start something separate for new work | Merged. A new message starts a new branch |

`tests/app/merging.spec.ts` holds on to several of these, so they change together. The list of all pull requests, the Inbox and `inWords` keep their short words; "Merges by itself" in the list becomes "Auto merge is on".

# 17. When it is right

Somebody who sees the chat for the first time can say, without a click and without colour:

1. whether it can be merged now, and else what it waits for and who has to do that;
2. whether auto merge is on, what it waits for, and who does it;
3. that it is merged, by whom, when and into what;
4. for GitHub and for this computer, whether the branch is still there;
5. whether the work of this chat is done, and what a new message starts.

To play for the tests of the app, each as a file in the data folder as the fakes have now: every row of section 3, each row of the branch in section 8, a branch that waits because of a pause, a repository with one way and with three, one that deletes branches itself, auto merge with each choice of ticks, two pull requests of which one is merged, and a lost answer at a merge and at a delete.
