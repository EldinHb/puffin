# The branches of a chat

Three places, one job each. Prototype: `prototype-branches/index.html`. Pictures: `screenshots/chat-branches/`. Contract: `c678b90` (`loadBranches`, `chooseBranch`, `git.pushToPull`).

| Place | Its question | A click on a branch |
| --- | --- | --- |
| **Message box**: a chip and its list | Where does my next message go? | goes on with it |
| **Chat list**: a line under the title | How is each chat doing? | opens the panel at that branch |
| **Panel** "Branches of this chat" | What is there, and what can I do? | nothing by itself: every action is a button |

Only the message box switches on a click, because its heading asks exactly that. Everywhere else looking never changes anything. A pull request always opens in Puffin's own tab beside the chat, "What changed" in the changes view. The button above the chat is gone: the chip, the list, the "…" menu of the chat ("Branches") and the palette ("Branches of this chat") lead to the panel.

## Words and marks, the same in all three

`check_circle` filled and "Goes on here": the current one. `call_split`: another branch. `merge`: a pull request, "#44 open" where it is narrow and "Pull request 44, open" where there is room. `error`: something stands in the way. A branch says one thing, the first of these that is true:

| When | Words | Button in the panel |
| --- | --- | --- |
| pull `merged` | Merged, so nothing more goes into it | |
| `gone` | Not on this computer any more | |
| pull `closed` | Closed, so nothing more goes into it | |
| `behind` ⚠ | GitHub has newer commits | **Get the newer commits** |
| `diverged` ⚠ | Has other commits here than on GitHub. *Bring them together with `git pull` on this branch, or go on with another one.* | |
| `toPush` | 2 commits not pushed yet, with their first lines | **Push them to pull request 44** (one: "Push it to…") |
| no pull request | No pull request yet | Make a pull request |
| otherwise | Pull request 44 is open | |

"Finished" is merged, closed or gone. Every branch that is not finished or current has **Go on with this**; every one that is not gone has **What changed**. ⚠ or gone on the current one adds "Accept waits until you have them" or "Accept goes into a new branch". Without a remote the words about pull requests and GitHub stay away; a remote that is not GitHub is called "the remote".

## Message box

- **The chip** comes with the first branch of the chat, so a new chat has none; nor has a chat that works in the user's own folder. It says the name and "#44 open", "not pushed yet", or ⚠ without more. After "Start something separate": "New branch, from main".
- **The list**, "Your next message goes on with": the current one, the others that are not finished, "Start something separate" (*A new branch from main, without the work above*), and below a line "Branches of this chat" to the panel, which says how many more are finished. The pull request is a button of its own in the row. With an open result: *The result that you have not accepted yet goes along, and its tests run again.*
- **After a choice** the list closes and the focus is on the chip. The snack says "Your next message goes on with try/frost-map" with **Undo** (the earlier `places`), until the next message. The engine's step "Go on from …" stays in the chat.
- **Keys:** Control B, G opens the list on the current one. Arrows, Enter, Escape back to the chip; Tab reaches the pull request. Enter on the current one only closes it.

## Chat list

- One line per chat: name and pull request, or "3 branches" and "2 open" (one open: its number; none open and all merged: "all merged"). Without a branch, no line. Merged stays: it says that a chat is done.
- **One branch: no unfolding**, the line says it all. With more, the open chat unfolds, unfinished first. With more than four unfinished, or more than one finished, the rest is one row: "2 more, finished". It opens the panel.
- The arrow in the row, or Left and Right on the title, folds it. Puffin remembers **one choice for all chats**, because it is about how much you want to see, not about one chat.
- Names are cut in the middle, since the ends tell them apart; the pull request is never cut and the tip has the whole name. "Working" and "Needs you" stay on the first line. Today's rule that hides `small` while you point at a row must not hide this line.
- **Fast:** one call for all chats, no question to GitHub from here, a row draws only when its own line changes. Rows have two fixed heights.

## Panel

A tab beside the chat, one per chat. Per repository a map from its default branch, current first, then the newest. A card: name, last change and its date, the words above, "Open in your folder" when it is, the buttons. At the end "Start something separate". It shows what this computer knows at once and says "Looking on GitHub…" beside the heading while `looks` runs, never an empty panel. From the chat list the focus goes to the card; otherwise to the heading.

## Two repositories

Accept gives a new branch the same name in both, so the message box and the chat list show **one row per name**: "In both repositories" or "Only in greenhouse-api", with both pull requests. Choosing a name moves every repository that has it; the others stay, and then two rows are current and the chip says "+1". The panel has them apart, because there the commits and pull requests differ. "Go on with this" says "Both repositories go on with it" when that is so. "Start something separate" is for all.

## States

- **The agent or its team works:** "The agent is working. You can choose another branch when it is done." (or "The team is…"). Choices are `aria-disabled` and stay readable; looking and pull requests work. The same when `chooseBranch` refuses for another reason: its own words, in the same place.
- **The work builds on another branch** (`buildsOn`): in the place where you clicked, "**This work needs fix/frost-warning-time**. The result that you have not accepted yet was made on top of that branch, so it cannot go to another one alone. Nothing changed." **Accept it into a new branch** opens the name field on the result ("The new branch then has the commits of fix/frost-warning-time too"), **Leave it here** goes back.
- **No connection:** "No connection, so this is how it was at 13:50. Puffin looks again by itself." Switching works; pushing and making a pull request do not.
- **GitHub not connected:** "You are not signed in to GitHub, so Puffin cannot see how the pull requests are. Run `gh auth login` in a terminal. Puffin notices it by itself." Numbers stay, without a state. What was seen merged stays merged.
- **A push** goes out under the user's name, so the card shows the commits first. A refusal stays on the card.

## Small windows

| Room | Message box | Chat list | Panel |
| --- | --- | --- | --- |
| Second pane open | name only | as it is | a tab in that pane |
| Narrow pane | name cut in the middle, then only the icon; the model and mode give way first | | a tab beside the chat's own when no pane fits |
| Window under 580 px | the same | over the work, as today | the same |

The chip always stays: it is the one that prevents a mistake.

## What the engine still has to give

1. Title and date of the last change per branch, and the branches of all chats in one call (both agreed).
2. **The state of a pull request as last seen, and when.** Without `looks` it may be "unknown" now; then the chat list could never say "open", and "how it was at 13:50" is not possible.
3. **Getting newer commits for a branch that is not open in the user's folder.** `git.pull` only does the open one. Forward only, never a merge. Until then the card says "Pull this branch first" without a button.
4. Making a pull request for any branch of the chat, not only from the newest result.

## Decided, with the doubt

- Finished branches are not in the message box's list: you cannot go on with them. They are one click away.
- No menu per branch in the chat list. Switching there is gone since the mock-ups: two places that switch are enough.
- "Control B, G" is new; no other pane key uses G.
