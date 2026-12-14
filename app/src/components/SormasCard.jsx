import { Button, ButtonStrip, InputField, NoticeBox } from '@dhis2/ui'
import { useState } from 'react'
import { createRouteAdmin, createRouteRunner } from '../api/routes.js'
import { createGatewayClient, createRouteClient, resolveSormasBase } from '../api/sormas.js'
import classes from '../App.module.css'
import { useSettings } from '../settings.jsx'

const countActive = (list) => (Array.isArray(list) ? list.filter((x) => !x.archived).length : 0)

const NO_TEST = { running: false, result: null, error: null }

/** Asks SORMAS for its version and places, which shows that the link works from end to end. */
const useConnectionTest = () => {
    const [test, setTest] = useState(NO_TEST)
    const run = async (client) => {
        setTest({ ...NO_TEST, running: true })
        try {
            const [version, regions, districts] = await Promise.all([
                client.version(),
                client.regions(),
                client.districts(),
            ])
            setTest({
                ...NO_TEST,
                result: {
                    version: String(version),
                    regions: countActive(regions),
                    districts: countActive(districts),
                },
            })
        } catch (error) {
            setTest({ ...NO_TEST, error })
        }
    }
    return { ...test, run, clear: () => setTest(NO_TEST) }
}

const TestResult = ({ test }) => (
    <>
        {test.error && (
            <NoticeBox error title="SORMAS connection failed" className={classes.spaced}>
                {test.error.message}
            </NoticeBox>
        )}
        {test.result && (
            <NoticeBox valid title="Connected to SORMAS" className={classes.spaced}>
                SORMAS {test.result.version}, with {test.result.regions} regions and {test.result.districts} districts.
            </NoticeBox>
        )}
    </>
)

const ConnectForm = ({ connection, busy, onConnect, onCancel }) => {
    const [address, setAddress] = useState(connection?.address.replace(/\/sormas-rest$/, '') ?? '')
    const [username, setUsername] = useState(connection?.username ?? '')
    const [password, setPassword] = useState('')
    return (
        <form
            onSubmit={(event) => {
                event.preventDefault()
                onConnect({ address, username, password })
            }}
        >
            <InputField
                label="SORMAS address"
                placeholder="https://sormas.example.org"
                helpText="The address people use to open SORMAS. The DHIS2 server must be able to reach it."
                value={address}
                disabled={busy}
                onChange={({ value }) => setAddress(value ?? '')}
            />
            <InputField
                className={classes.spaced}
                label="SORMAS username"
                helpText="Best an account made only for this app, with the role National Observer."
                value={username}
                disabled={busy}
                onChange={({ value }) => setUsername(value ?? '')}
            />
            <InputField
                className={classes.spaced}
                type="password"
                autoComplete="new-password"
                label="SORMAS password"
                helpText="DHIS2 keeps it encrypted and never shows it again, not even to this app."
                value={password}
                disabled={busy}
                onChange={({ value }) => setPassword(value ?? '')}
            />
            <ButtonStrip className={classes.spaced}>
                <Button primary type="submit" loading={busy} disabled={busy || !address || !username || !password}>
                    Connect
                </Button>
                {onCancel && (
                    <Button disabled={busy} onClick={onCancel}>
                        Cancel
                    </Button>
                )}
            </ButtonStrip>
        </form>
    )
}

/** The normal way: DHIS2 itself calls SORMAS. Set up here, nothing to install. */
const RouteCard = ({ onSwitch }) => {
    const { settings, save, dhis2BaseUrl } = useSettings()
    const { connection } = settings
    const [editing, setEditing] = useState(false)
    const [removing, setRemoving] = useState(false)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const test = useConnectionTest()

    const runTest = () => test.run(createRouteClient(createRouteRunner({ baseUrl: dhis2BaseUrl })))

    const attempt = async (work) => {
        setBusy(true)
        setError(null)
        test.clear()
        try {
            await work(createRouteAdmin({ baseUrl: dhis2BaseUrl }))
        } catch (e) {
            setError(e)
        } finally {
            setBusy(false)
        }
    }
    const connect = (typed) =>
        attempt(async (admin) => {
            await save({ via: 'route', connection: await admin.connect(typed) })
            setEditing(false)
            await runTest()
        })
    const disconnect = () =>
        attempt(async (admin) => {
            await admin.disconnect()
            await save({ connection: null })
            setRemoving(false)
        })

    return (
        <section className={classes.card}>
            <h2>SORMAS</h2>
            {editing || !connection ? (
                <ConnectForm
                    connection={connection}
                    busy={busy}
                    onConnect={connect}
                    onCancel={
                        connection &&
                        (() => {
                            setEditing(false)
                            setError(null)
                        })
                    }
                />
            ) : (
                <>
                    <dl className={classes.facts}>
                        <dt>Address</dt>
                        <dd className={classes.mono}>{connection.address}</dd>
                        <dt>Account</dt>
                        <dd>{connection.username}</dd>
                    </dl>
                    <ButtonStrip>
                        <Button primary onClick={runTest} loading={test.running} disabled={busy}>
                            Test connection
                        </Button>
                        <Button
                            disabled={busy || test.running}
                            onClick={() => {
                                setEditing(true)
                                setRemoving(false)
                                setError(null)
                                test.clear()
                            }}
                        >
                            Change
                        </Button>
                        <Button disabled={busy || test.running} onClick={() => setRemoving(true)}>
                            Disconnect
                        </Button>
                    </ButtonStrip>
                </>
            )}
            {removing && (
                <NoticeBox warning title="Disconnect from SORMAS?" className={classes.spaced}>
                    <p>
                        This removes the SORMAS address and login from DHIS2, for everyone using this app. Your mappings
                        stay, and so do the values already sent.
                    </p>
                    <ButtonStrip>
                        <Button small destructive loading={busy} onClick={disconnect}>
                            Yes, disconnect
                        </Button>
                        <Button small disabled={busy} onClick={() => setRemoving(false)}>
                            Cancel
                        </Button>
                    </ButtonStrip>
                </NoticeBox>
            )}
            {error && (
                <NoticeBox error title={removing ? 'Could not disconnect' : 'Not connected'} className={classes.spaced}>
                    {error.message}
                </NoticeBox>
            )}
            <TestResult test={test} />
            {!connection && (
                <p className={classes.muted}>
                    Does this server already run the SORMAS Connector service?{' '}
                    <Button small secondary disabled={busy} onClick={onSwitch}>
                        Use the service instead
                    </Button>
                </p>
            )}
        </section>
    )
}

/** The other way: a service installed on the DHIS2 server (deploy-dhis2-server). */
const GatewayCard = ({ onSwitch }) => {
    const { settings, save, defaultSormasBase, dhis2BaseUrl } = useSettings()
    const [url, setUrl] = useState(settings.sormasUrl)
    const [saving, setSaving] = useState(false)
    const [saveError, setSaveError] = useState(null)
    const test = useConnectionTest()

    const onSave = async () => {
        setSaving(true)
        setSaveError(null)
        try {
            await save({ sormasUrl: url.trim() })
        } catch (error) {
            setSaveError(error)
        } finally {
            setSaving(false)
        }
    }

    return (
        <section className={classes.card}>
            <h2>SORMAS, through the service on the DHIS2 server</h2>
            <InputField
                label="SORMAS REST address"
                placeholder={defaultSormasBase}
                helpText={`Leave empty to use the service on this DHIS2 server (${defaultSormasBase}). The service holds the SORMAS login; this app never sees it.`}
                value={url}
                onChange={({ value }) => setUrl(value ?? '')}
            />
            <ButtonStrip className={classes.spaced}>
                {/* Tests what is typed, saved or not. */}
                <Button
                    primary
                    onClick={() => test.run(createGatewayClient(resolveSormasBase(url, dhis2BaseUrl)))}
                    loading={test.running}
                >
                    Test connection
                </Button>
                <Button onClick={onSave} disabled={url.trim() === (settings.sormasUrl || '')} loading={saving}>
                    Save address
                </Button>
                <Button onClick={onSwitch}>Connect without the service</Button>
            </ButtonStrip>
            {saveError && (
                <NoticeBox error title="Could not save" className={classes.spaced}>
                    {saveError.message}
                </NoticeBox>
            )}
            <TestResult test={test} />
        </section>
    )
}

export const SormasCard = () => {
    const { settings, save } = useSettings()
    const [error, setError] = useState(null)
    const use = (via) => save({ via }).then(() => setError(null), setError)
    return (
        <>
            {settings.via === 'gateway' ? (
                <GatewayCard onSwitch={() => use('route')} />
            ) : (
                <RouteCard onSwitch={() => use('gateway')} />
            )}
            {error && (
                <NoticeBox error title="Could not save">
                    {error.message}
                </NoticeBox>
            )}
        </>
    )
}
