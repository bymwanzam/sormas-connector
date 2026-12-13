import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readDataValues } from './dataValues.js'

const answers = (...list) => {
    const urls = []
    const fetch = async (url) => {
        urls.push(new URL(url))
        const [status, body] = list[Math.min(urls.length, list.length) - 1]
        return new Response(body, { status })
    }
    return { fetch, urls }
}
const read = (fetch, units = ['a']) =>
    readDataValues({ baseUrl: 'https://x.org/dhis/', dataSet: 'ds', period: '2026W49', units, fetch })

test('no values yet: an empty body (DHIS2 2.42) or an empty object (2.43)', async () => {
    assert.deepEqual(await read(answers([200, '']).fetch), [])
    assert.deepEqual(await read(answers([200, '{}']).fetch), [])
})

test('asks for 50 units at a time, each named separately, and joins the answers', async () => {
    const units = Array.from({ length: 120 }, (_, i) => `u${i}`)
    const { fetch, urls } = answers([200, '{"dataValues":[{"value":"1"}]}'], [200, ''], [200, '{"dataValues":[{"value":"2"}]}'])
    assert.deepEqual(
        (await read(fetch, units)).map((v) => v.value),
        ['1', '2']
    )
    assert.equal(urls[0].pathname, '/dhis/api/dataValueSets')
    assert.deepEqual(
        urls.flatMap((u) => u.searchParams.getAll('orgUnit')),
        units
    )
})

test('errors are never mistaken for "no values"', async () => {
    await assert.rejects(read(answers([409, '{"message":"No access"}']).fetch), /No access/)
    await assert.rejects(read(answers([500, '']).fetch), /HTTP 500/)
    await assert.rejects(read(answers([200, '<html>login</html>']).fetch), /Log in/)
})
