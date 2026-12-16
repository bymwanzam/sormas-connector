import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countGroups } from './countByHand.js'
import { buildValues, compareValues, endedPeriods, readImportSummary, rowsToSend, toPayload } from './counts.js'

const g = (disease, district, caseClassification, outcome, count) => ({
    disease,
    district,
    caseClassification,
    outcome,
    count,
})
const RULES = [
    { id: '1', disease: 'CHOLERA', measure: 'cases', dataElement: 'deChol', categoryOptionCombo: 'cases' },
    { id: '2', disease: 'CHOLERA', measure: 'deaths', dataElement: 'deChol', categoryOptionCombo: 'deaths' },
    { id: '3', disease: 'MEASLES', measure: 'confirmed', dataElement: 'deMeas', categoryOptionCombo: 'cases' },
]
const build = ({ groups, ...more }) => {
    const found = countGroups(groups, RULES)
    return { ...found, ...buildValues({ ...more, rules: RULES, counts: found.counts }) }
}
const valueOf = (values, de, coc, ou) =>
    values.find((v) => v.dataElement === de && v.categoryOptionCombo === coc && v.orgUnit === ou)?.value

test('weekly periods: ended ones only, Monday to Sunday, ISO numbers', () => {
    const [first, second] = endedPeriods('Weekly', new Date(2026, 11, 13), 2) // a Sunday
    assert.deepEqual([first.id, first.from, first.to], ['2026W49', '2026-11-30', '2026-12-06'])
    assert.equal(second.id, '2026W48')
    // On the Monday, the week that ended yesterday is offered.
    assert.equal(endedPeriods('Weekly', new Date(2026, 11, 14), 1)[0].id, '2026W50')
    // 2026 has 53 ISO weeks; week 1 of 2027 starts on 4 January.
    const january = endedPeriods('Weekly', new Date(2027, 0, 12), 2)
    assert.deepEqual(
        january.map((p) => p.id),
        ['2027W1', '2026W53']
    )
    assert.deepEqual([january[1].from, january[1].to], ['2026-12-28', '2027-01-03'])
    assert.equal(endedPeriods('Weekly', new Date(2025, 0, 6), 1)[0].id, '2025W1') // starts 30 Dec 2024
})

test('monthly periods, across a year end and a leap day', () => {
    const p = endedPeriods('Monthly', new Date(2024, 2, 31), 3)
    assert.deepEqual(
        p.map((x) => [x.id, x.from, x.to]),
        [
            ['202402', '2024-02-01', '2024-02-29'],
            ['202401', '2024-01-01', '2024-01-31'],
            ['202312', '2023-12-01', '2023-12-31'],
        ]
    )
    assert.deepEqual(endedPeriods('Quarterly', new Date(), 3), [])
})

test('totals per district follow the rules, with zeros', () => {
    const { values, totalCases } = build({
        links: { A: 'ouA', B: 'ouB' },
        assigned: new Set(['ouA', 'ouB']),
        groups: [
            g('CHOLERA', 'A', 'SUSPECT', 'NO_OUTCOME', 3),
            g('CHOLERA', 'A', 'CONFIRMED', 'DECEASED', 2),
            g('CHOLERA', 'A', 'NO_CASE', 'DECEASED', 7),
            g('MEASLES', 'A', 'SUSPECT', 'NO_OUTCOME', 4),
            g('MEASLES', 'B', 'CONFIRMED_NO_SYMPTOMS', null, 1),
        ],
    })
    assert.equal(values.length, 6)
    assert.equal(valueOf(values, 'deChol', 'cases', 'ouA'), 5)
    assert.equal(valueOf(values, 'deChol', 'deaths', 'ouA'), 2)
    assert.equal(valueOf(values, 'deMeas', 'cases', 'ouA'), 0)
    assert.equal(valueOf(values, 'deMeas', 'cases', 'ouB'), 1)
    assert.equal(totalCases, 10) // without the 7 that are "not a case"
})

test('two SORMAS districts linked to one unit are added together', () => {
    const { values } = build({
        links: { A: 'ou', B: 'ou' },
        assigned: new Set(['ou']),
        groups: [g('CHOLERA', 'A', 'SUSPECT', null, 1), g('CHOLERA', 'B', 'SUSPECT', null, 2)],
    })
    assert.equal(valueOf(values, 'deChol', 'cases', 'ou'), 3)
})

test('cases that will not reach DHIS2 are reported', () => {
    const r = build({
        links: { A: 'ouA' },
        assigned: new Set(),
        groups: [
            g('CHOLERA', 'A', 'SUSPECT', null, 2),
            g('CHOLERA', 'X', 'SUSPECT', null, 3),
            g('CHOLERA', null, 'SUSPECT', null, 1),
            g('MEASLES', 'X', 'SUSPECT', null, 9), // no rule counts suspected measles
            g('EVD', 'X', 'CONFIRMED', null, 4),
        ],
    })
    assert.deepEqual(r.values, [])
    assert.deepEqual(r.unlinked, [
        { district: 'X', count: 3 },
        { district: null, count: 1 },
    ])
    assert.deepEqual(r.unassigned, [{ orgUnit: 'ouA', count: 2 }])
    assert.deepEqual(r.noRule, [{ disease: 'EVD', count: 4 }])
})

test('comparison with DHIS2, and what gets sent', () => {
    const v = (orgUnit, value) => ({ dataElement: 'de', categoryOptionCombo: 'c', orgUnit, value })
    const rows = compareValues(
        [v('new', 2), v('same', 3), v('change', 4), v('gone', 0), v('zero', 0), v('keptZero', 0)],
        [v('same', '3'), v('change', '1'), v('gone', '5'), v('keptZero', '0'), v('elsewhere', '9')]
    )
    assert.deepEqual(
        rows.map((r) => [r.orgUnit, r.status]),
        [
            ['new', 'new'],
            ['same', 'same'],
            ['change', 'change'],
            ['gone', 'change'],
            ['zero', 'zero'],
            ['keptZero', 'same'],
        ]
    )
    assert.deepEqual(
        rowsToSend(rows, false).map((r) => r.orgUnit),
        ['new', 'change', 'gone']
    )
    assert.deepEqual(
        rowsToSend(rows, true).map((r) => r.orgUnit),
        ['new', 'change', 'gone', 'zero']
    )
    assert.deepEqual(toPayload(rowsToSend(rows, false).slice(2), 'ds', '2026W49'), {
        dataSet: 'ds',
        dataValues: [{ dataElement: 'de', categoryOptionCombo: 'c', orgUnit: 'gone', period: '2026W49', value: '0' }],
    })
})

test('import answers, plain, wrapped or inside an error', () => {
    const summary = {
        importCount: { imported: 1, updated: 2, ignored: 3 },
        conflicts: [{ value: 'No' }, { value: 'No' }],
    }
    const expected = { imported: 1, updated: 2, ignored: 3, problems: ['No'] }
    assert.deepEqual(readImportSummary(summary), expected)
    assert.deepEqual(readImportSummary({ status: 'WARNING', response: summary }), expected)
    assert.equal(readImportSummary({ message: 'x' }), null)
    assert.equal(readImportSummary(undefined), null)
})
