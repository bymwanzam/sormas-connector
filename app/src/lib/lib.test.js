import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeName, similarity, findBestMatch, suggestMatches } from './matching.js'
import { initialDraft, buildRows, pendingSormasWrites, hasUnsavedChanges } from './mappingStatus.js'

test('normalizeName drops administrative words, case and accents', () => {
    assert.equal(normalizeName('Greater Accra Region'), 'greater accra')
    assert.equal(normalizeName('Accra Metropolitan Assembly'), 'accra')
    assert.equal(normalizeName('Kumasi  Metro'), 'kumasi')
    assert.equal(normalizeName('Bono-East'), 'bono east')
    assert.equal(normalizeName('Ségou'), 'segou')
})

test('similarity is 1 for equal names and low for unrelated ones', () => {
    assert.equal(similarity('ashanti', 'ashanti'), 1)
    assert.ok(similarity('bono east', 'bono-east'.replace('-', ' ')) === 1)
    assert.ok(similarity('ashanti', 'volta') < 0.3)
})

const regions = [
    { id: 'R1', name: 'Greater Accra' },
    { id: 'R2', name: 'Ashanti' },
    { id: 'R3', name: 'Bono' },
    { id: 'R4', name: 'Bono East' },
]

test('findBestMatch picks the closest name', () => {
    const m = findBestMatch('Ashanti Region', regions)
    assert.equal(m.candidate.id, 'R2')
    assert.equal(m.score, 1)
    assert.equal(m.ambiguous, false)
})

test('suggestMatches respects existing choices and never reuses a DHIS2 unit', () => {
    const items = [
        { uuid: 'a', name: 'Greater Accra Region' },
        { uuid: 'b', name: 'Ashanti Region' },
        { uuid: 'c', name: 'Bono East Region' },
        { uuid: 'd', name: 'Volta Region' },
    ]
    const draft = { b: 'R9' }
    const s = suggestMatches(items, () => regions, draft)
    assert.deepEqual(Object.keys(s).sort(), ['a', 'c'])
    assert.equal(s.a.id, 'R1')
    assert.equal(s.c.id, 'R4')
    assert.equal(s.d, undefined)
})

const units = [
    { id: 'R1', name: 'Greater Accra', code: 'GH_GA' },
    { id: 'R2', name: 'Ashanti', code: 'GH_AS' },
]

test('initialDraft prefers saved links, then External ID as id, then as code', () => {
    const items = [
        { uuid: 'a', name: 'Greater Accra', externalID: '' },
        { uuid: 'b', name: 'Ashanti', externalID: 'GH_AS' },
        { uuid: 'c', name: 'Volta', externalID: 'R1' },
    ]
    const { draft, sources } = initialDraft(items, { a: 'R1' }, units)
    assert.deepEqual(draft, { a: 'R1', b: 'R2', c: 'R1' })
    assert.equal(sources.a, undefined)
    assert.equal(sources.b.type, 'externalCode')
    assert.equal(sources.c.type, 'externalId')
})

test('buildRows reports each stage of a link', () => {
    const items = [
        { uuid: 'linked', name: 'L', externalID: 'R1' },
        { uuid: 'pending', name: 'P', externalID: '' },
        { uuid: 'none', name: 'N', externalID: '' },
        { uuid: 'bad', name: 'B', externalID: '' },
    ]
    const units3 = [...units, { id: 'R3', name: 'Volta' }]
    const draft = { linked: 'R1', pending: 'R2', bad: 'XX' }
    const saved = { linked: 'R1', pending: 'R2' }
    const kinds = Object.fromEntries(
        buildRows({ items, units: units3, draft, saved, sources: {} }).map((r) => [r.item.uuid, r.status.kind])
    )
    assert.deepEqual(kinds, { linked: 'linked', pending: 'pending', none: 'unmatched', bad: 'invalid' })
})

test('buildRows flags one DHIS2 unit used for two places', () => {
    const items = [
        { uuid: 'a', name: 'A', externalID: '' },
        { uuid: 'b', name: 'B', externalID: '' },
    ]
    const rows = buildRows({ items, units, draft: { a: 'R1', b: 'R1' }, saved: {}, sources: {} })
    assert.equal(rows[0].status.kind, 'duplicate')
    assert.match(rows[0].status.label, /B/)
})

test('pendingSormasWrites and hasUnsavedChanges', () => {
    const items = [
        { uuid: 'a', name: 'A', externalID: 'R1' },
        { uuid: 'b', name: 'B', externalID: 'old' },
    ]
    const saved = { a: 'R1', b: 'R2' }
    const writes = pendingSormasWrites(items, saved, units)
    assert.equal(writes.length, 1)
    assert.equal(writes[0].item.uuid, 'b')
    assert.equal(writes[0].unitName, 'Ashanti')
    assert.equal(hasUnsavedChanges(items, { a: 'R1', b: 'R2' }, saved), false)
    assert.equal(hasUnsavedChanges(items, { a: 'R1' }, saved), true)
})
