import { test } from 'node:test'
import assert from 'node:assert/strict'
import { autoPeriods } from './counts.js'
import { runOnce } from './autoSend.js'

const RULES = [
    { id: 'r1', disease: 'CHOLERA', measure: 'cases', dataElement: 'deC', categoryOptionCombo: 'coc' },
    { id: 'r2', disease: 'CHOLERA', measure: 'deaths', dataElement: 'deD', categoryOptionCombo: 'coc' },
]
const element = (id) => ({ id, displayName: id, categoryCombo: { categoryOptionCombos: [{ id: 'coc', displayName: 'default' }] } })

/** DHIS2 with a dataStore and one weekly data set, and SORMAS with cases in district D1. */
const world = ({ settings = {}, existing = [], refuse = false, store = {} } = {}) => {
    const data = {
        settings,
        orgUnitMapping: { districts: { D1: 'ou1', D2: 'ou2' } },
        diseaseMapping: { dataSet: { id: 'ds' }, rules: RULES },
        ...store,
    }
    const engine = {
        query: async (spec) => {
            const [[key, { resource }]] = Object.entries(spec)
            if (resource.startsWith('dataStore/')) {
                const name = resource.split('/')[2]
                if (!(name in data)) {
                    throw Object.assign(new Error('404'), { details: { httpStatusCode: 404 } })
                }
                return { [key]: data[name] }
            }
            if (resource === 'dataSets/ds') {
                return {
                    [key]: {
                        id: 'ds',
                        displayName: 'IDSR weekly',
                        periodType: 'Weekly',
                        categoryCombo: { isDefault: true },
                        organisationUnits: [{ id: 'ou1' }, { id: 'ou2' }],
                        dataSetElements: [{ dataElement: element('deC') }, { dataElement: element('deD') }],
                    },
                }
            }
            return { [key]: { organisationUnits: [{ id: 'ou1', displayName: 'One' }, { id: 'ou2', displayName: 'Two' }] } }
        },
    }
    const counted = []
    const sormas = {
        districts: async () => [{ uuid: 'D1', name: 'One' }, { uuid: 'D2', name: 'Two' }],
        caseCounts: async (from, to) => {
            counted.push([from, to])
            return { totalCases: 3, counts: [{ disease: 'CHOLERA', district: 'D1', cases: 3, deaths: 1 }], noRule: [] }
        },
    }
    const posts = []
    const post = async (payload, dryRun) => {
        posts.push({ payload, dryRun })
        return refuse
            ? { imported: 0, updated: 0, ignored: 1, problems: ['Period is locked'] }
            : { imported: payload.dataValues.length, updated: 0, ignored: 0, problems: [] }
    }
    return { engine, sormas, post, readValues: async () => existing, counted, posts }
}

const WEDNESDAY = new Date(2026, 11, 16)
const run = (w) => runOnce({ ...w, now: () => WEDNESDAY })

test('autoPeriods: the running week first, then the one just ended', () => {
    assert.deepEqual(
        autoPeriods('Weekly', WEDNESDAY).map((p) => [p.id, p.from, p.to]),
        [
            ['2026W51', '2026-12-14', '2026-12-20'],
            ['2026W50', '2026-12-07', '2026-12-13'],
        ]
    )
    assert.deepEqual(
        autoPeriods('Monthly', new Date(2026, 0, 5)).map((p) => p.id),
        ['202601', '202512']
    )
})

test('counts both periods and sends new values, after a dry run, without filling zeros', async () => {
    const w = world()
    const status = await run(w)
    assert.equal(status.problem, undefined)
    assert.deepEqual(w.counted, [
        ['2026-12-14', '2026-12-20'],
        ['2026-12-07', '2026-12-13'],
    ])
    assert.deepEqual(
        w.posts.map((p) => [p.payload.dataValues[0].period, p.dryRun]),
        [
            ['2026W51', true],
            ['2026W51', false],
            ['2026W50', true],
            ['2026W50', false],
        ]
    )
    // District Two has no cases and no value in DHIS2: left empty, not sent as 0.
    assert.deepEqual(
        w.posts[1].payload.dataValues.map((v) => [v.dataElement, v.orgUnit, v.value]),
        [
            ['deC', 'ou1', '3'],
            ['deD', 'ou1', '1'],
        ]
    )
    assert.equal(status.periods[0].imported, 2)
})

test('sends nothing when DHIS2 already holds the totals', async () => {
    const existing = [
        { dataElement: 'deC', categoryOptionCombo: 'coc', orgUnit: 'ou1', value: '3' },
        { dataElement: 'deD', categoryOptionCombo: 'coc', orgUnit: 'ou1', value: '1' },
    ]
    const w = world({ existing })
    const status = await run(w)
    assert.equal(w.posts.length, 0)
    assert.deepEqual(status.periods.map((p) => p.imported + p.updated), [0, 0])
})

test('a period DHIS2 would refuse in part is not sent at all', async () => {
    const w = world({ refuse: true })
    const status = await run(w)
    assert.ok(w.posts.every((p) => p.dryRun))
    assert.match(status.periods[0].problem, /Period is locked/)
})

test('paused in the app: nothing is counted', async () => {
    const w = world({ settings: { autoSend: { paused: true } } })
    const status = await run(w)
    assert.equal(w.counted.length, 0)
    assert.equal(status.paused, true)
})

test('a mapping not finished yet is reported, not guessed at', async () => {
    const w = world({ store: { diseaseMapping: { dataSet: null, rules: [] } } })
    const status = await run(w)
    assert.match(status.problem, /Disease mapping/)
    assert.equal(w.counted.length, 0)
})
