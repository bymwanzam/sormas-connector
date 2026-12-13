/**
 * From SORMAS case counts to DHIS2 values: periods, totals, and how they
 * compare with what DHIS2 already holds. No network calls here.
 */

import { MEASURES_BY_ID } from './diseases.js'

const DAY = 24 * 60 * 60 * 1000
const iso = (date) => date.toISOString().slice(0, 10)
const utc = (y, m, d) => new Date(Date.UTC(y, m, d))
const addDays = (date, n) => new Date(date.getTime() + n * DAY)
const pad = (n) => String(n).padStart(2, '0')

const shortDate = (date) =>
    date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** ISO week number and year of the week starting on `monday` (the DHIS2 "Weekly" rule). */
const isoWeek = (monday) => {
    const thursday = addDays(monday, 3)
    const year = thursday.getUTCFullYear()
    return { year, week: Math.floor((thursday - utc(year, 0, 1)) / (7 * DAY)) + 1 }
}

/**
 * The last `n` periods that have ended, newest first: { id, label, from, to }.
 * The running week or month is left out because its counts are not complete.
 * Periods are matched to SORMAS by dates, never by week number: SORMAS counts
 * the week holding 1 January as week 1, DHIS2 (ISO) does not always.
 */
export const endedPeriods = (periodType, today, n) => {
    const day = utc(today.getFullYear(), today.getMonth(), today.getDate())
    const periods = []
    if (periodType === 'Weekly') {
        const thisMonday = addDays(day, -((day.getUTCDay() + 6) % 7))
        for (let i = 1; i <= n; i++) {
            const monday = addDays(thisMonday, -7 * i)
            const sunday = addDays(monday, 6)
            const { year, week } = isoWeek(monday)
            periods.push({
                id: `${year}W${week}`,
                label: `Week ${week}, ${year}: ${shortDate(monday)} to ${shortDate(sunday)}`,
                from: iso(monday),
                to: iso(sunday),
            })
        }
    } else if (periodType === 'Monthly') {
        for (let i = 1; i <= n; i++) {
            const first = utc(day.getUTCFullYear(), day.getUTCMonth() - i, 1)
            const last = utc(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)
            periods.push({
                id: `${first.getUTCFullYear()}${pad(first.getUTCMonth() + 1)}`,
                label: first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
                from: iso(first),
                to: iso(last),
            })
        }
    }
    return periods
}

export const valueKey = (v) => `${v.dataElement}.${v.categoryOptionCombo}.${v.orgUnit}`

/**
 * One value per rule and linked district, zeros included.
 *
 * groups        [{ disease, district, caseClassification, outcome, count }] from the gateway
 * rules         saved disease mapping
 * links         { <SORMAS district uuid>: <DHIS2 unit id> }
 * assigned      Set of DHIS2 units the data set is assigned to
 *
 * Also returns the cases that will not reach DHIS2, so they can be shown:
 *   unlinked    [{ district, count }]  district has no DHIS2 unit (or the case has no district)
 *   unassigned  [{ orgUnit, count }]   unit does not report this data set
 *   noRule      [{ disease, count }]   no rule counts this disease
 * Only cases that a rule would count appear under unlinked and unassigned.
 */
export const buildValues = ({ groups: all, rules, links, assigned }) => {
    // Classified "not a case" in SORMAS: no rule counts these, and they are not cases to report on.
    const groups = all.filter((g) => g.caseClassification !== 'NO_CASE')
    const tests = rules.map((rule) => ({ rule, test: MEASURES_BY_ID.get(rule.measure).test }))
    const wanted = (g) => tests.some(({ rule, test }) => rule.disease === g.disease && test(g))

    const values = new Map()
    for (const orgUnit of new Set(Object.values(links))) {
        if (assigned.has(orgUnit)) {
            for (const { rule } of tests) {
                const v = {
                    dataElement: rule.dataElement,
                    categoryOptionCombo: rule.categoryOptionCombo,
                    orgUnit,
                    value: 0,
                }
                values.set(valueKey(v), v)
            }
        }
    }

    const unlinked = new Map()
    const unassigned = new Map()
    const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n)
    for (const g of groups) {
        if (!wanted(g)) {
            continue
        }
        const orgUnit = links[g.district]
        if (!orgUnit) {
            add(unlinked, g.district ?? null, g.count)
        } else if (!assigned.has(orgUnit)) {
            add(unassigned, orgUnit, g.count)
        } else {
            for (const { rule, test } of tests) {
                if (rule.disease === g.disease && test(g)) {
                    values.get(valueKey({ ...rule, orgUnit })).value += g.count
                }
            }
        }
    }

    const ruled = new Set(rules.map((r) => r.disease))
    const noRule = new Map()
    groups.filter((g) => !ruled.has(g.disease)).forEach((g) => add(noRule, g.disease, g.count))

    const list = (map, name) =>
        [...map].map(([key, count]) => ({ [name]: key, count })).sort((a, b) => b.count - a.count)
    return {
        values: [...values.values()],
        unlinked: list(unlinked, 'district'),
        unassigned: list(unassigned, 'orgUnit'),
        noRule: list(noRule, 'disease'),
        totalCases: groups.reduce((n, g) => n + g.count, 0),
    }
}

/**
 * Compares the counts with the values now in DHIS2. Each row gets `current`
 * (null if DHIS2 has none) and a status:
 *   new     DHIS2 has no value, SORMAS has cases
 *   change  DHIS2 holds another value; this includes going back to 0
 *   same    nothing to do
 *   zero    DHIS2 has no value and SORMAS has no cases
 */
export const compareValues = (values, existing) => {
    const current = new Map(existing.map((e) => [valueKey(e), e.value]))
    return values.map((v) => {
        const before = current.get(valueKey(v)) || null
        let status
        if (before === null) {
            status = v.value === 0 ? 'zero' : 'new'
        } else {
            status = Number(before) === v.value ? 'same' : 'change'
        }
        return { ...v, current: before, status }
    })
}

/** The rows to send: new and changed values, and empty ones as 0 if asked for. */
export const rowsToSend = (rows, includeZeros) =>
    rows.filter((r) => r.status === 'new' || r.status === 'change' || (includeZeros && r.status === 'zero'))

export const toPayload = (rows, dataSet, period) => ({
    dataSet,
    dataValues: rows.map((r) => ({
        dataElement: r.dataElement,
        categoryOptionCombo: r.categoryOptionCombo,
        orgUnit: r.orgUnit,
        period,
        value: String(r.value),
    })),
})

/**
 * Reads a DHIS2 import answer, whether it came as a normal reply or inside an
 * error (DHIS2 answers 409 when any value is refused).
 * Returns null if it is not an import summary.
 */
export const readImportSummary = (answer) => {
    const s = answer?.importCount ? answer : answer?.response
    if (!s?.importCount) {
        return null
    }
    const { imported = 0, updated = 0, ignored = 0 } = s.importCount
    return {
        imported,
        updated,
        ignored,
        problems: [...new Set((s.conflicts ?? []).map((c) => c.value ?? c.object).filter(Boolean))],
    }
}
