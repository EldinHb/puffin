#!/bin/sh
# Can we accept agent work and take checkpoints without ever touching the user's uncommitted changes?
set -eu
export GIT_AUTHOR_NAME=spike GIT_AUTHOR_EMAIL=spike@example.invalid GIT_COMMITTER_NAME=spike GIT_COMMITTER_EMAIL=spike@example.invalid
D=$(mktemp -d); trap 'rm -rf "$D"' EXIT; cd "$D"; git init -q -b main user; cd user
printf 'one\n' > a.txt; printf 'one\n' > b.txt; git add .; git commit -qm start
git worktree add -q -b puffin/t1 ../t1; git worktree add -q -b puffin/t2 ../t2
printf 'agent\n' > ../t1/a.txt; git -C ../t1 commit -qam 'agent 1'
printf 'other\n' > ../t2/a.txt; git -C ../t2 commit -qam 'agent 2'
printf 'my own edit\n' > b.txt; printf 'my new file\n' > mine.txt; git add mine.txt   # dirty, staged and unstaged
state() { git status --porcelain | tr '\n' ';'; cat b.txt mine.txt | tr '\n' ';'; }
snap() { I=$(mktemp); cp "$(git rev-parse --git-path index)" "$I"; GIT_INDEX_FILE=$I git add -A; T=$(GIT_INDEX_FILE=$I git write-tree); rm -f "$I"; C=$(git commit-tree "$T" -p HEAD -m checkpoint); git update-ref "refs/puffin/checkpoints/$1" "$C"; }
accept() { T=$(git merge-tree --write-tree --name-only main "$1") || { echo "  conflict found without touching any file: $(echo "$T" | sed -n 2p)"; return 1; }
  C=$(git commit-tree "$T" -p main -p "$1" -m "Accept $1"); git merge -q --ff-only "$C" 2>&1 | sed 's/^/  git: /' | head -2; [ "$(git rev-parse main)" = "$C" ]; }

B=$(state); snap 1; [ "$B" = "$(state)" ] && echo "1 checkpoint with staged, unstaged and new files: user's state unchanged"
git show refs/puffin/checkpoints/1:mine.txt | grep -q 'my new file' && echo "  and it holds the new file"
accept puffin/t1 && [ "$(cat a.txt)" = agent ] && [ "$B" = "$(state)" ] && echo "2 accept next to uncommitted work in other files: a.txt updated, user's changes intact"
accept puffin/t2 || echo "3 second agent clashes with the first: main unchanged, a.txt still '$(cat a.txt)'"
git -C ../t2 reset -q --hard main; printf 'agent too\n' > ../t2/b.txt; git -C ../t2 commit -qam 'agent 2b'
M=$(git rev-parse main); accept puffin/t2 || { [ "$M" = "$(git rev-parse main)" ] && [ "$B" = "$(state)" ] && echo "4 user is editing the same file: refused, main and the user's edit intact"; }
printf 'broken\n' > ../t1/a.txt; printf 'x\n' > ../t1/new.txt; (cd ../t1; snap t1-bad; git restore --source=refs/puffin/checkpoints/1 --staged --worktree -- a.txt; rm new.txt); echo "5 rewind in the agent's worktree: a.txt is '$(cat ../t1/a.txt)', and the state before it is kept too: '$(git show refs/puffin/checkpoints/t1-bad:a.txt)'"
