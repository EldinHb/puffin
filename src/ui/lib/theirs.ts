// Words of others, such as the title of a pull request. They are quotations, and can never look like words of Puffin.

/** Control, format and blank characters, also the ones that change the direction of a line. Line ends stay. */
const UNSEEN = /(?![\n\t ])[\p{Cc}\p{Cf}\p{Z}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu;

export const withoutUnseen = (text: string) => text.replace(UNSEEN, (found) => (/\p{Z}/u.test(found) ? ' ' : ''));

/** For where only a text can stand, such as the name of a row. */
export const quoted = (text: string) => `“${withoutUnseen(text).trim()}”`;

export const MOST_QUOTED = 1000;
