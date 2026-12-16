import { MEASURES_BY_ID } from './diseases.js'

/**
 * For tests only: counts the slow, obvious way, by looking at every case, into
 * the form countCases returns. countCases must give the same answers.
 * groups: [{ disease, district, caseClassification, outcome, count }]
 */
export const countGroups = (all, rules) => {
    // Classified "not a case" in SORMAS: no rule counts these, and they are not cases to report on.
    const groups = all.filter((g) => g.caseClassification !== 'NO_CASE')
    const ruled = new Set(rules.map((r) => r.disease))
    const rows = new Map()
    const noRule = new Map()
    for (const g of groups) {
        if (!ruled.has(g.disease)) {
            noRule.set(g.disease, (noRule.get(g.disease) ?? 0) + g.count)
            continue
        }
        const district = g.district ?? null
        const key = `${g.disease}.${district}`
        const row = rows.get(key) ?? { disease: g.disease, district }
        for (const measure of new Set(rules.filter((r) => r.disease === g.disease).map((r) => r.measure))) {
            row[measure] = (row[measure] ?? 0) + (MEASURES_BY_ID.get(measure).test(g) ? g.count : 0)
        }
        rows.set(key, row)
    }
    return {
        totalCases: groups.reduce((n, g) => n + g.count, 0),
        counts: [...rows.values()],
        noRule: [...noRule].map(([disease, count]) => ({ disease, count })).sort((x, y) => y.count - x.count),
    }
}
