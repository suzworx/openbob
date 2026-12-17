/**
 * Speech guard (I-42.2-fix9): Bob never says a Pictionary word while it is in play.
 * Trigger: voice/turn/generate.ts generateReply, after the game guard and before TTS, reply_text and the save.
 * Steps: 1. read the word still in play once the turn's tools ran (the game scope's secret()). 2. replace every run of
 *   the reply's words that names it (guessMatches: the word or a simple plural) with "the secret word".
 * Outcome: the reply text the turn speaks, shows and stores. A turn whose judge closed the round (a right guess), a
 *   reveal, or no game reads no word, so the reply is unchanged and Bob can say it.
 * Journal: v2.game_guard_replaced { reason: 'secret_word', redacted: 1 } through the caller's journal; never the word.
 */
import { guessMatches } from '@bob/ai';

/** What a redacted run of words becomes. */
const SECRET_STAND_IN = 'the secret word';

/** Longest run of words checked against the word ("ice cream", "rain bow"). */
const MAX_RUN = 4;

type SecretJournal = (event: string, fields: Record<string, string | number>) => void;

/** `text` with every run of words naming `word` replaced by SECRET_STAND_IN, and whether any was. */
export function redactSecretWord(text: string, word: string): { text: string; redacted: boolean } {
  // Odd indices are words, even ones the separators between them.
  const parts = text.split(/([\p{L}\p{N}'-]+)/u);
  let redacted = false;
  for (let i = 1; i < parts.length; i += 2) {
    for (let len = Math.min(MAX_RUN, Math.floor((parts.length - 1 - i) / 2) + 1); len >= 1; len--) {
      const end = i + 2 * (len - 1);
      const run = parts.slice(i, end + 1).filter((_, k) => k % 2 === 0).join('');
      if (!guessMatches(run, word)) continue;
      // A leading article goes with it: "a cat" reads "the secret word", never "a the secret word".
      const start = i >= 3 && /^(?:a|an|the)$/iu.test(parts[i - 2] ?? '') ? i - 2 : i;
      const first = parts[start] ?? '';
      parts.splice(start, end - start + 1, /^\p{Lu}/u.test(first) ? 'The secret word' : SECRET_STAND_IN);
      i = start;
      redacted = true;
      break;
    }
  }
  return { text: parts.join(''), redacted };
}

/** The reply with the word in play redacted; unchanged with no game, no word, or a word closed this turn. */
export async function guardSecretWord(
  text: string, secret: (() => string | null | Promise<string | null>) | undefined, journal: SecretJournal,
): Promise<string> {
  if (secret === undefined || text === '') return text;
  const word = await Promise.resolve(secret()).catch(() => null);
  if (word === null) return text;
  const out = redactSecretWord(text, word);
  if (out.redacted) journal('v2.game_guard_replaced', { reason: 'secret_word', redacted: 1 });
  return out.text;
}
