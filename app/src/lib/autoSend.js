/**
 * One run of automatic sending: counts the running week or month and the one
 * just ended, and sends what changed, with no one to click "Send".
 *
 * It does what the Send data tab does, with the tab's defaults: new and
 * changed values are sent, empty cells are not filled with 0. DHIS2 checks the
 * values first (dry run); a period is sent only if DHIS2 would accept every
 * value of it.
 *
 * No network calls here, so it can be tested. The automatic sender
 * (autosend/autosend.mjs) passes in:
 *
 *   engine     query() and mutate() as in the DHIS2 app runtime
 *   sormas     a client from api/sormas.js
 *   readValues ({ dataSet, period, units }) => values now in DHIS2
 *   post       (payload, dryRun) => import summary, see readImportSummary
 */

import { readKey } from '../api/datastore.js'
import { autoPeriods, buildValues, compareValues, rowsToSend, toPayload } from './counts.js'
import { loadSetup } from './sendSetup.js'

/** dataStore key with the last run, which the Send data tab shows. */
export const STATUS_KEY = 'autoSendStatus'

const sendPeriod = async ({ sormas, readValues, post, setup, period }) => {
    const found = await sormas.caseCounts(period.from, period.to, setup.rules)
    const { values, unlinked, unassigned } = buildValues({ ...setup, counts: found.counts })
    const units = [...new Set(values.map((v) => v.orgUnit))]
    const existing = await readValues({ dataSet: setup.dataSet.id, period: period.id, units })
    const outgoing = rowsToSend(compareValues(values, existing), false)
    const result = {
        period: period.id,
        label: period.label,
        cases: found.totalCases,
        notSent: [...unlinked, ...unassigned, ...found.noRule].reduce((n, i) => n + i.count, 0),
        imported: 0,
        updated: 0,
    }
    if (!outgoing.length) {
        return result
    }
    const payload = toPayload(outgoing, setup.dataSet.id, period.id)
    const check = await post(payload, true)
    if (check.ignored || check.problems.length) {
        return {
            ...result,
            problem: `DHIS2 would refuse ${check.ignored || 'some'} of ${outgoing.length} values, so none were sent. ${check.problems.slice(0, 5).join(' ')}`.trim(),
        }
    }
    const sent = await post(payload, false)
    return {
        ...result,
        imported: sent.imported,
        updated: sent.updated,
        ...(sent.ignored || sent.problems.length
            ? { problem: `DHIS2 refused ${sent.ignored} values. ${sent.problems.slice(0, 5).join(' ')}`.trim() }
            : {}),
    }
}

/**
 * Returns the status to save:
 *   { startedAt, finishedAt, paused?, problem?, dataSet?, periods: [{ period, label,
 *     cases, notSent, imported, updated, problem? }] }
 */
export const runOnce = async ({ engine, sormas, readValues, post, now = () => new Date() }) => {
    const startedAt = now().toISOString()
    const done = (rest) => ({ startedAt, finishedAt: now().toISOString(), periods: [], ...rest })

    const settings = await readKey(engine, 'settings', {})
    if (settings?.autoSend?.paused) {
        return done({ paused: true })
    }
    const setup = await loadSetup(engine, sormas)
    if (setup.problem) {
        return done({ problem: setup.problem })
    }
    const periods = []
    for (const period of autoPeriods(setup.dataSet.periodType, now())) {
        try {
            periods.push(await sendPeriod({ sormas, readValues, post, setup, period }))
        } catch (error) {
            periods.push({ period: period.id, label: period.label, problem: error.message })
        }
    }
    return done({ dataSet: setup.dataSet.displayName, periods })
}
