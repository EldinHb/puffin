// What looks like a key or a password in a text. No list is complete, so this only keeps what is
// there by accident out of what others get. It is no wall against somebody who wants to hide one.

export const KEYS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY/, /\b(gh[pousr]_|github_pat_)\w{20,}/, /\bglpat-[\w-]{20,}/, /\b(AKIA|ASIA)[A-Z0-9]{16}\b/, /\bxox[abeoprs]-[\w-]{10,}/, /\bsk-[\w-]{20,}/, /\bAIza[\w-]{35}/, /\bnpm_\w{36}/, /\bpypi-[\w-]{50,}/,
  /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\./, /\b[rs]k_(live|test)_\w{16,}/, /\bhf_\w{30,}/, /:\/\/[^\s/:@]+:[^\s/@]{6,}@/, /\bAGE-SECRET-KEY-1\w+/, /AccountKey=[\w+/=]{20,}/,
];

const HIDDEN = '(hidden)';
const NAME = String.raw`[\w.-]{0,40}(?:passw(?:or)?d|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|cookie|csrf|xsrf|auth(?!or(?!i[sz]))|(?<![a-z])(?:pwd|jwt|sid|otp|cvc|cvv|session(?:[_-]?id)?)(?![a-z]))[\w.-]{0,40}`;
const isSecretName = new RegExp(`^${NAME}$`, 'i');
const REST: [RegExp, string][] = [
  [/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[^]*?(-----END \1-----|$)/g, HIDDEN],
  [/\b(Bearer|Basic|Digest)\s+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  [/(:\/\/)[^\s/@]+@/g, `$1${HIDDEN}@`],
  [/\beyJ[\w-]{10,}\.[\w-]+(\.[\w-]*)?/g, HIDDEN],
  // "name": "value", also in a text that is itself written as text, and name: 'value'.
  [new RegExp(`("${NAME}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*("|$)`, 'gi'), `$1"${HIDDEN}"`],
  [new RegExp(`(\\\\"${NAME}\\\\"\\s*:\\s*)\\\\".*?(\\\\"|$)`, 'gi'), `$1\\"${HIDDEN}\\"`],
  [new RegExp(`(\\b${NAME}\\s*[:=]\\s*)(?:"(?:[^"\\\\]|\\\\.)*(?:"|$)|'(?:[^'\\\\]|\\\\.)*(?:'|$))`, 'gi'), `$1${HIDDEN}`],
  // As in an address, a form or a file with settings.
  [new RegExp(`((?:^|[?&;#\\s])${NAME}=)[^&;\\s"'<>]+`, 'gim'), `$1${HIDDEN}`],
];

/** The same text without what looks like a key. Do this before a text is cut, or half a key is not known as one. */
export function withoutKeys(text: string): string {
  const all = [...REST, ...KEYS.map((one): [RegExp, string] => [new RegExp(one.source, `${one.flags}g`), HIDDEN])];
  return all.reduce((left, [pattern, by]) => left.replace(pattern, by), text);
}

/** Whether what has this name, such as a header, is not for others. */
export const isSecret = (name: string) => isSecretName.test(name) || /^x-[\w-]*(key|signature)$/i.test(name);
