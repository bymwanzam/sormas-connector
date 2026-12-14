import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRouteAdmin, createRouteRunner, restAddress } from './routes.js'
import { SormasError, createRouteClient } from './sormas.js'

const OBSERVER = { userName: 'Observer', uuid: 'ME', jurisdictionLevel: 'NATION', userRoles: [{ uuid: 'R' }] }

/** A stand-in for DHIS2 and the SORMAS behind it. */
const fakeDhis2 = ({ user = OBSERVER, password = 'right', allow = /^https:/, tooOld = false } = {}) => {
    const routes = new Map()
    const ran = []
    let ids = 0
    const answer = (status, body) =>
        new Response(body === undefined ? null : JSON.stringify(body), { status })
    const dhis2Error = (status, message) => answer(status, { httpStatusCode: status, message })
    const sormas = {
        'info/version': '1.106.0',
        'users/all/0': [{ userName: 'other', jurisdictionLevel: 'NATION' }, user],
        'userroles/all/0': [{ uuid: 'R', caption: 'National Observer' }],
    }
    const fetch = async (address, { method = 'GET', body } = {}) => {
        const { pathname } = new URL(address)
        const [, code, run] = pathname.match(/^\/dhis\/api\/routes(?:\/([^/]+))?(\/run)?$/)
        const sent = body && JSON.parse(body)
        if (run) {
            const route = [...routes.values()].find((r) => r.code === code)
            if (!route) {
                return dhis2Error(404, 'Route not found')
            }
            ran.push(route.url)
            if (route.auth.password !== password) {
                return answer(401)
            }
            return answer(200, sormas[route.url.split('/sormas-rest/')[1]] ?? [])
        }
        if (method === 'GET') {
            return tooOld
                ? dhis2Error(404, 'Not found')
                : answer(200, { routes: [...routes.values()].map(({ id, code: c }) => ({ id, code: c })) })
        }
        if (method === 'DELETE') {
            return answer(routes.delete(code) ? 200 : 404, {})
        }
        if (!allow.test(sent.url)) {
            return dhis2Error(409, 'Route URL is not permitted. Ask your DHIS2 server administrator to allow it')
        }
        const id = code ?? `id${++ids}`
        routes.set(id, { ...sent, id })
        return answer(method === 'PUT' ? 200 : 201, { response: { uid: id } })
    }
    return { routes, ran, admin: createRouteAdmin({ baseUrl: 'https://x.org/dhis/', fetch }) }
}
const LOGIN = { address: 'https://sormas.org', username: 'observer', password: 'right' }

test('restAddress understands the addresses people copy', () => {
    for (const typed of [
        'sormas.org',
        ' https://sormas.org/ ',
        'https://sormas.org/sormas-ui/#!dashboard/surveillance',
        'https://sormas.org/sormas-rest/',
    ]) {
        assert.equal(restAddress(typed), 'https://sormas.org/sormas-rest')
    }
    assert.equal(restAddress('http://192.168.0.106:6080'), 'http://192.168.0.106:6080/sormas-rest')
    assert.equal(restAddress('https://x.org/ghana/sormas-ui'), 'https://x.org/ghana/sormas-rest')
    for (const typed of ['', 'ftp://x.org', 'https://me:secret@x.org', 'https://']) {
        assert.throws(() => restAddress(typed), SormasError, typed)
    }
})

test('connect saves one closed route per call, and nothing else', async () => {
    const { routes, admin } = fakeDhis2()
    assert.deepEqual(await admin.connect(LOGIN), {
        address: 'https://sormas.org/sormas-rest',
        username: 'observer',
        version: '1.106.0',
    })
    const made = [...routes.values()]
    assert.equal(made.length, 9)
    assert.ok(!made.some((r) => r.code.endsWith('SETUP')))
    for (const r of made) {
        assert.ok(!r.url.endsWith('**'), 'no route may reach the whole of SORMAS')
        assert.equal(r.sharing.public, '--------')
        assert.deepEqual(r.authorities, ['M_sormasconnector', 'M_sormas-connector'])
    }
    const urlOf = (name) => made.find((r) => r.code === `SORMAS_CONNECTOR_${name}`).url
    // This page is always empty: only the number of cases comes back, never a name.
    assert.equal(urlOf('CASES'), 'https://sormas.org/sormas-rest/cases/indexList?offset=2000000000&size=1')
    // The account's own record only, not the list of all SORMAS users.
    assert.equal(urlOf('ACCOUNT'), 'https://sormas.org/sormas-rest/users/ME')
})

test('connecting again replaces the routes, and disconnect removes them', async () => {
    const { routes, admin } = fakeDhis2()
    await admin.connect(LOGIN)
    await admin.connect({ ...LOGIN, address: 'https://new.org' })
    assert.equal(routes.size, 9)
    assert.ok([...routes.values()].every((r) => r.url.startsWith('https://new.org/')))
    await admin.disconnect()
    assert.equal(routes.size, 0)
})

test('a login that does not work changes nothing', async () => {
    const good = fakeDhis2()
    await good.admin.connect(LOGIN)
    const before = JSON.stringify([...good.routes.values()])
    await assert.rejects(good.admin.connect({ ...LOGIN, password: 'wrong' }), /refused the username or password/)
    assert.equal(JSON.stringify([...good.routes.values()]), before)

    const regional = fakeDhis2({ user: { ...OBSERVER, jurisdictionLevel: 'REGION' } })
    await assert.rejects(regional.admin.connect(LOGIN), /whole country/)
    assert.equal(regional.routes.size, 0)
})

test('says what to do when DHIS2 does not allow the address or is too old', async () => {
    await assert.rejects(
        fakeDhis2().admin.connect({ ...LOGIN, address: 'http://192.168.0.106' }),
        /route\.remote_servers_allowed = https:\/\/\*,http:\/\/192\.168\.0\.106$/
    )
    await assert.rejects(fakeDhis2({ tooOld: true }).admin.connect(LOGIN), /2\.40 or newer/)
})

test('tells DHIS2 problems from SORMAS problems', async () => {
    const runWith = (status, body) =>
        createRouteRunner({ baseUrl: 'https://x.org', fetch: async () => new Response(body, { status }) })('version')
    const fromDhis2 = (status) => JSON.stringify({ httpStatusCode: status, message: 'm' })
    await assert.rejects(runWith(401, fromDhis2(401)), /DHIS2 session has expired/)
    await assert.rejects(runWith(401, ''), /SORMAS refused the username/)
    await assert.rejects(runWith(403, fromDhis2(403)), /DHIS2 administrator/)
    await assert.rejects(runWith(403, ''), /SORMAS_REST/)
    await assert.rejects(runWith(404, fromDhis2(404)), /not connected to SORMAS yet/)
    await assert.rejects(runWith(504, ''), /too long/)
    await assert.rejects(runWith(200, '<!DOCTYPE html><html>'), /web page/)
    assert.equal(await runWith(200, '1.106.0'), '1.106.0')
    assert.equal(await runWith(200, '"1.106.0-SNAPSHOT"'), '1.106.0-SNAPSHOT')
})

test('a lost question is asked again, a refused one is not', async () => {
    const client = (problems) => {
        let asked = 0
        const run = async (name) => {
            if (name === 'account') {
                return OBSERVER
            }
            if (name !== 'cases') {
                return []
            }
            asked++
            if (problems.length) {
                throw new SormasError('problem', problems.shift())
            }
            return { elements: [], totalElementCount: 0 }
        }
        const count = createRouteClient(run, { pause: 0 }).caseCounts('2026-11-30', '2026-12-06', [])
        return count.then((r) => [r.totalCases, asked])
    }
    assert.deepEqual(await client([502, 0]), [0, 4])
    await assert.rejects(client([0, 0, 0]), /problem/)
    await assert.rejects(client([403]), /problem/)
})
