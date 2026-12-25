const LONGEST_NAME = 120;

/** What a site calls a file, as only a name: it says no place, is not hidden, and looks like what it is. */
export function fileName(given: string): string {
  const [name = ''] = given.split(/[/\\]/).slice(-1);
  const clean = name.replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, '').replace(/[\p{Z}:]+/gu, ' ').replace(/^[. ]+|[. ]+$/g, '');
  const [, ending = ''] = /.(\.[^.\s]{1,15})$/u.exec(clean) ?? [];
  const start = [...clean.slice(0, clean.length - ending.length)].slice(0, LONGEST_NAME).join('').trim();
  return `${start || 'download'}${ending}`;
}
