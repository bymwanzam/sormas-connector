/**
 * Clients for the SORMAS REST API (/sormas-rest). There are two ways to reach
 * SORMAS, with the same calls:
 *
 *   createRouteClient    through DHIS2 itself (see routes.js). The normal way:
 *                        nothing has to be installed on the server.
 *   createGatewayClient  through the connector service on the DHIS2 server
 *                        (deploy-dhis2-server/sormas_connector_service.py), for
 *                        servers where the first way is not possible.
 *
 * Either way the SORMAS login stays on the server, and requests are sent with
 * the DHIS2 cookies (credentials: 'include').
 */

import { accountProblem, countCases, placeTree } from '../lib/countCases.js'
import { countGroups } from '../lib/counts.js'

export class SormasError extends Error {
    constructor(message, status) {
        super(message)
        this.name = 'SormasError'
        this.status = status
    }
}

/** Resolves the SORMAS REST address: the saved setting, or <DHIS2>/sormas-rest/. */
export const resolveSormasBase = (setting, dhis2BaseUrl) => {
    const fallback = `${String(dhis2BaseUrl).replace(/\/+$/, '')}/sormas-rest`
    const raw = (setting || '').trim() || fallback
    return new URL(raw.endsWith('/') ? raw : `${raw}/`, window.location.href).toString()
}

const explainStatus = (status, baseUrl) => {
    switch (status) {
        case 401:
            return 'Not authorised. Either your DHIS2 session has expired (log in again) or the gateway’s SORMAS service account was refused.'
        case 403:
            return 'SORMAS refused the request. The service account’s user role needs the SORMAS_REST right, and the rights for this action.'
        case 404:
            return `Nothing found at ${baseUrl}. Check the SORMAS address and that the gateway forwards /sormas-rest/.`
        case 502:
        case 503:
        case 504:
            return 'The gateway is running but SORMAS is not answering. Check that the SORMAS server and its database are up.'
        default:
            return `SORMAS answered with HTTP ${status}.`
    }
}

/** The connector service on the DHIS2 server explains its refusals as { message }. */
const gatewayMessage = async (response) => {
    try {
        const { message } = await response.json()
        return typeof message === 'string' && message ? message : null
    } catch {
        return null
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

export const createGatewayClient = (baseUrl) => {
    const request = async (path, { method = 'GET', body } = {}) => {
        const headers = { Accept: 'application/json' }
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json'
        }
        let response
        try {
            response = await fetch(new URL(path, baseUrl), {
                method,
                headers,
                credentials: 'include',
                // Browsers can keep a redirect DHIS2 gave for these addresses before the
                // connector service was installed. Always ask the server.
                cache: 'no-store',
                body: body === undefined ? undefined : JSON.stringify(body),
            })
        } catch (error) {
            throw new SormasError(
                `Could not reach SORMAS at ${baseUrl} (${error.message}). Check that the gateway is running and allows this app’s address.`,
                0
            )
        }
        // 207 Multi-Status is how SORMAS reports per-record results of a push.
        if (!response.ok && response.status !== 207) {
            throw new SormasError(
                (await gatewayMessage(response)) ?? explainStatus(response.status, baseUrl),
                response.status
            )
        }
        const text = await response.text()
        if (!text) {
            return null
        }
        try {
            return JSON.parse(text)
        } catch {
            return text
        }
    }

    return {
        baseUrl,
        version: () => request('info/version'),
        regions: () => request('regions/all/0'),
        districts: () => request('districts/all/0'),
        diseases: () => readDiseases((query) => request(`diseaseconfigurations/diseaseNames?${query}`)),
        /** See countCases. The service on the DHIS2 server counts; no case details come here. */
        caseCounts: async (from, to, rules) =>
            countGroups((await request(`connector/case-counts?from=${from}&to=${to}`)).groups, rules),
        pushRegions: (dtos) => request('regions/push', { method: 'POST', body: dtos }),
        pushDistricts: (dtos) => request('districts/push', { method: 'POST', body: dtos }),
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
