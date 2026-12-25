// Everything received over the public Realtime channel is written by other
// clients, so it is checked here before the app uses it.

const DEFAULT_AVATAR = '/avatars/male1.png';
const AVATAR_PATTERN = /^\/avatars\/(male|female)[1-3]\.png$/;

export function safeAvatar(value) {
    return typeof value === 'string' && AVATAR_PATTERN.test(value) ? value : DEFAULT_AVATAR;
}

export function safeText(value, maxLength = 60) {
    return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

/** A match-accept only counts if we invited its sender and are not already matched. */
export function isExpectedAccept(payload, { sessionId, sentInvites, isMatched }) {
    return !isMatched && payload?.targetId === sessionId && sentInvites.has(payload.senderId);
}

/** Returns the buddy's progress, or null if the message is not a valid update from them. */
export function parseScoreUpdate(payload, buddySessionId) {
    if (!buddySessionId || payload?.sessionId !== buddySessionId) return null;
    const { score, questionIndex, status, lastAnswerStatus } = payload;
    if (!Number.isFinite(score) || !Number.isInteger(questionIndex)) return null;
    return {
        score,
        questionIndex,
        hasAnswered: status === 'Answered!',
        lastAnswerStatus: ['correct', 'wrong'].includes(lastAnswerStatus) ? lastAnswerStatus : null
    };
}
