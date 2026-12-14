import { useDataQuery } from '@dhis2/app-runtime'
import { CircularLoader, NoticeBox } from '@dhis2/ui'
import classes from '../App.module.css'
import { SormasCard } from '../components/SormasCard.jsx'

const DHIS2_QUERY = {
    info: { resource: 'system/info' },
    me: { resource: 'me', params: { fields: 'name,username' } },
}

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
