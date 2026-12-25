export const QUESTION_SECONDS = 108;
export const WRONG_ANSWER_PENALTY = 500;

/** `choice` is a string, or an array of keys for multi-select questions. */
export function isCorrectAnswer(question, choice) {
    const normalise = value =>
        [value]
            .flat()
            .map(v => String(v).toLowerCase())
            .sort();
    return JSON.stringify(normalise(choice)) === JSON.stringify(normalise(question.answer));
}

export function calculatePoints(secondsLeft) {
    return Math.round(1000 + (Math.max(0, secondsLeft) / QUESTION_SECONDS) * 500);
}
