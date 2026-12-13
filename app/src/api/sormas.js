/**
 * Minimal client for the SORMAS REST API (/sormas-rest).
 *
 * The browser never holds SORMAS credentials. Requests go to a gateway on the
 * DHIS2 server that checks the DHIS2 session and adds the SORMAS service
 * account (deploy-dhis2-server/sormas_connector_service.py). That is why every
 * request is sent with the DHIS2 cookies (credentials: 'include').
 */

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

export const createSormasClient = (baseUrl) => {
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
        /**
         * Active case-surveillance diseases (enum names such as "CHOLERA").
         * The REST endpoint takes `primary` as a plain boolean, where false
         * means "non-primary only", so both halves are fetched and merged.
         */
        diseases: async () => {
            const [primary, others] = await Promise.all([
                request('diseaseconfigurations/diseaseNames?active=true&primary=true&caseBased=true'),
                request('diseaseconfigurations/diseaseNames?active=true&primary=false&caseBased=true'),
            ])
            return [...new Set([...(primary ?? []), ...(others ?? [])])]
        },
        /**
         * Cases between two dates (YYYY-MM-DD, both included), already counted
         * on the DHIS2 server: { total, groups: [{ disease, district,
         * caseClassification, outcome, count }] }. No case details come here.
         */
        caseCounts: (from, to) => request(`connector/case-counts?from=${from}&to=${to}`),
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
