import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    MEASURES_BY_ID,
    blockingProblems,
    diseaseFromText,
    diseaseLabel,
    measureFromText,
    ruleStatuses,
    rulesChanged,
    suggestRules,
} from './diseases.js'

const DISEASES = ['CHOLERA', 'MALARIA', 'CSM', 'INFLUENZA', 'NEW_INFLUENZA', 'NEONATAL_TETANUS', 'NON_NEONATAL_TETANUS', 'DIARRHEA_BLOOD', 'MEASLES']

test('labels: known aliases and title case', () => {
    assert.equal(diseaseLabel('CSM'), 'Cerebrospinal meningitis')
    assert.equal(diseaseLabel('TYPHOID_FEVER'), 'Typhoid fever')
    assert.equal(diseaseLabel('CHOLERA'), 'Cholera')
})

test('diseaseFromText finds whole-word disease names, longest wins', () => {
    assert.equal(diseaseFromText('IDSR Cholera deaths', DISEASES), 'CHOLERA')
    assert.equal(diseaseFromText('Meningitis - suspected', DISEASES), 'CSM')
    assert.equal(diseaseFromText('New influenza cases', DISEASES), 'NEW_INFLUENZA')
    assert.equal(diseaseFromText('Influenza-like illness', DISEASES), 'INFLUENZA')
    assert.equal(diseaseFromText('Neonatal Tetanus', DISEASES), 'NEONATAL_TETANUS')
    assert.equal(diseaseFromText('Bloody diarrhoea', DISEASES), 'DIARRHEA_BLOOD')
    assert.equal(diseaseFromText('Malarial anaemia in pregnancy', DISEASES), null)
    assert.equal(diseaseFromText('School Census - Total Classrooms', DISEASES), null)
})

test('measureFromText reads what a DHIS2 name counts', () => {
    assert.equal(measureFromText('Cholera deaths'), 'deaths')
    assert.equal(measureFromText('Malaria confirmed (RDT/microscopy)'), 'confirmed')
    assert.equal(measureFromText('Suspected'), 'suspected')
    assert.equal(measureFromText('Measles cases'), 'cases')
    assert.equal(measureFromText('<5y, Female'), null)
})

let n = 0
const newId = () => `r${++n}`

test('suggestRules: default combos, measure combos, skips age groups and taken values', () => {
    const elements = [
        { id: 'deChol', name: 'Cholera', cocs: [{ id: 'cCases', name: 'Cases' }, { id: 'cDeaths', name: 'Deaths' }] },
        { id: 'deMalConf', name: 'Malaria confirmed', cocs: [{ id: 'def', name: 'default' }] },
        { id: 'deMeasles', name: 'Measles', cocs: [{ id: 'a1', name: '<5y' }, { id: 'a2', name: '5y+' }] },
        { id: 'deSchool', name: 'Total classrooms', cocs: [{ id: 'def', name: 'default' }] },
    ]
    const existing = [{ id: 'x', disease: 'CHOLERA', measure: 'deaths', dataElement: 'deChol', categoryOptionCombo: 'cDeaths' }]
    const s = suggestRules({ elements, diseases: DISEASES, rules: existing, newId })
    const summary = s.map((r) => `${r.disease}/${r.measure}/${r.dataElement}/${r.categoryOptionCombo}`).sort()
    assert.deepEqual(summary, ['CHOLERA/cases/deChol/cCases', 'MALARIA/confirmed/deMalConf/def'])
})

test('ruleStatuses flags each kind of problem', () => {
    const elements = [
        { id: 'de1', name: 'Cholera', cocs: [{ id: 'c1', name: 'default' }] },
        { id: 'de2', name: 'Malaria', cocs: [{ id: 'c1', name: 'default' }] },
    ]
    const rules = [
        { id: 'ok', disease: 'CHOLERA', measure: 'cases', dataElement: 'de1', categoryOptionCombo: 'c1' },
        { id: 'new', disease: 'MALARIA', measure: 'deaths', dataElement: 'de2', categoryOptionCombo: 'c1' },
        { id: 'gone', disease: 'MALARIA', measure: 'cases', dataElement: 'deX', categoryOptionCombo: 'c1' },
        { id: 'half', disease: 'MALARIA', measure: 'cases', dataElement: '', categoryOptionCombo: '' },
        { id: 'off', disease: 'EVD', measure: 'cases', dataElement: 'de1', categoryOptionCombo: 'c9' },
    ]
    const saved = [rules[0]]
    const st = ruleStatuses({ rules, elements, activeDiseases: new Set(['CHOLERA', 'MALARIA']), savedRules: saved })
    assert.equal(st.ok.kind, 'ok')
    assert.equal(st.new.kind, 'unsaved')
    assert.equal(st.gone.kind, 'invalid')
    assert.equal(st.half.kind, 'incomplete')
    assert.equal(st.off.kind, 'invalid') // c9 is not a combo of de1
    assert.equal(blockingProblems(st), 1)

    const dup = ruleStatuses({
        rules: [rules[0], { ...rules[0], id: 'twin', measure: 'deaths' }],
        elements,
        activeDiseases: new Set(['CHOLERA']),
        savedRules: [],
    })
    assert.equal(dup.twin.kind, 'duplicate')
    assert.equal(blockingProblems(dup), 2)

    const inactive = ruleStatuses({ rules: [rules[0]], elements, activeDiseases: new Set(), savedRules: saved })
    assert.equal(inactive.ok.kind, 'inactive')
})

test('measures count the right SORMAS cases', () => {
    const cases = [
        { caseClassification: 'CONFIRMED', outcome: 'DECEASED' },
        { caseClassification: 'CONFIRMED_NO_SYMPTOMS', outcome: 'RECOVERED' },
        { caseClassification: 'SUSPECT', outcome: 'NO_OUTCOME' },
        { caseClassification: 'PROBABLE', outcome: 'NO_OUTCOME' },
        { caseClassification: 'NOT_CLASSIFIED', outcome: 'NO_OUTCOME' },
        { caseClassification: 'NO_CASE', outcome: 'DECEASED' },
    ]
    const count = (id) => cases.filter(MEASURES_BY_ID.get(id).test).length
    assert.equal(count('cases'), 5)
    assert.equal(count('confirmed'), 2)
    assert.equal(count('suspected'), 1)
    assert.equal(count('probable'), 1)
    assert.equal(count('deaths'), 1)
})

test('rulesChanged ignores display-only fields', () => {
    const r = { id: 'a', disease: 'CHOLERA', measure: 'cases', dataElement: 'd', categoryOptionCombo: 'c' }
    assert.equal(rulesChanged([{ ...r, note: 'x' }], [r]), false)
    assert.equal(rulesChanged([{ ...r, measure: 'deaths' }], [r]), true)
})
