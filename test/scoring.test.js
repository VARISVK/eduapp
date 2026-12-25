import assert from 'node:assert/strict';
import { test } from 'node:test';
import { questionPools } from '../src/data/questions.js';
import { calculatePoints, isCorrectAnswer } from '../src/lib/scoring.js';

test('answers match ignoring case and multi-select order', () => {
    assert.equal(isCorrectAnswer({ answer: ['A', 'C'] }, ['c', 'a']), true);
    assert.equal(isCorrectAnswer({ answer: ['A', 'C'] }, 'A'), false);
    assert.equal(isCorrectAnswer({ answer: 'B' }, 'b'), true);
});

test('points reward speed and never drop below the base', () => {
    assert.equal(calculatePoints(108), 1500);
    assert.equal(calculatePoints(-5), 1000);
});

test('every question can be answered', () => {
    for (const [pool, questions] of Object.entries(questionPools)) {
        for (const q of questions) {
            const label = `${pool} question ${q.id}`;
            if (q.type === 'categorization') {
                assert.ok(
                    q.items.every(item => q.options.includes(item.answer)),
                    label
                );
            } else if (q.type === 'input') {
                assert.ok(q.answer !== undefined, label);
            } else {
                assert.ok(
                    [q.answer].flat().every(key => key in q.choices),
                    label
                );
            }
        }
    }
});
