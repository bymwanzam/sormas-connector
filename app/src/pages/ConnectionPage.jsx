import { useDataQuery } from '@dhis2/app-runtime'
import { Button, ButtonStrip, CircularLoader, InputField, NoticeBox } from '@dhis2/ui'
import { useState } from 'react'
import { createSormasClient, resolveSormasBase } from '../api/sormas.js'
import classes from '../App.module.css'
import { useSettings } from '../settings.jsx'

const DHIS2_QUERY = {
    info: { resource: 'system/info' },
    me: { resource: 'me', params: { fields: 'name,username' } },
}

const countActive = (list) => (Array.isArray(list) ? list.filter((x) => !x.archived).length : 0)

const Dhis2Card = () => {
    const { loading, error, data } = useDataQuery(DHIS2_QUERY)
    return (
        <section className={classes.card}>
            <h2>DHIS2</h2>
            {loading && <CircularLoader small />}
            {error && <NoticeBox error title="Could not read DHIS2 details">{error.message}</NoticeBox>}
            {data && (
                <dl className={classes.facts}>
                    <dt>Server</dt>
                    <dd className={classes.mono}>{data.info.contextPath}</dd>
                    <dt>Version</dt>
                    <dd>{data.info.version}</dd>
                    <dt>Logged in as</dt>
                    <dd>
                        {data.me.name} ({data.me.username})
                    </dd>
                </dl>
            )}
        </section>
    )
}

const SormasCard = () => {
    const { settings, save, defaultSormasBase, dhis2BaseUrl } = useSettings()
    const [url, setUrl] = useState(settings.sormasUrl)
    const [saving, setSaving] = useState(false)
    const [saveError, setSaveError] = useState(null)
    const [test, setTest] = useState({ running: false, result: null, error: null })

    const dirty = url.trim() !== (settings.sormasUrl || '')

    const runTest = async () => {
        setTest({ running: true, result: null, error: null })
        try {
            // Tests what is typed, saved or not.
            const client = createSormasClient(resolveSormasBase(url, dhis2BaseUrl))
            const [version, regions, districts] = await Promise.all([
                client.version(),
                client.regions(),
                client.districts(),
            ])
            setTest({
                running: false,
                error: null,
                result: {
                    address: client.baseUrl,
                    version: typeof version === 'string' ? version : JSON.stringify(version),
                    regions: countActive(regions),
                    districts: countActive(districts),
                },
            })
        } catch (error) {
            setTest({ running: false, result: null, error })
        }
    }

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
            <h2>SORMAS</h2>
            <InputField
                label="SORMAS REST address"
                placeholder={defaultSormasBase}
                helpText={`Leave empty to use the gateway on this DHIS2 server (${defaultSormasBase}). The gateway holds the SORMAS login; this app never sees it.`}
                value={url}
                onChange={({ value }) => setUrl(value)}
            />
            <ButtonStrip className={classes.spaced}>
                <Button primary onClick={runTest} loading={test.running}>
                    Test connection
                </Button>
                <Button onClick={onSave} disabled={!dirty} loading={saving}>
                    Save address
                </Button>
            </ButtonStrip>

            {saveError && (
                <NoticeBox error title="Could not save" className={classes.spaced}>
                    {saveError.message}
                </NoticeBox>
            )}
            {test.error && (
                <NoticeBox error title="SORMAS connection failed" className={classes.spaced}>
                    {test.error.message}
                </NoticeBox>
            )}
            {test.result && (
                <NoticeBox valid title="Connected to SORMAS" className={classes.spaced}>
                    <dl className={classes.facts}>
                        <dt>Address</dt>
                        <dd className={classes.mono}>{test.result.address}</dd>
                        <dt>SORMAS version</dt>
                        <dd>{test.result.version}</dd>
                        <dt>Places</dt>
                        <dd>
                            {test.result.regions} regions, {test.result.districts} districts
                        </dd>
                    </dl>
                </NoticeBox>
            )}
        </section>
    )
}

export const ConnectionPage = () => (
    <>
        <Dhis2Card />
        <SormasCard />
        <p className={classes.muted}>
            Next step: open <strong>Place mapping</strong> to link SORMAS regions and districts to DHIS2 organisation
            units. Case counts can only be sent to DHIS2 for places that are linked.
        </p>
    </>
)
