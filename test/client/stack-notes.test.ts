import { expect, test } from 'bun:test';
import { stackOffsets } from '../../src/lib/client/stack-notes';

test('notes with room stay beside their paragraph', () => {
  expect(stackOffsets([{ top: 0, height: 50 }, { top: 100, height: 50 }])).toEqual([0, 0]);
});

test('a tall note pushes the next ones down, not the text', () => {
  expect(stackOffsets([{ top: 0, height: 300 }, { top: 100, height: 50 }, { top: 200, height: 40 }, { top: 900, height: 10 }])).toEqual([0, 200, 150, 0]);
});

test('empty blocks take no room and do not move', () => {
  expect(stackOffsets([{ top: 0, height: 300 }, { top: 100, height: 0 }, { top: 250, height: 20 }])).toEqual([0, 0, 50]);
});

test('a gap is kept between stacked blocks only', () => {
  expect(stackOffsets([{ top: 0, height: 100 }, { top: 50, height: 10 }, { top: 500, height: 10 }], 8)).toEqual([0, 58, 0]);
});
