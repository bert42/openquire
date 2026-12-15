import { type Candidate, candidate } from './text';

const HEADING_LED = /^#{1,3}\s/;

/**
 * Reads a SillyTavern chat export (JSON lines) and keeps the assistant messages that start with a heading.
 * Everything else (user turns, system messages, chatter) is ignored by design.
 * @param jsonl the chat file text; line 1 is the header
 * @throws Error naming the line when a line is not valid JSON
 */
export function parseStChat(jsonl: string): Candidate[] {
  const out: Candidate[] = [];
  const lines = jsonl.split('\n');
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() === '') continue;
    let msg: { is_user?: unknown; is_system?: unknown; mes?: unknown };
    try {
      msg = JSON.parse(lines[i]!);
    } catch {
      throw new Error(`Line ${i + 1} is not valid JSON`);
    }
    if (msg === null || typeof msg !== 'object') throw new Error(`Line ${i + 1} is not valid JSON`);
    if (msg.is_user === true || msg.is_system === true || typeof msg.mes !== 'string') continue;
    if (!HEADING_LED.test(msg.mes.trimStart())) continue;
    out.push(candidate(msg.mes.trim(), out.length));
  }
  return out;
}
