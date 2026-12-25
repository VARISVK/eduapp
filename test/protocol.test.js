import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isExpectedAccept, parseScoreUpdate, safeAvatar, safeText } from '../src/lib/protocol.js';

test('only bundled avatar paths are accepted', () => {
    assert.equal(safeAvatar('/avatars/female2.png'), '/avatars/female2.png');
    for (const bad of ['https://evil.example/x.png', 'x" onerror="alert(1)', undefined]) {
        assert.equal(safeAvatar(bad), '/avatars/male1.png');
    }
});

test('peer text is bounded and must be a string', () => {
    assert.equal(safeText('a'.repeat(500)).length, 60);
    assert.equal(safeText({ toString: () => 'x' }), '');
});

test('unsolicited match accepts are rejected', () => {
    const context = { sessionId: 'me', sentInvites: new Set(['friend']), isMatched: false };
    const accept = { targetId: 'me', senderId: 'friend' };
    assert.equal(isExpectedAccept(accept, context), true);
    assert.equal(isExpectedAccept({ ...accept, senderId: 'stranger' }, context), false);
    assert.equal(isExpectedAccept({ ...accept, targetId: 'other' }, context), false);
    assert.equal(isExpectedAccept(accept, { ...context, isMatched: true }), false);
});

test('score updates are taken only from the buddy and must be numeric', () => {
    const update = { sessionId: 'b', score: 10, questionIndex: 0, status: 'Answered!' };
    assert.equal(parseScoreUpdate(update, 'b').hasAnswered, true);
    assert.equal(parseScoreUpdate(update, 'c'), null);
    assert.equal(parseScoreUpdate(update, undefined), null);
    assert.equal(parseScoreUpdate({ ...update, score: '<img>' }, 'b'), null);
});
