/**
 * DHIS2 for the automatic sender, logged in as its own DHIS2 user with a
 * personal access token (or a username and password).
 *
 * Gives the app's code what the DHIS2 app runtime gives it in the browser:
 * an `engine` with query() and mutate(), and a `fetch` that adds the login.
 */

import { readImportSummary } from '../app/src/lib/counts.js'
import { readDataValues } from '../app/src/lib/dataValues.js'

const trimEnd = (url) => String(url).replace(/\/+$/, '')

export const authHeader = ({ token, username, password }) => {
    if (token) {
        return `ApiToken ${token}`
    }
    if (username && password) {
        return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
    }
    throw new Error('Give DHIS2_TOKEN, or DHIS2_USERNAME and DHIS2_PASSWORD.')
}

/** An error shaped like the app runtime's, which datastore.js understands. */
const dhis2Error = (status, json, what) => {
    const error = new Error(
        status === 401
            ? 'DHIS2 refused the automatic sender’s login. Check DHIS2_TOKEN (or the username and password).'
            : `DHIS2 ${what}: ${json?.message ?? `HTTP ${status}`}`
    )
    error.details = { httpStatusCode: status, ...(json ?? {}) }
    return error
}

const toQuery = (params = {}) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
        for (const v of Array.isArray(value) ? value : [value]) {
            query.append(key, String(v))
        }
    }
    const text = query.toString()
    return text ? `?${text}` : ''
}

export const createDhis2 = ({ baseUrl, token, username, password, fetch = globalThis.fetch }) => {
    const authorization = authHeader({ token, username, password })
    const base = trimEnd(baseUrl)

    /** fetch with the login added. Never follows a redirect to a login page. */
    const authFetch = (url, options = {}) =>
        fetch(url, {
            ...options,
            redirect: 'manual',
            headers: { ...(options.headers ?? {}), Authorization: authorization },
        })

    const api = async (path, { method = 'GET', body, what = 'refused the request' } = {}) => {
        let response
        try {
            response = await authFetch(`${base}/api/${path}`, {
                method,
                headers: {
                    Accept: 'application/json',
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            })
        } catch (error) {
            throw new Error(`Could not reach DHIS2 at ${base} (${error.cause?.message ?? error.message}).`)
        }
        const text = await response.text()
        let json = null
        try {
            json = text ? JSON.parse(text) : null
        } catch {
            if (response.ok || response.status < 400) {
                throw new Error(`DHIS2 did not answer with data at ${base} (HTTP ${response.status}). Check DHIS2_URL.`)
            }
        }
        return { response, json }
    }

    const engine = {
        query: async (spec) => {
            const out = {}
            for (const [key, { resource, params }] of Object.entries(spec)) {
                const { response, json } = await api(`${resource}${toQuery(params)}`)
                if (!response.ok) {
                    throw dhis2Error(response.status, json, `could not read ${resource}`)
                }
                out[key] = json
            }
            return out
        },
        mutate: async ({ resource, type, data, params }) => {
            const method = { create: 'POST', update: 'PUT', delete: 'DELETE' }[type]
            const { response, json } = await api(`${resource}${toQuery(params)}`, { method, body: data })
            if (!response.ok) {
                throw dhis2Error(response.status, json, `could not save ${resource}`)
            }
            return json
        },
    }

    return {
        baseUrl: base,
        fetch: authFetch,
        engine,
        /** The DHIS2 user the sender logs in as. */
        me: () => engine.query({ me: { resource: 'me', params: { fields: 'username,authorities' } } }).then((r) => r.me),
        readValues: ({ dataSet, period, units }) =>
            readDataValues({ baseUrl: base, dataSet, period, units, fetch: authFetch }),
        /** Sends values; DHIS2 answers 409 when it refuses any, with the summary inside. */
        post: async (payload, dryRun) => {
            const { response, json } = await api(
                `dataValueSets${toQuery({ dryRun, importStrategy: 'CREATE_AND_UPDATE' })}`,
                { method: 'POST', body: payload }
            )
            const summary = readImportSummary(json)
            if (!summary) {
                throw dhis2Error(response.status, json, 'did not take the values')
            }
            return summary
        },
    }
}
