/**
 * Shows characters that a person cannot see, or that change the order of others, by their number.
 * Without this, a command in an approval can look like another one.
 */
export const visible = (text: string) =>
  text.replace(/\p{C}|\p{Z}|\p{Default_Ignorable_Code_Point}|\u2800/gu, (character) =>
    ' \n\t\uFE0F'.includes(character) ? character : `⟨U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`,
  );
