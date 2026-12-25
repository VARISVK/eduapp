import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findUser } from '../src/lib/users.js';

function fakeClient(rows) {
    const filters = [];
    const client = {
        from: () => ({
            select: () => ({
                eq: (column, value) => ({
                    limit: async () => {
                        filters.push([column, value]);
                        return { data: rows.filter(row => row[column] === value), error: null };
                    }
                })
            })
        })
    };
    return { client, filters };
}

test('filter syntax in the identifier stays a literal value', async () => {
    const { client, filters } = fakeClient([{ gmail: 'a@x.test', phone: '1' }]);
    const hostile = 'x",id.not.is.null,gmail.eq."';
    assert.equal(await findUser(client, hostile), null);
    assert.deepEqual(filters, [
        ['gmail', hostile],
        ['phone', hostile]
    ]);
});

test('finds an account by phone and ignores an empty identifier', async () => {
    const user = { gmail: 'a@x.test', phone: '1' };
    assert.equal(await findUser(fakeClient([user]).client, '1'), user);
    assert.equal(await findUser(fakeClient([user]).client, ''), null);
});
