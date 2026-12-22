import { startMockOpenAI, type MockReply } from '../test/helpers/mock-openai';
import { BUILDER_INSTRUCTION } from '../src/lib/server/builder/prompts';
import { PLAN_INSTRUCTION } from '../src/lib/server/plan/prompts';
import { CAST_INSTRUCTION } from '../src/lib/server/castsuggest/prompts';
import { SUMMARY_INSTRUCTION } from '../src/lib/server/summaries/prompts';
import { MAP_INSTRUCTION, PEOPLE_INSTRUCTION, THEMES_INSTRUCTION } from '../src/lib/server/storymap/prompts';
import { SCENE_INSTRUCTION } from '../src/lib/server/pictures/scene';
import { CAST_PEOPLE, CAST_REPLY, EDITOR_FINDINGS, NOTES_REPLY, PLAN_DIRECTIONS, PORTRAIT_PNG_B64, REWRITE_REPLY } from './fixtures';

/** Port the e2e mock provider listens on. */
export const MOCK_PORT = 4398;

const MODELS = [
  { id: 'mock-small' },
  { id: 'mock-large', context_length: 32000 },
  { id: 'Mock-Alpha' },
  { id: 'mock-editor', context_length: 32000 },
  { id: 'mock-editor-none', context_length: 32000 },
  { id: 'mock-editor-fenced', context_length: 32000 },
  { id: 'mock-editor-garbage', context_length: 32000 },
  { id: 'mock-editor-slow', context_length: 32000 },
];
const USAGE = { prompt_tokens: 120, completion_tokens: 30 };

/**
 * Text of the last user message of a chat request body.
 * @param body parsed request body
 */
function lastUserText(body: any): string {
  const msgs: any[] = Array.isArray(body?.messages) ? body.messages : [];
  const last = [...msgs].reverse().find((m) => m?.role === 'user');
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  return Array.isArray(last.content) ? last.content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
}

/**
 * Text of the first system message of a chat request body.
 * @param body parsed request body
 */
function systemText(body: any): string {
  const msgs: any[] = Array.isArray(body?.messages) ? body.messages : [];
  const system = msgs.find((m) => m?.role === 'system');
  if (!system) return '';
  if (typeof system.content === 'string') return system.content;
  return Array.isArray(system.content) ? system.content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
}

/**
 * Whether the request is a plan ask: one of its messages holds the plan instruction (it travels in the user message).
 * @param body parsed chat request body
 */
function isPlanAsk(body: any): boolean {
  const msgs: any[] = Array.isArray(body?.messages) ? body.messages : [];
  return msgs.some((m) => {
    const text = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
    return text.includes(PLAN_INSTRUCTION.slice(0, 60));
  });
}

/**
 * The fixed sheet the mock's builder replies with. Stable so the browser tests can name its fields.
 */
export const BUILDER_SHEET = {
  name: 'Maren Voss',
  tags: ['lighthouse', 'poems', 'gruff', 'solitary'],
  personality:
    'Maren Voss has kept the light at Harrow Point for nineteen years, and she keeps it the way her father did: lamps trimmed before dawn, brass polished even when no one will see it. She talks to the gulls and apologises to them when she forgets. Twice a week she rows to the mainland for supplies and finds a reason to turn back before the market. In the drawer under the chart table she keeps forty years of poems written on the backs of tide tables, none of them shown to anyone. She is stubborn about small rules and careless about large ones, and she would rather be thought rude than be thanked.',
  looks:
    'A woman of fifty-two, short and weathered, with a square sunburnt face, grey eyes narrowed against wind, and wiry grey hair cut short. Oilskin jackets over thick wool sweaters, salt-stained boots, a rope burn across one palm. She stands with her weight on one hip.',
  voice:
    'She speaks slowly, in short flat sentences, with long pauses where other people would put pleasantries. She clips the ends of her words and never asks a question she does not want answered. "The lamp\'s lit. That\'s all you need." "I don\'t take company, but the kettle\'s on."',
};

/** The fixed scene the mock co-author writes for a story picture. */
export const SCENE_REPLY =
  'A lamp room high above a grey sea at the end of the day, rain streaking the curved glass, the great brass lens catching the last copper light, an oil can and a folded chart on the iron sill, gulls wheeling far off over the swell.';

/** The mock builder's sheet as one JSON reply. */
export const BUILDER_SHEET_JSON = JSON.stringify(BUILDER_SHEET, null, 2);

/** One streamed content chunk. */
const content = (text: string) => ({ choices: [{ delta: { content: text } }] });

/** A streamed reply carrying the text in two chunks, after an optional pause. */
const streamed = (text: string, delayMs = 0): MockReply => ({
  stream: [...(delayMs ? [{ delayMs }] : []), content(text.slice(0, 20)), content(text.slice(20)), { usage: USAGE, choices: [] }, '[DONE]'],
});

const FINDINGS_JSON = JSON.stringify({ findings: EDITOR_FINDINGS }, null, 2);
const NOTES_JSON = JSON.stringify({ suggestions: NOTES_REPLY }, null, 2);
const CAST_JSON = JSON.stringify({ suggestions: CAST_REPLY }, null, 2);

/**
 * The editor's check reply for an editor model id, or null for any other model: mock-editor the four EDITOR_FINDINGS,
 * mock-editor-none none (after a line of reasoning), mock-editor-fenced the four in a code fence among prose, mock-editor-garbage no JSON at all,
 * mock-editor-slow the four after 3 s.
 * @param model the request's model id
 */
function editorReply(model: unknown): MockReply | null {
  switch (model) {
    case 'mock-editor':
      return streamed(FINDINGS_JSON);
    case 'mock-editor-none':
      return { stream: [{ choices: [{ delta: { reasoning_content: 'Weighed the oil can and let it stand.' } }] }, content('{"findings":[]}'), { usage: USAGE, choices: [] }, '[DONE]'] };
    case 'mock-editor-fenced':
      return streamed(`Here is what I found.\n\n\`\`\`json\n${FINDINGS_JSON}\n\`\`\`\n\nThat is all.`);
    case 'mock-editor-garbage':
      return streamed('I could not do that.');
    case 'mock-editor-slow':
      return streamed(FINDINGS_JSON, 3000);
    default:
      return null;
  }
}

/**
 * Chooses the mock reply: a story picture's scene request with SCENE_REPLY; a cast run (its last user message holds the
 * cast instruction) by the editor model id (mock-editor the CAST_REPLY suggestions, mock-editor-people the CAST_PEOPLE and no suggestions, mock-editor-none none,
 * mock-editor-garbage prose, mock-editor-slow CAST_REPLY after 3 s); a notes run (its last user message carries the suggestions instruction) by the editor model
 * id (mock-editor the five NOTES_REPLY suggestions, mock-editor-none none after reasoning, mock-editor-garbage prose,
 * mock-editor-slow the five after 3 s); an editor check by its model id (see editorReply); a rewrite request (its last
 * user message holds the <<<REWRITE marker) with REWRITE_REPLY, paused when it also holds SLOW; otherwise by keyword in
 * the last user message: SLOW (12 s pause), LONGPAUSE (20 s pause, longer than the stream's 15 s keep-alive), FAIL, HTML, THINK,
 * else a short chapter.
 * A chapter summary request is answered first of all (see below), whatever its chapter holds.
 * @param body parsed chat request body
 */
export function replyFor(body: any): MockReply {
  // a chapter summary (its system message ends with the summary instruction): "Summary of chapter <n>.", after 2.5 s when
  // the chapter holds [slowsum], a failure when it holds [failsum]
  if (String(body?.messages?.[0]?.content ?? '').includes(SUMMARY_INSTRUCTION)) {
    const asked = lastUserText(body);
    if (asked.includes('[failsum]')) return { status: 500, json: { error: { message: 'mock exploded' } } };
    const n = /# Chapter (\d+)/.exec(asked)?.[1] ?? '?';
    return streamed(`Summary of chapter ${n}.`, asked.includes('[slowsum]') ? 2500 : 0);
  }
  // the story map's chapter facts: a failure when the chapter holds [failmap], prose when [garblemap], 2.5 s late
  // when [slowmap], else the mock facts for chapter <n>
  const system = String(body?.messages?.[0]?.content ?? '');
  if (system.includes(MAP_INSTRUCTION)) {
    const asked = lastUserText(body);
    if (asked.includes('[failmap]')) return { status: 500, json: { error: { message: 'mock exploded' } } };
    if (asked.includes('[garblemap]')) return streamed('I could not do that.');
    const n = Number(/# Chapter (\d+)/.exec(asked)?.[1] ?? 1);
    return streamed(
      JSON.stringify({ tension: (n % 10) + 1, mood: 'tense', place: `Place ${n}`, event: `Event of chapter ${n}.`, people: ['Jorren', `Guest ${n}`] }),
      asked.includes('[slowmap]') ? 2500 : 0,
    );
  }
  // the story map's themes: one theme over the first two chapters
  if (system.includes(THEMES_INSTRUCTION)) {
    return streamed(JSON.stringify({ themes: [{ name: 'First stretch', from: 1, to: 2 }] }));
  }
  // the story map's Circle: every listed person judged the same way, by their place in the list
  if (system.includes(PEOPLE_INSTRUCTION)) {
    const names = [...lastUserText(body).matchAll(/^- (.+) \(chapters? [\d, ]+\)$/gm)].map((m) => m[1]!);
    return streamed(JSON.stringify({ people: names.map((name, i) => ({ name, bond: 5 - (i % 5), side: ['with', 'against', 'both', 'neither'][i % 4], words: `met on the road ${i + 1}` })) }));
  }
  // FAIL also keys on the model id: the connection test sends a fixed prompt, so a model named FAIL is how it is failed.
  const text = `${lastUserText(body)} ${typeof body?.model === 'string' ? body.model : ''}`;
  if (text.includes('FAIL')) return { status: 500, json: { error: { message: 'mock exploded' } } };
  // a story picture's scene request (its user message ends with the scene instruction)
  if (lastUserText(body).includes(SCENE_INSTRUCTION)) {
    const asked = lastUserText(body);
    // [slow] holds the scene 4 s; [slowpic] and [failpic] ride along in the scene, so the picture prompt carries the image mock's own markers
    const scene = SCENE_REPLY + (asked.includes('[slowpic]') ? ' [slow]' : '') + (asked.includes('[failpic]') ? ' [fail]' : '');
    return streamed(scene, asked.includes('[slow]') ? 4000 : 0);
  }
  if (systemText(body).startsWith(BUILDER_INSTRUCTION)) {
    if (lastUserText(body).includes('[unreadable]')) return streamed('I could not turn that into a sheet.');
    if (lastUserText(body).includes('[slow]')) return streamed(BUILDER_SHEET_JSON, 6000);
    return streamed(BUILDER_SHEET_JSON);
  }
  if (isPlanAsk(body)) {
    const directions = JSON.stringify(PLAN_DIRECTIONS);
    if (lastUserText(body).includes('[unreadable]')) return streamed('I cannot plan this.');
    // the writer that writes the chapter instead of directions
    if (lastUserText(body).includes('[prose]')) return streamed('# Chapter Four · Fog\n\n' + 'The fog came in over the causeway and Mara counted the stones by touch. '.repeat(8));
    if (lastUserText(body).includes('[slow]')) return streamed(directions, 6000);
    return streamed(directions);
  }
  if (lastUserText(body).includes(CAST_INSTRUCTION)) {
    if (body?.model === 'mock-editor') return streamed(CAST_JSON);
    if (body?.model === 'mock-editor-people') return streamed(JSON.stringify({ suggestions: [], people: CAST_PEOPLE }, null, 2));
    if (body?.model === 'mock-editor-slow') return streamed(CAST_JSON, 3000);
    if (body?.model === 'mock-editor-garbage') return streamed('I could not do that.');
    if (body?.model === 'mock-editor-none')
      return {
        stream: [
          { choices: [{ delta: { reasoning_content: 'The sheets already hold what this chapter changes.' } }] },
          content('{"suggestions":[]}'),
          { usage: USAGE, choices: [] },
          '[DONE]',
        ],
      };
  }
  const notesRun = lastUserText(body).includes('"suggestions"');
  if (notesRun) {
    if (body?.model === 'mock-editor') return streamed(NOTES_JSON);
    if (body?.model === 'mock-editor-slow') return streamed(NOTES_JSON, 3000);
    if (body?.model === 'mock-editor-garbage') return streamed('I could not do that.');
    if (body?.model === 'mock-editor-none')
      return {
        stream: [
          { choices: [{ delta: { reasoning_content: 'The notes already hold what this chapter changes.' } }] },
          content('{"suggestions":[]}'),
          { usage: USAGE, choices: [] },
          '[DONE]',
        ],
      };
  }
  const editor = editorReply(body?.model);
  if (editor) return editor;
  if (text.includes('<<<REWRITE')) {
    if (!text.includes('SLOW')) return streamed(REWRITE_REPLY);
    return { stream: [content('The boots came down the iron stair, '), { delayMs: 12000 }, content(REWRITE_REPLY.slice('The boots came down the iron stair, '.length)), { usage: USAGE, choices: [] }, '[DONE]'] };
  }
  if (text.includes('LONGPAUSE')) {
    return { stream: [content('Before the pause. '), { delayMs: 20000 }, content('After the pause.'), { usage: USAGE, choices: [] }, '[DONE]'] };
  }
  if (text.includes('SLOW')) {
    return { stream: [content('Chapter text part one. '), { delayMs: 12000 }, content('Part two.'), { usage: USAGE, choices: [] }, '[DONE]'] };
  }
  if (text.includes('HTML')) {
    return {
      stream: [content('<script>window.__pwned=1</script>\n\n**bold** [x](javascript:alert(1))'), { usage: USAGE, choices: [] }, '[DONE]'],
    };
  }
  if (text.includes('THINK')) {
    return {
      stream: [
        { choices: [{ delta: { reasoning_content: 'Weighing the options. ' } }] },
        { choices: [{ delta: { reasoning_content: 'Settled on a plan.' } }] },
        content('Thought-through answer.'),
        { usage: { ...USAGE, completion_tokens_details: { reasoning_tokens: 42 } }, choices: [] },
        '[DONE]',
      ],
    };
  }
  // a draft of real sentences that repeat (the banned phrases spec counts and marks them)
  if (text.includes('[fogprose]')) return streamed('# Chapter Four · Fog\n\n' + 'The fog came in over the causeway and Mara counted the stones by touch. '.repeat(8));
  return { stream: [content('# Chapter Four · Mock\n\n'), content('Generated '), content('body.'), { usage: USAGE, choices: [] }, '[DONE]'] };
}

/** Starts the mock OpenAI-compatible provider on MOCK_PORT. */
export function startMock() {
  return startMockOpenAI({
    port: MOCK_PORT,
    models: MODELS,
    // A key sent by the tests decides the model-list answer: refused, not a list, or never (the test's own timeout).
    modelsReply: (headers) => {
      const auth = headers.authorization;
      if (auth === 'Bearer bad-key') return { status: 401, json: { error: { message: 'No auth credentials found' } } };
      if (auth === 'Bearer odd-key') return { status: 200, json: { nope: true } };
      if (auth === 'Bearer slow-key') return { hang: true };
      return null;
    },
    chat: (body) => {
      const r = replyFor(body);
      // a non-streaming request (the connection test) gets plain JSON instead of an event stream
      if (body?.stream !== true && 'stream' in r) return { status: 200, json: { choices: [{ message: { content: 'ok' } }], usage: USAGE } };
      return r;
    },
    images: (body) => {
      const prompt = typeof body?.prompt === 'string' ? body.prompt : '';
      if (prompt.includes('[fail]')) return { status: 404, json: { error: { message: 'no images endpoint' } } };
      if (prompt.includes('[bad]')) return { status: 200, json: { data: [{}] } };
      if (prompt.includes('[slow]')) return { status: 200, json: { data: [{ b64_json: PORTRAIT_PNG_B64 }] }, delayMs: 6000 };
      return { status: 200, json: { data: [{ b64_json: PORTRAIT_PNG_B64 }] }, delayMs: 150 };
    },
  });
}
