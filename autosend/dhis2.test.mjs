import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readKey } from '../app/src/api/datastore.js'
import { authHeader, createDhis2 } from './dhis2.mjs'

const fake = (status, body) => {
    const calls = []
    const fetch = async (url, options) => {
        calls.push({ url: new URL(url), ...options })
        return new Response(body === undefined ? null : JSON.stringify(body), { status })
    }
    return { calls, dhis2: createDhis2({ baseUrl: 'https://x.org/dhis/', token: 'd2pat_abc', fetch }) }
}

test('logs in with a token, or a username and password, never with nothing', () => {
    assert.equal(authHeader({ token: 't' }), 'ApiToken t')
    assert.equal(authHeader({ username: 'a', password: 'b' }), `Basic ${btoa('a:b')}`)
    assert.throws(() => authHeader({}), /DHIS2_TOKEN/)
})

test('engine.query adds the login and the parameters, one per value', async () => {
    const { calls, dhis2 } = fake(200, { organisationUnits: [] })
    await dhis2.engine.query({ list: { resource: 'organisationUnits', params: { filter: ['a', 'b'], paging: false } } })
    assert.equal(calls[0].url.pathname, '/dhis/api/organisationUnits')
    assert.deepEqual(calls[0].url.searchParams.getAll('filter'), ['a', 'b'])
    assert.equal(calls[0].headers.Authorization, 'ApiToken d2pat_abc')
    assert.equal(calls[0].redirect, 'manual')
})

test('a missing dataStore key reads as the fallback, as in the app', async () => {
    const { dhis2 } = fake(404, { httpStatusCode: 404, message: 'Key not found' })
    assert.deepEqual(await readKey(dhis2.engine, 'settings', { none: true }), { none: true })
})

test('a refused login is explained', async () => {
    const { dhis2 } = fake(401, { httpStatusCode: 401 })
    await assert.rejects(dhis2.me(), /refused the automatic sender’s login/)
})

test('post reads the summary DHIS2 sends with a 409', async () => {
    const { calls, dhis2 } = fake(409, {
        httpStatusCode: 409,
        response: { importCount: { imported: 0, updated: 0, ignored: 2 }, conflicts: [{ value: 'Period locked' }] },
    })
    const summary = await dhis2.post({ dataValues: [] }, true)
    assert.deepEqual(summary, { imported: 0, updated: 0, ignored: 2, problems: ['Period locked'] })
    assert.equal(calls[0].url.searchParams.get('dryRun'), 'true')
    assert.equal(calls[0].method, 'POST')
})
