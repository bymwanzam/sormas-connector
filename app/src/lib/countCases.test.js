import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountProblem, countCases, noonMs, placeTree } from './countCases.js'
import { countGroups } from './counts.js'

const REGIONS = [
    { uuid: 'R1', districts: ['D1', 'D2'] },
    { uuid: 'R2', districts: ['D3'] },
    { uuid: 'R3', districts: ['D4', 'D5'] },
]
const regionOf = (d) => REGIONS.find((r) => r.districts.includes(d))?.uuid
const DAY = noonMs('2026-12-02')

/** Answers like SORMAS: how many of `cases` match the criteria. `ignore` names filters it overlooks. */
const sormas = (cases, { ignore = [], onAsk } = {}) => {
    const asked = []
    const howMany = async (c) => {
        asked.push(c)
        onAsk?.(asked.length, cases)
        const is = (key, test) => c[key] === undefined || ignore.includes(key) || test(c[key])
        return cases.filter(
            (k) =>
                (ignore.includes('dates') || (c.newCaseDateFrom <= k.day && k.day <= c.newCaseDateTo)) &&
                is('disease', (v) => v === k.disease) &&
                is('caseClassification', (v) => v === k.cls) &&
                is('outcome', (v) => v === k.outcome) &&
                is('region', (v) => v.uuid === regionOf(k.district)) &&
                is('district', (v) => v.uuid === k.district)
        ).length
    }
    return { howMany, asked }
}
const make = (n, disease, district, cls = 'SUSPECT', outcome = 'NO_OUTCOME', day = DAY) =>
    Array.from({ length: n }, () => ({ disease, district, cls, outcome, day }))

const rules = [
    { disease: 'CHOLERA', measure: 'cases' },
    { disease: 'CHOLERA', measure: 'deaths' },
    { disease: 'MEASLES', measure: 'confirmed' },
]
const count = (server, more = {}) =>
    countCases({
        howMany: server.howMany,
        from: '2026-11-30',
        to: '2026-12-06',
        rules,
        diseases: ['CHOLERA', 'MEASLES', 'AFP'],
        regions: REGIONS,
        ...more,
    })
/** The same, by looking at every case, as the connector service does. */
const byHand = (cases, from, to) =>
    countGroups(
        cases
            .filter((c) => noonMs(from) <= c.day && c.day <= noonMs(to))
            .map((c) => ({ ...c, caseClassification: c.cls, count: 1 })),
        rules
    )
const tidy = ({ totalCases, counts, noRule }) => ({
    totalCases,
    counts: counts
        .map((r) => [r.disease, r.district, r.cases || 0, r.confirmed || 0, r.deaths || 0].join('|'))
        .filter((line) => !line.endsWith('|0|0|0'))
        .sort(),
    noRule: noRule.map((r) => `${r.disease}|${r.count}`).sort(),
})

test('counts per district what the rules ask for', async () => {
    const server = sormas([
        ...make(3, 'CHOLERA', 'D1'),
        ...make(2, 'CHOLERA', 'D1', 'CONFIRMED', 'DECEASED'),
        ...make(1, 'CHOLERA', 'D3', 'NO_CASE', 'DECEASED'),
        ...make(4, 'CHOLERA', 'D3', 'CONFIRMED'),
        ...make(5, 'MEASLES', 'D5', 'CONFIRMED_NO_SYMPTOMS', 'DECEASED'),
        ...make(6, 'MEASLES', 'D5'), // no rule counts suspected measles
        ...make(2, 'AFP', 'D2'),
        ...make(1, 'SWITCHED_OFF', 'D2'),
        ...make(9, 'CHOLERA', 'D1', 'SUSPECT', 'NO_OUTCOME', noonMs('2026-12-07')), // next week
    ])
    assert.deepEqual(tidy(await count(server)), {
        totalCases: 23,
        counts: ['CHOLERA|D1|5|0|2', 'CHOLERA|D3|4|0|0', 'MEASLES|D5|0|5|0'],
        noRule: ['AFP|2', 'null|1'],
    })
})

test('matches a plain count of every case, for many random cases', async () => {
    let seed = 7
    const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length]
    for (let round = 0; round < 20; round++) {
        const cases = Array.from({ length: 5 + round * 15 }, () =>
            make(
                1,
                pick(['CHOLERA', 'CHOLERA', 'MEASLES', 'AFP']),
                pick(['D1', 'D2', 'D3', 'D4', 'D5', null]),
                pick(['SUSPECT', 'CONFIRMED', 'PROBABLE', 'NOT_CLASSIFIED', 'NO_CASE', 'CONFIRMED_UNKNOWN_SYMPTOMS']),
                pick(['NO_OUTCOME', 'DECEASED', 'RECOVERED'])
            )
        ).flat()
        assert.deepEqual(tidy(await count(sormas(cases))), tidy(byHand(cases, '2026-11-30', '2026-12-06')))
    }
})

test('no cases: asks little and returns nothing', async () => {
    const server = sormas([])
    assert.deepEqual(await count(server), { totalCases: 0, counts: [], noRule: [] })
    assert.equal(server.asked.length, 2)
})

test('never asks more than six questions at the same time', async () => {
    const server = sormas([...make(3, 'CHOLERA', 'D1'), ...make(3, 'MEASLES', 'D4'), ...make(2, 'AFP', 'D3')])
    let now = 0
    let most = 0
    await count({
        howMany: async (c) => {
            most = Math.max(most, ++now)
            await new Promise((resolve) => setTimeout(resolve, 1))
            now--
            return server.howMany(c)
        },
    })
    assert.ok(most <= 6, `${most} at once`)
})

test('refuses to count when SORMAS ignores a filter', async () => {
    const cases = [
        ...make(3, 'CHOLERA', 'D1'),
        ...make(2, 'CHOLERA', 'D3', 'CONFIRMED', 'DECEASED'),
        ...make(1, 'MEASLES', 'D4', 'CONFIRMED'),
    ]
    for (const filter of ['disease', 'caseClassification', 'outcome', 'region', 'district']) {
        await assert.rejects(count(sormas(cases, { ignore: [filter] })), /did not add up/, filter)
    }
    await assert.rejects(count(sormas(cases, { ignore: ['dates'] })), /did not apply the dates/)
})

test('counts again when a case is entered meanwhile', async () => {
    const server = sormas(make(3, 'CHOLERA', 'D1'), {
        onAsk: (n, cases) => n === 6 && cases.push(...make(1, 'CHOLERA', 'D2')),
    })
    assert.deepEqual(tidy(await count(server)), {
        totalCases: 4,
        counts: ['CHOLERA|D1|3|0|0', 'CHOLERA|D2|1|0|0'],
        noRule: [],
    })
})

test('placeTree puts districts under their region', () => {
    const tree = placeTree(
        [{ uuid: 'R1' }, { uuid: 'R2' }],
        [{ uuid: 'D1', region: { uuid: 'R1' } }, { uuid: 'D2', region: { uuid: 'gone' } }, { uuid: 'D3' }]
    )
    assert.deepEqual(tree, [
        { uuid: 'R1', districts: ['D1'] },
        { uuid: 'R2', districts: [] },
    ])
})

test('accountProblem only accepts accounts that see every case', () => {
    const user = { jurisdictionLevel: 'NATION', userRoles: [{ uuid: 'R' }] }
    const roles = [{ uuid: 'R', caption: 'National Observer' }, { uuid: 'X', portHealthUser: true }]
    assert.equal(accountProblem(user, roles), null)
    assert.match(accountProblem(null, roles), /could not check/)
    assert.match(accountProblem({ ...user, jurisdictionLevel: 'REGION' }, roles), /whole country/)
    assert.match(accountProblem({ ...user, limitedDiseases: ['CHOLERA'] }, roles), /some diseases/)
    assert.match(accountProblem(user, [{ ...roles[0], portHealthUser: true }]), /National Observer does not see/)
})
