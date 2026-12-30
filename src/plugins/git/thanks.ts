// Whether what somebody wrote with an approval asks for nothing. No agent judges this, because a merge can follow from it:
// every word has to be on the list below. Anything else counts as asking, also when it is only praise in other words.

/** Longer than this nobody only says thanks. */
const LONGEST = 200;

/** English and Dutch. No verb that can ask for something, nothing that says no, and nothing that takes a word back, such as "but". */
const WORDS = new Set(`
  a all an and approved approve approving are awesome brilliant clean clear congrats cool everything excellent fantastic fine from go good great happy i is it job lgtm looking looks look love
  lovely me my nice now of ok okay perfect really side ship shipit so solid super sweet thank thanks that the there this thx to top ty very well wonderful work works yes you your
  akkoord alles bedankt dank dankjewel dankje deze dit een en er erg fijn gaaf gedaan ga goed goede goedgekeurd heel helemaal hier hoor ik is ja je jouw keurig lekker mij mooi mooie netjes prima
  strak top uit uitstekend vind voor wel werk ziet zo
`.trim().split(/\s+/));

/** With the short names that GitHub makes them of, a smile, and the end of "that's". */
const GLAD = /👍|👌|👏|🙌|🙏|💪|🤝|🎉|🎊|🥳|🚀|✅|✔|💯|🔥|✨|⭐|🌟|🏆|🚢|🐿|❤|💚|💙|💜|🧡|😀|😃|😄|😁|😊|🙂|😍|🤩|😎|[\u{1F3FB}-\u{1F3FF}]|\u{FE0F}|:(?:\+1|thumbsup|ok_hand|clap|raised_hands|pray|muscle|handshake|tada|confetti_ball|partying_face|rocket|white_check_mark|heavy_check_mark|100|fire|sparkles|star|star2|trophy|ship|shipit|heart|green_heart|smile|smiley|blush|slightly_smiling_face|heart_eyes|star_struck|sunglasses):|\+1\b|[:;]-?\)|['’]s\b/gu;

/** At the start of a part of a sentence. It can be a question, also without its mark. */
const ASKS = /^(is|are|vind (je|jij|jullie))\b/;
/** Words of the list that ask for work in an order, such as "clean this", "approve that" or "werk dit uit". */
const ORDERS = /\bapprove (this|that|it|all|everything|the|my|your|mine|deze|dit|een|alles|mij)\b|\b(clean|clear|perfect|cool) (this|that|it|all|everything|the|my|your)\b|\b(work|look) (this|that|it|there)\b|^werk\b|\bwerk (dit|dat|deze|die|het|alles|er|je|jouw)\b/;

/** Where the user themselves is named, once it is found. No login can be written so. */
const NAMED = '\uE000';

/** `me`: the user may be named in it. */
export function asksNothing(text: string, me: string): boolean {
  if (text.length > LONGEST) return false;
  const named = text.replace(GLAD, ' ').toLowerCase().replaceAll(NAMED, '?').replace(new RegExp(`@${me.toLowerCase()}(?![\\w-])`, 'g'), ` ${NAMED} `);
  // Marks that only change how words look go first, or "**Clean** this" would not read as the order that it is.
  const said = named.replace(/\r\n?/g, '\n').replace(/[*_()-]+/g, ' ');
  const words = said.split(/[\s.,!…;]+/).filter(Boolean);
  // A line can break in the middle of a sentence, and a name can stand before what is asked, or in the middle of it.
  // So each of them can begin a sentence, and that one goes on over those after it.
  const parts = said.replace(/\n\s*\n/g, '.').split(/[.!?…;:,]+/).flatMap((part) => {
    const pieces = part.split(/[\n\uE000]/);
    return pieces.map((_, at) => pieces.slice(at).join(' ').trim().replace(/\s+/g, ' '));
  });
  return !parts.some((part) => ASKS.test(part) || ORDERS.test(part)) && words.every((word) => word === NAMED || WORDS.has(word));
}
