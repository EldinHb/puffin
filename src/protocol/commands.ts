// Commands that Puffin shows for a person or an agent to run in a terminal.

/** As one word of a command. A name of a branch, also of somebody else, can have characters that a shell reads as something else. */
export const shellWord = (text: string) => (/^[\w./][\w@%+=:,./-]*$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`);

/**
 * Makes branches again from the refs under which Puffin kept the commits of removed ones, one command for each. Each gets a name of its own,
 * and none moves a branch that is there: a name that is taken is refused. While the branch is still on this computer, the name gets
 * "-removed".
 */
export function backCommands(name: string, kept: readonly string[], isStillHere: boolean): string[] {
  const free = isStillHere ? `${name}-removed` : name;
  return kept.map((ref, index) => {
    const as = index ? `${free}-${index + 1}` : free;
    // `git branch` reads a name that begins with "-" as an option. The empty last word makes `update-ref` refuse a name that is taken, as `git branch` does.
    return as.startsWith('-') ? `git update-ref ${shellWord(`refs/heads/${as}`)} ${shellWord(ref)} ''` : `git branch ${shellWord(as)} ${shellWord(ref)}`;
  });
}
