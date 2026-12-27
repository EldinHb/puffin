/** Without regard to capitals, as a disk of macOS has it. `*` stays in one folder and `**` does not; a folder stands for all that is in it. */
export function globOf(text: string): RegExp {
  const plain = text.replace(/^\.?\/+/, '').replace(/\/+$/, '');
  const inside = plain.split(/(\*\*\/|\*\*|\*|\?)/).map((part) => ({ '**/': '(.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[part] ?? part.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('');
  return new RegExp(`^${inside}(/.*)?$`, 'iu');
}
