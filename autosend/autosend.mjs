#!/usr/bin/env node
/**
 * SORMAS Connector: automatic sending.
 *
 * Every few minutes (5 by default) counts the SORMAS cases of the running week
 * or month and of the one just ended, and sends the totals that changed to
 * DHIS2. It uses the mappings and the SORMAS connection saved in the app, and
 * the same counting code, so its totals are those of the Send data tab.
 *
 *   node autosend.mjs [--config <file>] [--once | --check]
 *
 * Settings come from the environment, or from a file of KEY=VALUE lines:
 *   DHIS2_URL          address of DHIS2, such as https://dhims.example.org/dhis
 *   DHIS2_TOKEN        a DHIS2 personal access token of the sender's DHIS2 user
 *                      (or DHIS2_USERNAME and DHIS2_PASSWORD)
 *   INTERVAL_MINUTES   minutes from the start of one run to the next, default 5
 *
 * --once   one run, then stop. Exits with 1 if anything went wrong.
 * --check  logs in and checks the app's setup, without counting or sending.
 */

import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { writeKey } from '../app/src/api/datastore.js'
import { createRouteRunner } from '../app/src/api/routes.js'
import { createRouteClient } from '../app/src/api/sormas.js'
import { STATUS_KEY, runOnce } from '../app/src/lib/autoSend.js'
import { loadSetup } from '../app/src/lib/sendSetup.js'
import { createDhis2 } from './dhis2.mjs'

const log = (message) => console.log(`${new Date().toISOString()} ${message}`)

const readConfigFile = (file) => {
    const found = {}
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)
        if (match) {
            found[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
        }
    }
    return found
}

const readConfig = (argv) => {
    const at = argv.indexOf('--config')
    const fromFile = at >= 0 ? readConfigFile(argv[at + 1]) : {}
    const get = (name) => process.env[name] || fromFile[name] || ''
    const config = {
        baseUrl: get('DHIS2_URL'),
        token: get('DHIS2_TOKEN'),
        username: get('DHIS2_USERNAME'),
        password: get('DHIS2_PASSWORD'),
        minutes: Number(get('INTERVAL_MINUTES') || 5),
        once: argv.includes('--once'),
        check: argv.includes('--check'),
    }
    if (!/^https?:\/\//.test(config.baseUrl)) {
        throw new Error('Set DHIS2_URL to the address of DHIS2, starting with https://')
    }
    if (!(config.minutes >= 1)) {
        throw new Error('INTERVAL_MINUTES must be 1 or more.')
    }
    return config
}

const describe = (p) =>
    p.problem
        ? `${p.period}: ${p.problem}`
        : `${p.period}: ${p.cases} cases, ${p.imported} values added, ${p.updated} changed` +
          (p.notSent ? `, ${p.notSent} cases with nowhere to go in DHIS2` : '')

/** One run, saved in the dataStore for the app to show. Returns true if all went well. */
const cycle = async (dhis2, sormas) => {
    let status
    try {
        status = await runOnce({
            engine: dhis2.engine,
            sormas,
            readValues: dhis2.readValues,
            post: dhis2.post,
        })
    } catch (error) {
        status = { startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), periods: [], problem: error.message }
    }
    status.host = hostname()
    if (status.paused) {
        log('Paused in the app (Send data tab). Nothing counted.')
    } else if (status.problem) {
        log(`Not sent: ${status.problem}`)
    } else {
        status.periods.forEach((p) => log(describe(p)))
    }
    try {
        await writeKey(dhis2.engine, STATUS_KEY, status)
    } catch (error) {
        log(`Could not save the status in DHIS2: ${error.message}`)
    }
    return !status.problem && status.periods.every((p) => !p.problem)
}

const main = async () => {
    const config = readConfig(process.argv.slice(2))
    // DHIS2 errors are explained for people in the browser; cookies and caching do not apply here.
    const dhis2 = createDhis2(config)
    const routeFetch = (url, { credentials, cache, ...options }) => dhis2.fetch(url, options)
    const sormas = createRouteClient(createRouteRunner({ baseUrl: config.baseUrl, fetch: routeFetch }))

    const plan = config.once || config.check ? '' : `A run every ${config.minutes} minutes.`
    try {
        const me = await dhis2.me()
        log(`Logged in to ${dhis2.baseUrl} as ${me.username}. ${plan}`)
    } catch (error) {
        if (config.once || config.check) {
            throw error
        }
        log(`${error.message} Trying again at each run. ${plan}`)
    }

    if (config.check) {
        const setup = await loadSetup(dhis2.engine, sormas)
        if (setup.problem) {
            throw new Error(setup.problem)
        }
        log(`Ready: SORMAS answers, data set ${setup.dataSet.displayName}, ${setup.unitNames.size} linked districts.`)
        return
    }
    if (config.once) {
        process.exitCode = (await cycle(dhis2, sormas)) ? 0 : 1
        return
    }
    for (;;) {
        const started = Date.now()
        await cycle(dhis2, sormas)
        // A run that takes longer than the interval is followed straight away, never overlapped.
        const wait = Math.max(0, config.minutes * 60_000 - (Date.now() - started))
        await new Promise((resolve) => setTimeout(resolve, wait))
    }
}

process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))

main().catch((error) => {
    log(`Stopped: ${error.message}`)
    process.exit(1)
})
