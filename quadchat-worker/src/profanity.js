import entries from "./profanity-en.json";

// Vendored from https://github.com/dsojevic/profanity-list (MIT); see
// profanity-list-LICENSE.txt. "*" in the source means repeat the prior letter.
// Match whole whitespace-delimited chunks, not substrings of innocent words.
const alternatives = entries.flatMap(({ match }) => match.split("|"))
  .sort((a, b) => b.length - a.length)
  .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, (char) => char === "*" ? "+" : `\\${char}`)
    .replace(/ +/g, "\\s+"));
const profanityPattern = new RegExp(
  `(?<!\\S)[^\\p{L}\\p{N}\\s]*(${alternatives.join("|")})[^\\p{L}\\p{N}\\s]*(?=\\s|$)`,
  "giu"
);

export function findListedProfanity(text) {
  return [...new Set(Array.from(text.matchAll(profanityPattern), (match) => match[1].toLowerCase()))];
}
