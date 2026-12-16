/**
 * From SORMAS case counts to DHIS2 values: periods, totals, and how they
 * compare with what DHIS2 already holds. No network calls here.
 */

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
 * `n` periods going back from today, newest first: { id, label, from, to }.
 * `skip` periods are left out first: 0 starts with the running week or month.
 * Periods are matched to SORMAS by dates, never by week number: SORMAS counts
 * the week holding 1 January as week 1, DHIS2 (ISO) does not always.
 */
const periodsBack = (periodType, today, skip, n) => {
    const day = utc(today.getFullYear(), today.getMonth(), today.getDate())
    const periods = []
    if (periodType === 'Weekly') {
        const thisMonday = addDays(day, -((day.getUTCDay() + 6) % 7))
        for (let i = skip; i < skip + n; i++) {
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
        for (let i = skip; i < skip + n; i++) {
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

/**
 * The last `n` periods that have ended, newest first, for sending by hand.
 * The running week or month is left out because its counts are not complete.
 */
export const endedPeriods = (periodType, today, n) => periodsBack(periodType, today, 1, n)

/**
 * What automatic sending fills on each run: the running week or month, whose
 * totals grow as cases come in, and the one just ended, for cases reported late.
 */
export const autoPeriods = (periodType, today) => periodsBack(periodType, today, 0, 2)

export const valueKey = (v) => `${v.dataElement}.${v.categoryOptionCombo}.${v.orgUnit}`

/** How many cases of a row its rules count, each case once as far as the row can tell. */
const casesCounted = ({ cases, suspected = 0, probable = 0, confirmed = 0, deaths = 0 }) =>
    cases ?? Math.max(suspected + probable + confirmed, deaths)

/**
 * One value per rule and linked district, zeros included.
 *
 * counts        [{ disease, district, <measure>: number }], see countCases.js
 * rules         saved disease mapping
 * links         { <SORMAS district uuid>: <DHIS2 unit id> }
 * assigned      Set of DHIS2 units the data set is assigned to
 *
 * Also returns the cases that will not reach DHIS2, so they can be shown:
 *   unlinked    [{ district, count }]  district has no DHIS2 unit (or the case has no district)
 *   unassigned  [{ orgUnit, count }]   unit does not report this data set
 * Only cases that a rule would count appear there.
 */
export const buildValues = ({ counts, rules, links, assigned }) => {
    const values = new Map()
    for (const orgUnit of new Set(Object.values(links))) {
        if (assigned.has(orgUnit)) {
            for (const rule of rules) {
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
    const add = (map, key, n) => n && map.set(key, (map.get(key) ?? 0) + n)
    for (const row of counts) {
        const orgUnit = links[row.district]
        if (!orgUnit) {
            add(unlinked, row.district, casesCounted(row))
        } else if (!assigned.has(orgUnit)) {
            add(unassigned, orgUnit, casesCounted(row))
        } else {
            for (const rule of rules.filter((r) => r.disease === row.disease)) {
                values.get(valueKey({ ...rule, orgUnit })).value += row[rule.measure] ?? 0
            }
        }
    }

    const list = (map, name) =>
        [...map].map(([key, count]) => ({ [name]: key, count })).sort((a, b) => b.count - a.count)
    return {
        values: [...values.values()],
        unlinked: list(unlinked, 'district'),
        unassigned: list(unassigned, 'orgUnit'),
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
