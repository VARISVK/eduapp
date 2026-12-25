const TABLE = 'study_buddy_users';
const PROFILE_COLUMNS = 'id, name, gmail, phone, paper, last_score, institute, gender';

/**
 * Looks an account up by Gmail, then by phone. The identifier is only ever
 * passed as a filter value, never spliced into a PostgREST filter expression.
 */
export async function findUser(client, identifier) {
    if (!identifier) return null;
    for (const column of ['gmail', 'phone']) {
        const { data, error } = await client
            .from(TABLE)
            .select(PROFILE_COLUMNS)
            .eq(column, identifier)
            .limit(1);
        if (error) throw error;
        if (data?.length) return data[0];
    }
    return null;
}

export async function createUser(client, profile) {
    const { data, error } = await client.from(TABLE).insert([profile]).select('id');
    if (error) throw error;
    if (!data?.[0]) throw new Error('Account was not returned after insert');
    return data[0];
}

export async function saveFinalScore(client, userId, score) {
    const { error } = await client.from(TABLE).update({ final_score: score }).eq('id', userId);
    if (error) throw error;
}
