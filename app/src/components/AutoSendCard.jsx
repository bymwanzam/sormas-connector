import { useDataEngine } from '@dhis2/app-runtime'
import { Button, NoticeBox } from '@dhis2/ui'
import { useEffect, useState } from 'react'
import { readKey } from '../api/datastore.js'
import classes from '../App.module.css'
import { STATUS_KEY } from '../lib/autoSend.js'
import { useSettings } from '../settings.jsx'

// The sender runs every 5 minutes by default. Longer without news, and it has probably stopped.
const STALE_MINUTES = 20

const ago = (iso) => {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000)
    if (minutes < 1) {
        return 'just now'
    }
    if (minutes < 120) {
        return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
    }
    return new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
}

const PeriodLine = ({ p }) =>
    p.problem ? (
        <li>
            {p.label}: <strong>not sent.</strong> {p.problem}
        </li>
    ) : (
        <li>
            {p.label}: {p.cases} cases in SORMAS, {p.imported} values added, {p.updated} changed
            {p.notSent > 0 && ` (${p.notSent} cases with nowhere to go in DHIS2)`}
        </li>
    )

/**
 * What the automatic sender (autosend/ in this project) last did, and a switch
 * to pause it. It writes its status to the dataStore after each run.
 */
export const AutoSendCard = ({ active }) => {
    const engine = useDataEngine()
    const { settings, save } = useSettings()
    const [status, setStatus] = useState(undefined)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const paused = Boolean(settings.autoSend?.paused)

    useEffect(() => {
        if (!active) {
            return undefined
        }
        let cancelled = false
        const read = () =>
            readKey(engine, STATUS_KEY, null)
                .then((s) => !cancelled && setStatus(s))
                .catch(() => !cancelled && setStatus(null))
        read()
        const timer = setInterval(read, 60000)
        return () => {
            cancelled = true
            clearInterval(timer)
        }
    }, [active, engine])

    const toggle = async () => {
        setBusy(true)
        setError(null)
        try {
            await save({ autoSend: { ...settings.autoSend, paused: !paused } })
        } catch (e) {
            setError(e)
        }
        setBusy(false)
    }

    if (status === undefined) {
        return null
    }
    const stale = status && Date.now() - Date.parse(status.finishedAt) > STALE_MINUTES * 60000
    return (
        <section className={`${classes.card} ${classes.spaced}`}>
            <div className={classes.toolbar}>
                <h2>Automatic sending</h2>
                <div className={classes.grow} />
                {status && (
                    <Button small loading={busy} onClick={toggle}>
                        {paused ? 'Resume automatic sending' : 'Pause automatic sending'}
                    </Button>
                )}
            </div>
            {!status && (
                <p className={classes.muted}>
                    Not set up. An automatic sender can count and send the running week or month every 5 minutes. A
                    DHIS2 administrator sets it up on a server (see the README).
                </p>
            )}
            {status && (
                <>
                    <p className={classes.muted}>
                        Every few minutes the running week or month and the one before are counted, and totals that
                        changed are sent. This replaces values in DHIS2, also ones typed in by hand. Empty cells are not
                        filled with 0.
                    </p>
                    {paused && (
                        <NoticeBox warning title="Paused">
                            Nothing is counted or sent until it is resumed.
                        </NoticeBox>
                    )}
                    {stale && !paused && (
                        <NoticeBox warning title="The automatic sender has not run for a while">
                            Its last run was {ago(status.finishedAt)}. Check that it is still running
                            {status.host ? ` on ${status.host}` : ''}.
                        </NoticeBox>
                    )}
                    <p>
                        Last run {ago(status.finishedAt)}
                        {status.host ? ` on ${status.host}` : ''}.{status.paused && ' It was paused then.'}
                    </p>
                    {status.problem && (
                        <NoticeBox error title="Nothing was sent">
                            {status.problem}
                        </NoticeBox>
                    )}
                    {status.periods?.length > 0 && (
                        <ul>
                            {status.periods.map((p) => (
                                <PeriodLine key={p.period} p={p} />
                            ))}
                        </ul>
                    )}
                </>
            )}
            {error && (
                <NoticeBox error title="Could not save">
                    {error.message}
                </NoticeBox>
            )}
        </section>
    )
}
