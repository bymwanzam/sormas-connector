import { Button, ButtonStrip, CircularLoader, Modal, ModalActions, ModalContent, ModalTitle, NoticeBox } from '@dhis2/ui'
import { useEffect, useState } from 'react'
import classes from '../App.module.css'

const Problems = ({ list }) => (
    <ul>
        {list.slice(0, 10).map((p) => (
            <li key={p}>{p}</li>
        ))}
        {list.length > 10 && <li>and {list.length - 10} more</li>}
    </ul>
)

/**
 * Last stop before writing to DHIS2. DHIS2 checks the values first (dry run,
 * nothing is saved); sending is offered only if it would accept all of them.
 */
export const SendModal = ({ rows, period, dataSetName, post, onSent, onClose }) => {
    const [check, setCheck] = useState({ running: true, problems: [], error: null })
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const changes = rows.filter((r) => r.status === 'change').length

    useEffect(() => {
        let cancelled = false
        post(true)
            .then((s) => {
                if (!cancelled) {
                    const problems = s.ignored && !s.problems.length ? [`${s.ignored} values refused`] : s.problems
                    setCheck({ running: false, error: null, problems })
                }
            })
            .catch((e) => !cancelled && setCheck({ running: false, problems: [], error: e }))
        return () => {
            cancelled = true
        }
    }, [post])

    const send = async () => {
        setBusy(true)
        setError(null)
        try {
            onSent(await post(false))
        } catch (e) {
            setError(e)
            setBusy(false)
        }
    }

    const ready = !check.running && !check.error && check.problems.length === 0
    return (
        <Modal position="middle" onClose={busy ? undefined : onClose}>
            <ModalTitle>Send to DHIS2</ModalTitle>
            <ModalContent>
                <dl className={classes.facts}>
                    <dt>Data set</dt>
                    <dd>{dataSetName}</dd>
                    <dt>Period</dt>
                    <dd>{period.label}</dd>
                    <dt>New values</dt>
                    <dd>{rows.length - changes}</dd>
                    <dt>Values replaced</dt>
                    <dd>{changes}</dd>
                </dl>
                {changes > 0 && (
                    <NoticeBox warning title="Values already in DHIS2 will be replaced">
                        This includes any that were typed in by hand. Check the rows marked “Will change” first.
                    </NoticeBox>
                )}
                <div className={classes.spaced}>
                    {check.running && (
                        <>
                            <CircularLoader small />
                            <p>Checking the values with DHIS2…</p>
                        </>
                    )}
                    {check.error && (
                        <NoticeBox error title="DHIS2 could not check the values">
                            {check.error.message}
                        </NoticeBox>
                    )}
                    {check.problems.length > 0 && (
                        <NoticeBox error title="DHIS2 would refuse some values. Nothing was sent.">
                            <Problems list={check.problems} />
                        </NoticeBox>
                    )}
                    {ready && !error && <NoticeBox valid title="DHIS2 will accept all the values" />}
                    {error && (
                        <NoticeBox error title="Sending did not finish">
                            {error.message} Some values may have been saved. Close this and count again to see what is
                            still missing.
                        </NoticeBox>
                    )}
                </div>
            </ModalContent>
            <ModalActions>
                <ButtonStrip end>
                    <Button onClick={onClose} disabled={busy}>
                        {error ? 'Close' : 'Cancel'}
                    </Button>
                    <Button primary loading={busy} disabled={!ready || busy} onClick={send}>
                        Send to DHIS2
                    </Button>
                </ButtonStrip>
            </ModalActions>
        </Modal>
    )
}
