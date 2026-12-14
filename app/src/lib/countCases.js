/**
 * Counts SORMAS cases without ever reading one.
 *
 * SORMAS can list cases or say how many there are, but has no call that returns
 * totals by disease and district. So this asks "how many?" again and again, each
 * time for a narrower group: the whole period, then each disease, region and
 * district. Groups without cases are not looked into, once the parts add up to
 * the whole the rest are known to be 0, and only what a rule counts is asked for.
 *
 * The parts must always add up to the whole. That also catches a SORMAS that
 * ignores one of the filters, which would otherwise give wrong totals quietly.
 *
 * No network calls here: `howMany(criteria)` does the asking.
 */

const CLASSES = [
    'SUSPECT',
    'CONFIRMED',
    'PROBABLE',
    'NOT_CLASSIFIED',
    'NO_CASE',
    'CONFIRMED_NO_SYMPTOMS',
    'CONFIRMED_UNKNOWN_SYMPTOMS',
]

/** Measures that are a set of classifications (see MEASURES in diseases.js). */
const CLASSES_OF = {
    suspected: ['SUSPECT'],
    probable: ['PROBABLE'],
    confirmed: ['CONFIRMED', 'CONFIRMED_NO_SYMPTOMS', 'CONFIRMED_UNKNOWN_SYMPTOMS'],
}

const AT_ONCE = 6
const ATTEMPTS = 3

/** The parts did not add up to the whole. */
class Mismatch extends Error {}

const mustHold = (condition) => {
    if (!condition) {
        throw new Mismatch()
    }
}

/**
 * Midday UTC as SORMAS expects dates (milliseconds). SORMAS widens the two
 * dates to the start and end of their day in its own time zone; midday lands
 * on the right day in any zone from UTC-12 to UTC+11.
 */
export const noonMs = (day) => Date.parse(`${day}T12:00:00Z`)

/**
 * No newCaseDateType: SORMAS then uses its "most relevant" date, which is
 * symptom onset, or the report date when no onset is recorded.
 * No relevanceStatus: active and archived cases, never deleted ones.
 */
const between = (from, to) => ({ newCaseDateFrom: noonMs(from), newCaseDateTo: noonMs(to) })

// RESPONSIBLE: the place responsible for the case, not where the patient stayed.
const inRegion = (uuid) => ({ region: { uuid }, jurisdictionType: 'RESPONSIBLE' })
const inDistrict = (uuid) => ({ district: { uuid }, jurisdictionType: 'RESPONSIBLE' })

/** Lets only a few questions run at the same time, so SORMAS is not flooded. */
const limited = (ask, atOnce) => {
    let running = 0
    const waiting = []
    const next = () => {
        if (running < atOnce && waiting.length) {
            running++
            waiting.shift()()
        }
    }
    return async (criteria) => {
        await new Promise((resolve) => {
            waiting.push(resolve)
            next()
        })
        try {
            return await ask(criteria)
        } finally {
            running--
            next()
        }
    }
}

/**
 * Splits `total` cases over `options`.
 * Returns [{ option, n }] for options with cases, and `rest`: cases in none of them.
 */
const split = async (howMany, total, options, criteria) => {
    const found = []
    let rest = total
    for (let i = 0; i < options.length && rest > 0; i += AT_ONCE) {
        const batch = options.slice(i, i + AT_ONCE)
        const counts = await Promise.all(batch.map((option) => howMany(criteria(option))))
        counts.forEach((n, j) => {
            if (n > 0) {
                found.push({ option: batch[j], n })
                rest -= n
            }
        })
    }
    mustHold(rest >= 0)
    return { found, rest }
}

/** Cases matching `base` per responsible district, as a Map. The key is null for cases without a district. */
const splitPlaces = async (howMany, base, total, regions) => {
    const top = await split(howMany, total, regions, (r) => ({ ...base, ...inRegion(r.uuid) }))
    const places = new Map()
    let nowhere = top.rest
    const parts = await Promise.all(
        top.found.map(({ option, n }) =>
            split(howMany, n, option.districts, (uuid) => ({ ...base, ...inDistrict(uuid) }))
        )
    )
    for (const { found, rest } of parts) {
        nowhere += rest
        found.forEach(({ option, n }) => places.set(option, n))
    }
    return nowhere ? places.set(null, nowhere) : places
}

/** Only the districts in `places`, and the regions that have any. */
const narrow = (regions, places) =>
    regions
        .map((r) => ({ ...r, districts: r.districts.filter((d) => places.has(d)) }))
        .filter((r) => r.districts.length)

/** The asked `measures` of one disease, per district. `total` includes cases classified "not a case". */
const countDisease = async ({ howMany, base, disease, total, regions, measures }) => {
    const classes = await split(howMany, total, CLASSES, (c) => ({ ...base, caseClassification: c }))
    mustHold(classes.rest === 0)
    const inClass = new Map(classes.found.map(({ option, n }) => [option, n]))

    let where = regions
    const perDistrict = (criteria, n) =>
        n ? splitPlaces(howMany, { ...base, ...criteria }, n, where) : Promise.resolve(new Map())
    const noCase = { caseClassification: 'NO_CASE' }

    const rows = new Map()
    const add = (measure, places, sign = 1) =>
        places.forEach((n, district) => {
            const row = rows.get(district) ?? { disease, district }
            row[measure] = (row[measure] ?? 0) + sign * n
            mustHold(row[measure] >= 0)
            rows.set(district, row)
        })

    if (measures.has('cases')) {
        const all = await perDistrict({}, total)
        where = narrow(regions, all) // the rest of the country has no cases of this disease
        add('cases', all)
        add('cases', await perDistrict(noCase, inClass.get('NO_CASE')), -1)
    }
    for (const [measure, list] of Object.entries(CLASSES_OF)) {
        if (measures.has(measure)) {
            for (const c of list) {
                add(measure, await perDistrict({ caseClassification: c }, inClass.get(c)))
            }
        }
    }
    if (measures.has('deaths')) {
        const deceased = { outcome: 'DECEASED' }
        const died = await howMany({ ...base, ...deceased })
        if (died) {
            // If SORMAS overlooked the outcome, every case would look like a death.
            mustHold(died + (await howMany({ ...base, outcome: 'NO_OUTCOME' })) <= total)
            add('deaths', await perDistrict(deceased, died))
            const notCases = inClass.get('NO_CASE') ? await howMany({ ...base, ...deceased, ...noCase }) : 0
            add('deaths', await perDistrict({ ...deceased, ...noCase }, notCases), -1)
        }
    }
    return { total: total - (inClass.get('NO_CASE') ?? 0), rows: [...rows.values()] }
}

const countOnce = async ({ howMany, period, rules, diseases, regions }) => {
    const total = await howMany(period)
    if (!total) {
        return { totalCases: 0, counts: [], noRule: [] }
    }
    const measuresOf = new Map()
    rules.forEach(({ disease, measure }) =>
        measuresOf.set(disease, (measuresOf.get(disease) ?? new Set()).add(measure))
    )
    const all = [...measuresOf.keys(), ...diseases.filter((d) => !measuresOf.has(d))]
    const noCase = { caseClassification: 'NO_CASE' }

    const [perDisease, discarded] = await Promise.all([
        split(howMany, total, all, (disease) => ({ ...period, disease })),
        howMany({ ...period, ...noCase }),
    ])
    const totalCases = total - discarded

    const counts = []
    const noRule = []
    let other = totalCases // ends as cases of diseases SORMAS does not list, such as ones switched off
    await Promise.all(
        perDisease.found.map(async ({ option: disease, n }) => {
            const base = { ...period, disease }
            const measures = measuresOf.get(disease)
            if (measures) {
                const { total: real, rows } = await countDisease({
                    howMany,
                    base,
                    disease,
                    total: n,
                    regions,
                    measures,
                })
                counts.push(...rows)
                other -= real
                return
            }
            // No rule counts this disease: its total is only shown, so districts do not matter.
            const real = n - (discarded ? await howMany({ ...base, ...noCase }) : 0)
            mustHold(real >= 0)
            if (real) {
                noRule.push({ disease, count: real })
            }
            other -= real
        })
    )
    mustHold(other >= 0 && other <= perDisease.rest)
    if (other) {
        noRule.push({ disease: null, count: other })
    }
    mustHold((await howMany(period)) === total)
    return { totalCases, counts, noRule: noRule.sort((a, b) => b.count - a.count) }
}

/**
 * Counts the cases from `from` to `to` (YYYY-MM-DD, both included). Returns
 *   totalCases  all cases, without those classified "not a case"
 *   counts      [{ disease, district, <measure>: number, ... }] for diseases with
 *               a rule, holding the measures its rules use; what is missing is 0.
 *               `district` is null for cases without one
 *   noRule      [{ disease, count }] cases of other diseases; `disease` is null
 *               for diseases SORMAS does not list
 *
 * howMany     async (SORMAS case criteria) => number of cases
 * rules       saved disease mapping
 * diseases    diseases active in SORMAS, to name those without a rule
 * regions     [{ uuid, districts: [uuid] }]
 */
export const countCases = async ({ howMany, from, to, rules, diseases, regions }) => {
    const ask = limited(howMany, AT_ONCE)
    // If SORMAS ever ignored the dates, every count would be wrong. Ask for a week with no cases.
    if (await ask(between('1900-01-01', '1900-01-07'))) {
        throw new Error('SORMAS did not apply the dates asked for, so the counts cannot be trusted.')
    }
    for (let i = 0; i < ATTEMPTS; i++) {
        try {
            return await countOnce({ howMany: ask, period: between(from, to), rules, diseases, regions })
        } catch (error) {
            if (!(error instanceof Mismatch)) {
                throw error
            }
        }
    }
    throw new Error(
        'The SORMAS counts did not add up, so nothing was counted. Cases were probably being changed in SORMAS at the same time. Try again.'
    )
}

/** SORMAS regions and districts as `countCases` wants them. */
export const placeTree = (regions, districts) => {
    const tree = new Map((regions ?? []).map((r) => [r.uuid, { uuid: r.uuid, districts: [] }]))
    for (const d of districts ?? []) {
        tree.get(d.region?.uuid)?.districts.push(d.uuid)
    }
    return [...tree.values()]
}

/**
 * SORMAS quietly leaves out cases its user may not see, so an account tied to a
 * region or a disease would give totals that are too low without any error.
 * Returns what is wrong with the account, or null if it may count.
 */
export const accountProblem = (user, roles) => {
    const advice = ' Give it a national role such as National Observer, with no disease limit.'
    if (!user) {
        return 'The app could not check what the SORMAS account may see, so it did not go on.'
    }
    if (user.jurisdictionLevel !== 'NATION') {
        return `The SORMAS account does not see the whole country, so totals would be too low.${advice}`
    }
    if (user.limitedDiseases?.length) {
        return `The SORMAS account only sees some diseases, so totals would be too low.${advice}`
    }
    const mine = new Set((user.userRoles ?? []).map((r) => r.uuid))
    const tooNarrow = (roles ?? []).find(
        (r) => mine.has(r.uuid) && (r.portHealthUser || r.restrictAccessToAssignedEntities)
    )
    return tooNarrow
        ? `The SORMAS role ${tooNarrow.caption} does not see every case, so totals would be too low.${advice}`
        : null
}
