/**
 * Everything the Send data tab and the automatic sender need before counting:
 * the saved mappings and the DHIS2 data set, checked.
 *
 * engine   the DHIS2 app runtime's data engine, or anything with the same
 *          query() (see autosend/dhis2.js)
 * sormas   a client from api/sormas.js
 */

import { readKey } from '../api/datastore.js'
import { SUPPORTED_PERIOD_TYPES, ruleStatuses } from './diseases.js'

const COMBO = 'id,displayName,categoryOptionCombos[id,displayName]'
const dataSetQuery = (id) => ({
    dataSet: {
        resource: `dataSets/${id}`,
        params: {
            fields: `id,displayName,periodType,categoryCombo[isDefault],organisationUnits[id],dataSetElements[categoryCombo[${COMBO}],dataElement[id,displayName,categoryCombo[${COMBO}]]]`,
        },
    },
})

const UNITS_PER_REQUEST = 50

/** Runs `read` for a batch of units at a time, to keep web addresses short. */
const inBatches = async (units, read) => {
    const found = []
    for (let i = 0; i < units.length; i += UNITS_PER_REQUEST) {
        found.push(...(await read(units.slice(i, i + UNITS_PER_REQUEST))))
    }
    return found
}

const readUnits = (engine, units) =>
    inBatches(units, async (batch) => {
        const { list } = await engine.query({
            list: {
                resource: 'organisationUnits',
                params: { filter: [`id:in:[${batch.join(',')}]`], fields: 'id,displayName', paging: false },
            },
        })
        return list.organisationUnits
    })

/** Everything set up on the other tabs, checked. `problem` says what is missing. */
export const loadSetup = async (engine, sormas) => {
    const [mapping, places] = await Promise.all([
        readKey(engine, 'diseaseMapping', null),
        readKey(engine, 'orgUnitMapping', null),
    ])
    const links = Object.fromEntries(Object.entries(places?.districts ?? {}).filter(([, id]) => id))
    if (!Object.keys(links).length) {
        return { problem: 'No districts are linked yet. Link them on the Place mapping tab and save.' }
    }
    if (!mapping?.dataSet?.id || !mapping.rules?.length) {
        return { problem: 'Choose a data set and add rules on the Disease mapping tab, then save.' }
    }
    const [{ dataSet }, districts, units] = await Promise.all([
        engine.query(dataSetQuery(mapping.dataSet.id)),
        sormas.districts(),
        readUnits(engine, [...new Set(Object.values(links))]),
    ])
    if (!SUPPORTED_PERIOD_TYPES.has(dataSet.periodType)) {
        return { problem: `The data set is ${dataSet.periodType}. Only weekly and monthly data sets can be filled.` }
    }
    if (dataSet.categoryCombo?.isDefault === false) {
        return { problem: 'The data set has an extra category on the whole form, which this app cannot fill yet.' }
    }
    const elements = (dataSet.dataSetElements ?? []).map(({ dataElement: de, categoryCombo }) => ({
        id: de.id,
        name: de.displayName,
        cocs: ((categoryCombo ?? de.categoryCombo)?.categoryOptionCombos ?? []).map((c) => ({
            id: c.id,
            name: c.displayName,
        })),
    }))
    // A disease switched off in SORMAS can still have cases in past weeks, so that is not a fault here.
    const statuses = ruleStatuses({
        rules: mapping.rules,
        elements,
        activeDiseases: new Set(mapping.rules.map((r) => r.disease)),
        savedRules: mapping.rules,
    })
    const broken = mapping.rules.filter((r) => statuses[r.id].kind !== 'ok').length
    if (broken) {
        return {
            problem: `Rules that do not fit the data set any more: ${broken}. Fix them on the Disease mapping tab and save.`,
        }
    }
    return {
        dataSet,
        rules: mapping.rules,
        links,
        assigned: new Set((dataSet.organisationUnits ?? []).map((o) => o.id)),
        elementsById: new Map(elements.map((e) => [e.id, e])),
        unitNames: new Map(units.map((u) => [u.id, u.displayName])),
        districtNames: new Map((districts ?? []).map((d) => [d.uuid, d.name])),
    }
}
