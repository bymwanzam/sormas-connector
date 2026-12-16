/**
 * The client for the SORMAS REST API (/sormas-rest), reached through DHIS2
 * itself (see routes.js): nothing has to be installed on the server, and the
 * SORMAS login stays in DHIS2.
 */

import { accountProblem, countCases, placeTree } from '../lib/countCases.js'

export class SormasError extends Error {
    constructor(message, status) {
        super(message)
        this.name = 'SormasError'
        this.status = status
    }
}

/**
 * Active case-surveillance diseases (enum names such as "CHOLERA").
 * The REST endpoint takes `primary` as a plain boolean, where false means
 * "non-primary only", so both halves are fetched and merged.
 */
const readDiseases = async (ask) => {
    const halves = await Promise.all(
        [true, false].map((primary) => ask(`active=true&primary=${primary}&caseBased=true`))
    )
    return [...new Set(halves.flatMap((half) => half ?? []))]
}

// No answer, or one that says the server in between had a problem.
const PASSING = new Set([0, 502, 503, 504])

/** A count asks hundreds of small questions: one that gets lost on the way is asked again. */
const persistent = async (ask, pause = 1000) => {
    for (let left = 2; ; left--) {
        try {
            return await ask()
        } catch (error) {
            if (!left || !PASSING.has(error.status)) {
                throw error
            }
            await new Promise((resolve) => setTimeout(resolve, pause))
        }
    }
}

/** SORMAS through DHIS2 routes. `run` comes from createRouteRunner. */
export const createRouteClient = (run, { pause } = {}) => {
    const regions = () => run('regions')
    const districts = () => run('districts')
    const diseases = () => readDiseases((query) => run('diseases', { query }))
    const howMany = async (criteria) => {
        const body = { criteria, sortProperties: [{ propertyName: 'uuid', ascending: true }] }
        const page = await persistent(() => run('cases', { method: 'POST', body }), pause)
        if (!Number.isInteger(page?.totalElementCount)) {
            throw new SormasError('SORMAS sent an answer this version of the app cannot read.', 0)
        }
        return page.totalElementCount
    }
    return {
        version: () => run('version'),
        regions,
        districts,
        diseases,
        /** Cases between two dates, counted. See countCases. `rules` is the saved disease mapping. */
        caseCounts: async (from, to, rules) => {
            const [account, roles, regionList, districtList, diseaseList] = await Promise.all([
                run('account'),
                run('roles'),
                regions(),
                districts(),
                diseases(),
            ])
            const problem = accountProblem(account, roles)
            if (problem) {
                throw new SormasError(problem, 403)
            }
            return countCases({
                howMany,
                from,
                to,
                rules,
                diseases: diseaseList,
                regions: placeTree(regionList, districtList),
            })
        },
        pushRegions: (dtos) => run('regionsPush', { method: 'POST', body: dtos }),
        pushDistricts: (dtos) => run('districtsPush', { method: 'POST', body: dtos }),
    }
}

/**
 * Reads SORMAS's push answer: one entry per posted record, each with a
 * statusCode. Returns how many records failed and their messages.
 */
export const summarisePushResult = (result, posted) => {
    const entries = Array.isArray(result) ? result : []
    const failures = []
    entries.forEach((entry, index) => {
        const status = entry?.statusCode ?? entry?.status ?? 200
        if (status >= 400) {
            const name = posted[index]?.name ?? posted[index]?.uuid ?? `record ${index + 1}`
            const detail = typeof entry?.entity === 'string' ? entry.entity : `HTTP ${status}`
            failures.push(`${name}: ${detail}`)
        }
    })
    return { total: posted.length, failed: failures.length, failures }
}
