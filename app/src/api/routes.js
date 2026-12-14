/**
 * The link to SORMAS through DHIS2 itself (the DHIS2 "Route API").
 *
 *   browser -> DHIS2 /api/routes/<code>/run -> SORMAS REST API
 *
 * DHIS2 keeps the SORMAS login encrypted and adds it to each request. It never
 * gives the password back, so no browser sees it after it was typed in.
 *
 * Each SORMAS call has its own route with one fixed address. Nobody can use
 * them to reach another part of SORMAS. In particular the `cases` route is fixed
 * on a page far beyond the last case: SORMAS answers with the number of cases
 * and an empty list, so names cannot come out of it. (SORMAS reads the first
 * `offset` and `size` in an address, and DHIS2 puts the fixed ones first.)
 */

import { accountProblem } from '../lib/countCases.js'
import { SormasError } from './sormas.js'

/** DHIS2 authority that lets a user open this app, and so run these routes. Superusers always may. */
const APP_AUTHORITIES = ['M_sormasconnector', 'M_sormas-connector']

const PREFIX = 'SORMAS_CONNECTOR_'
const TIMEOUT_SECONDS = 60

/** name -> SORMAS REST path. `account` is added during setup, as it holds the account's own id. */
const PATHS = {
    version: 'info/version',
    regions: 'regions/all/0',
    districts: 'districts/all/0',
    diseases: 'diseaseconfigurations/diseaseNames',
    roles: 'userroles/all/0',
    cases: 'cases/indexList?offset=2000000000&size=1',
    regionsPush: 'regions/push',
    districtsPush: 'districts/push',
}

const trimEnd = (url) => String(url).replace(/\/+$/, '')
const codeOf = (name) => `${PREFIX}${name.toUpperCase()}`

/**
 * The SORMAS address as people know it, made into the address of its REST API.
 * "sormas.example.org/sormas-ui/#!dashboard" -> "https://sormas.example.org/sormas-rest"
 */
export const restAddress = (typed) => {
    const text = String(typed ?? '').trim()
    if (!text) {
        throw new SormasError('Enter the address of SORMAS.', 0)
    }
    let url
    try {
        url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    } catch {
        throw new SormasError(`"${text}" is not a web address.`, 0)
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
        throw new SormasError('The SORMAS address must start with https:// or http://.', 0)
    }
    if (url.username || url.password) {
        throw new SormasError('Leave the username and password out of the address.', 0)
    }
    const path = url.pathname.replace(/\/sormas-(ui|rest)(\/.*)?$/, '').replace(/\/+$/, '')
    return `${url.origin}${path}/sormas-rest`
}

const notAllowed = (origin) =>
    (origin.startsWith('http://')
        ? `This DHIS2 server does not allow connections to ${origin}, because it starts with http://. DHIS2 only allows https:// unless its administrator says otherwise. `
        : `This DHIS2 server does not allow connections to ${origin}. `) +
    `Either use an https:// address for SORMAS, or ask the DHIS2 administrator to add this line to dhis.conf and restart DHIS2: route.remote_servers_allowed = https://*,${origin}`

const readAnswer = async (response) => {
    const text = await response.text()
    try {
        return { text, json: text ? JSON.parse(text) : null }
    } catch {
        return { text, json: undefined }
    }
}

/** DHIS2 errors carry httpStatusCode. Anything else that is not OK came from SORMAS. */
const explainRun = ({ status }, json) => {
    if (json?.httpStatusCode) {
        switch (status) {
            case 401:
                return 'Your DHIS2 session has expired. Log in again.'
            case 403:
                return 'Your DHIS2 account may not use the link to SORMAS. Ask a DHIS2 administrator for the SORMAS Connector app authority.'
            case 404:
                return 'This DHIS2 is not connected to SORMAS yet. Set it up on the Connection tab.'
            default:
                return 'DHIS2 could not reach SORMAS. Check that SORMAS is running, that its address is right, that the DHIS2 server can reach it, and that its https certificate is valid.'
        }
    }
    if (status === 401) {
        return 'SORMAS refused the username or password. Enter them again on the Connection tab.'
    }
    if (status === 403) {
        return 'SORMAS refused the request. The role of the SORMAS account needs the SORMAS_REST right, and the rights for this action.'
    }
    if (status === 404) {
        return 'SORMAS was not found at this address. Check it on the Connection tab.'
    }
    if (status >= 300 && status < 400) {
        return 'The SORMAS address sends visitors on to another address. Enter the final one, usually the https:// address.'
    }
    if (status === 504) {
        return 'SORMAS took too long to answer. Try again.'
    }
    if (status === 502 || status === 503) {
        return 'SORMAS is not answering, or the DHIS2 server does not allow connections to its address. Check that SORMAS is running.'
    }
    return `SORMAS answered with HTTP ${status}.`
}

const dhis2Fetch =
    (baseUrl, fetch) =>
    async (path, { method = 'GET', body } = {}) => {
        const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json'
        }
        try {
            return await fetch(`${trimEnd(baseUrl)}/api/routes${path}`, {
                method,
                headers,
                credentials: 'include',
                cache: 'no-store',
                body: body === undefined ? undefined : JSON.stringify(body),
            })
        } catch (error) {
            throw new SormasError(`Could not reach DHIS2 (${error.message}).`, 0)
        }
    }

const runner =
    (call) =>
    async (name, { method, body, query = '' } = {}) => {
        const response = await call(`/${codeOf(name)}/run${query && `?${query}`}`, { method, body })
        const { text, json } = await readAnswer(response)
        if (!response.ok) {
            throw new SormasError(explainRun(response, json), response.status)
        }
        if (/^\s*<(!doctype|html)/i.test(text)) {
            throw new SormasError('A web page came back instead of SORMAS data. Check the SORMAS address.', 0)
        }
        return json === undefined ? text : json
    }

const browserFetch = (...args) => globalThis.fetch(...args)

/** Runs the named routes: run('regions'), run('cases', { method: 'POST', body }). */
export const createRouteRunner = ({ baseUrl, fetch = browserFetch }) => runner(dhis2Fetch(baseUrl, fetch))

/** Sets up, replaces and removes the routes. Needs a DHIS2 user who may manage routes. */
export const createRouteAdmin = ({ baseUrl, fetch = browserFetch }) => {
    const call = dhis2Fetch(baseUrl, fetch)
    const run = runner(call)

    const manage = async (path, options, origin) => {
        const response = await call(path, options)
        const { json } = await readAnswer(response)
        if (response.ok) {
            return json
        }
        const { status } = response
        const details = [json?.message, ...(json?.response?.errorReports ?? []).map((e) => e.message)]
            .filter(Boolean)
            .join(' ')
        if (status === 401) {
            throw new SormasError('Your DHIS2 session has expired. Log in again.', status)
        }
        if (status === 404 && path.startsWith('?')) {
            throw new SormasError(
                'This DHIS2 is too old to connect to SORMAS by itself. It needs version 2.40 or newer.',
                status
            )
        }
        if (origin && /not permitted/i.test(details)) {
            throw new SormasError(notAllowed(origin), status)
        }
        if (status === 403) {
            throw new SormasError(
                'Your DHIS2 account may not set up the link to SORMAS. Ask a DHIS2 superuser to do it once; after that, everyone who may open this app can use it.',
                status
            )
        }
        throw new SormasError(`DHIS2 could not save the link to SORMAS: ${details || `HTTP ${status}`}`, status)
    }

    const listRoutes = async () => {
        const answer = await manage(`?filter=code:like:${PREFIX}&fields=id,code&paging=false`)
        return (answer?.routes ?? []).filter((r) => r.code?.startsWith(PREFIX))
    }

    const routeBody = (name, url, login, authorities) => ({
        name: `SORMAS Connector: ${name}`,
        code: codeOf(name),
        description: 'Made by the SORMAS Connector app. Change it there, not here.',
        disabled: false,
        url,
        auth: { type: 'http-basic', username: login.username, password: login.password },
        headers: {},
        authorities,
        responseTimeoutSeconds: TIMEOUT_SECONDS,
        // Nobody by sharing: only superusers, whoever sets this up, and holders of `authorities`.
        publicAccess: '--------',
        sharing: { public: '--------', external: false, users: {}, userGroups: {} },
    })

    const removeRoute = (id) => manage(`/${id}`, { method: 'DELETE' })

    /** Asks SORMAS one question over a route that exists only for that, and that other app users may not run. */
    const tryOnce = async (path, address, login) => {
        for (const { id } of (await listRoutes()).filter((r) => r.code === codeOf('setup'))) {
            await removeRoute(id) // left by a setup that was cut off
        }
        const body = routeBody('setup', `${address}/${path}`, login, [])
        const made = await manage('', { method: 'POST', body }, new URL(address).origin)
        try {
            return await run('setup')
        } finally {
            await removeRoute(made.response.uid)
        }
    }

    return {
        /**
         * Tries the address and login, and only if they work saves them in DHIS2,
         * in place of any earlier ones. Returns { address, username, version }.
         */
        connect: async ({ address: typed, username: typedName, password }) => {
            const address = restAddress(typed)
            const login = { username: String(typedName ?? '').trim(), password }
            if (!login.username || !password) {
                throw new SormasError('Enter the username and password of the SORMAS account.', 0)
            }
            const version = await tryOnce(PATHS.version, address, login)
            if (!/^\d+\.\d+/.test(String(version))) {
                throw new SormasError('What answers at this address is not SORMAS. Check the address.', 0)
            }
            const users = await tryOnce('users/all/0', address, login)
            const me = (Array.isArray(users) ? users : []).find(
                (u) => u.userName?.toLowerCase() === login.username.toLowerCase()
            )
            const problem = accountProblem(me, await tryOnce(PATHS.roles, address, login))
            if (problem) {
                throw new SormasError(problem, 403)
            }

            const existing = new Map((await listRoutes()).map((r) => [r.code, r.id]))
            const paths = { ...PATHS, account: `users/${encodeURIComponent(me.uuid)}` }
            for (const [name, path] of Object.entries(paths)) {
                const body = routeBody(name, `${address}/${path}`, login, APP_AUTHORITIES)
                const id = existing.get(body.code)
                await manage(
                    id ? `/${id}` : '',
                    id ? { method: 'PUT', body: { id, ...body } } : { method: 'POST', body },
                    new URL(address).origin
                )
            }
            return { address, username: login.username, version: String(version) }
        },

        /** Takes the link out of DHIS2, with the SORMAS login. */
        disconnect: async () => {
            for (const { id } of await listRoutes()) {
                await removeRoute(id)
            }
        },
    }
}
