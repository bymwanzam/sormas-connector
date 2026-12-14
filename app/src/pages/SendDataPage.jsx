import { useDataEngine } from '@dhis2/app-runtime'
import {
    Button,
    CenteredContent,
    CheckboxField,
    CircularLoader,
    NoticeBox,
    SingleSelectField,
    SingleSelectOption,
} from '@dhis2/ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { readKey } from '../api/datastore.js'
import classes from '../App.module.css'
import { PreviewTable } from '../components/PreviewTable.jsx'
import { SendModal } from '../components/SendModal.jsx'
import { buildValues, compareValues, endedPeriods, readImportSummary, rowsToSend, toPayload } from '../lib/counts.js'
import { readDataValues } from '../lib/dataValues.js'
import { SUPPORTED_PERIOD_TYPES, diseaseLabel, ruleStatuses } from '../lib/diseases.js'
import { useSettings } from '../settings.jsx'

const COMBO = 'id,displayName,categoryOptionCombos[id,displayName]'
const dataSetQuery = (id) => ({
    dataSet: {
        resource: `dataSets/${id}`,
        params: {
            fields: `id,displayName,periodType,categoryCombo[isDefault],organisationUnits[id],dataSetElements[categoryCombo[${COMBO}],dataElement[id,displayName,categoryCombo[${COMBO}]]]`,
        },
    },
})

const UNITS_PER_REQUEST = 50

/** Runs `read` for a batch of units at a time, to keep web addresses short. */
const inBatches = async (units, read) => {
    const found = []
    for (let i = 0; i < units.length; i += UNITS_PER_REQUEST) {
        found.push(...(await read(units.slice(i, i + UNITS_PER_REQUEST))))
    }
    return found
}

const readUnits = (engine, units) =>
    inBatches(units, async (batch) => {
        const { list } = await engine.query({
            list: {
                resource: 'organisationUnits',
                params: { filter: [`id:in:[${batch.join(',')}]`], fields: 'id,displayName', paging: false },
            },
        })
        return list.organisationUnits
    })

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** Everything set up on the other tabs, checked. `problem` says what is missing. */
const loadSetup = async (engine, sormas) => {
    const [mapping, places] = await Promise.all([
        readKey(engine, 'diseaseMapping', null),
        readKey(engine, 'orgUnitMapping', null),
    ])
    const links = Object.fromEntries(Object.entries(places?.districts ?? {}).filter(([, id]) => id))
    if (!Object.keys(links).length) {
        return { problem: 'No districts are linked yet. Link them on the Place mapping tab and save.' }
    }
    if (!mapping?.dataSet?.id || !mapping.rules?.length) {
        return { problem: 'Choose a data set and add rules on the Disease mapping tab, then save.' }
    }
    const [{ dataSet }, districts, units] = await Promise.all([
        engine.query(dataSetQuery(mapping.dataSet.id)),
        sormas.districts(),
        readUnits(engine, [...new Set(Object.values(links))]),
    ])
    if (!SUPPORTED_PERIOD_TYPES.has(dataSet.periodType)) {
        return { problem: `The data set is ${dataSet.periodType}. Only weekly and monthly data sets can be filled.` }
    }
    if (dataSet.categoryCombo?.isDefault === false) {
        return { problem: 'The data set has an extra category on the whole form, which this app cannot fill yet.' }
    }
    const elements = (dataSet.dataSetElements ?? []).map(({ dataElement: de, categoryCombo }) => ({
        id: de.id,
        name: de.displayName,
        cocs: ((categoryCombo ?? de.categoryCombo)?.categoryOptionCombos ?? []).map((c) => ({
            id: c.id,
            name: c.displayName,
        })),
    }))
    // A disease switched off in SORMAS can still have cases in past weeks, so that is not a fault here.
    const statuses = ruleStatuses({
        rules: mapping.rules,
        elements,
        activeDiseases: new Set(mapping.rules.map((r) => r.disease)),
        savedRules: mapping.rules,
    })
    const broken = mapping.rules.filter((r) => statuses[r.id].kind !== 'ok').length
    if (broken) {
        return {
            problem: `Rules that do not fit the data set any more: ${broken}. Fix them on the Disease mapping tab and save.`,
        }
    }
    return {
        dataSet,
        rules: mapping.rules,
        links,
        assigned: new Set((dataSet.organisationUnits ?? []).map((o) => o.id)),
        elementsById: new Map(elements.map((e) => [e.id, e])),
        unitNames: new Map(units.map((u) => [u.id, u.displayName])),
        districtNames: new Map((districts ?? []).map((d) => [d.uuid, d.name])),
    }
}

/** Cases in SORMAS that have nowhere to go in DHIS2. */
const NotSent = ({ counted, setup }) => {
    const { unlinked, unassigned, noRule } = counted
    if (!unlinked.length && !unassigned.length && !noRule.length) {
        return null
    }
    const list = (items, name) => items.map((i) => `${name(i)} (${i.count})`).join(', ')
    const districtName = ({ district }) =>
        district ? setup.districtNames.get(district) ?? district : 'no district in SORMAS'
    return (
        <NoticeBox warning title="Some SORMAS cases will not be sent">
            {unlinked.length > 0 && (
                <p>District not linked: {list(unlinked, districtName)}. Link it on the Place mapping tab.</p>
            )}
            {unassigned.length > 0 && (
                <p>
                    The data set is not assigned to:{' '}
                    {list(unassigned, (i) => setup.unitNames.get(i.orgUnit) ?? i.orgUnit)}. A DHIS2 administrator can
                    assign it.
                </p>
            )}
            {noRule.length > 0 && <p>No rule for: {list(noRule, (i) => (i.disease ? diseaseLabel(i.disease) : 'other diseases'))}.</p>}
        </NoticeBox>
    )
}

export const SendDataPage = ({ active }) => {
    const engine = useDataEngine()
    const { sormas, dhis2BaseUrl } = useSettings()
    const [reloadKey, setReloadKey] = useState(0)
    const [setup, setSetup] = useState({ loading: true })
    const [periodId, setPeriodId] = useState('')
    const [preview, setPreview] = useState({ loading: false })
    const [includeZeros, setIncludeZeros] = useState(false)
    const [showAll, setShowAll] = useState(false)
    const [sending, setSending] = useState(false)
    const [sent, setSent] = useState(null)

    // Read the saved mappings again each time the tab is opened: they may have just changed.
    useEffect(() => {
        if (!active) {
            return undefined
        }
        let cancelled = false
        setSetup({ loading: true })
        setPreview({ loading: false })
        setSent(null)
        loadSetup(engine, sormas)
            .then((value) => !cancelled && setSetup({ loading: false, ...value }))
            .catch((error) => !cancelled && setSetup({ loading: false, error }))
        return () => {
            cancelled = true
        }
    }, [active, engine, sormas, reloadKey])

    const periodType = setup.dataSet?.periodType
    const weekly = periodType === 'Weekly'
    const periods = useMemo(() => endedPeriods(periodType, new Date(), weekly ? 53 : 24), [periodType, weekly])
    const period = periods.find((p) => p.id === periodId) ?? periods[0]

    const load = async () => {
        setPreview({ loading: true })
        try {
            const found = await sormas.caseCounts(period.from, period.to, setup.rules)
            const counted = { ...found, ...buildValues({ ...setup, counts: found.counts }) }
            const units = [...new Set(counted.values.map((v) => v.orgUnit))]
            const existing = await readDataValues({
                baseUrl: dhis2BaseUrl,
                dataSet: setup.dataSet.id,
                period: period.id,
                units,
            })
            const rows = compareValues(counted.values, existing)
            const unitName = (r) => setup.unitNames.get(r.orgUnit) ?? ''
            rows.sort((a, b) => unitName(a).localeCompare(unitName(b)))
            setPreview({ loading: false, period, counted, rows })
        } catch (error) {
            setPreview({ loading: false, error })
        }
    }

    const { rows } = preview
    const outgoing = useMemo(() => (rows ? rowsToSend(rows, includeZeros) : []), [rows, includeZeros])
    const howMany = (status) => rows.filter((r) => r.status === status).length

    const names = useMemo(
        () => ({
            unit: (id) => setup.unitNames?.get(id) ?? id,
            element: (id) => setup.elementsById?.get(id)?.name ?? id,
            category: (de, coc) => {
                const name = setup.elementsById?.get(de)?.cocs.find((c) => c.id === coc)?.name
                return !name || name === 'default' ? '–' : name
            },
        }),
        [setup]
    )

    const previewPeriodId = preview.period?.id
    const dataSetId = setup.dataSet?.id
    const post = useCallback(
        async (dryRun) => {
            let answer
            try {
                answer = await engine.mutate({
                    resource: 'dataValueSets',
                    type: 'create',
                    params: { dryRun, importStrategy: 'CREATE_AND_UPDATE' },
                    data: toPayload(outgoing, dataSetId, previewPeriodId),
                })
            } catch (error) {
                // DHIS2 answers with an error when it refuses any value; the summary is inside.
                answer = error.details
                if (!readImportSummary(answer)) {
                    throw error
                }
            }
            const summary = readImportSummary(answer)
            if (!summary) {
                throw new Error('DHIS2 gave an answer this app cannot read.')
            }
            return summary
        },
        [engine, outgoing, dataSetId, previewPeriodId]
    )

    const onSent = (summary) => {
        setSending(false)
        setSent(summary)
        load() // reads DHIS2 again, which shows what was really saved
    }

    if (setup.loading) {
        return (
            <CenteredContent>
                <CircularLoader />
            </CenteredContent>
        )
    }
    if (setup.error || setup.problem) {
        return (
            <NoticeBox
                error={Boolean(setup.error)}
                warning={Boolean(setup.problem)}
                title={setup.error ? 'Could not prepare sending' : 'Not ready to send yet'}
            >
                {setup.problem ?? setup.error.message}{' '}
                <Button small onClick={() => setReloadKey((k) => k + 1)}>
                    Try again
                </Button>
            </NoticeBox>
        )
    }

    const refused = Boolean(sent && (sent.ignored || sent.problems.length))
    return (
        <>
            <section className={classes.card}>
                <h2>Which {weekly ? 'week' : 'month'}?</h2>
                <p className={classes.muted}>
                    Totals go to the data set <strong>{setup.dataSet.displayName}</strong>, for{' '}
                    {plural(setup.unitNames.size, 'linked district', 'linked districts')}. Names and case details are
                    never sent.
                </p>
                <div className={classes.toolbar}>
                    <div className={classes.dataSetSelect}>
                        <SingleSelectField
                            dense
                            label={weekly ? 'Week' : 'Month'}
                            selected={period.id}
                            disabled={preview.loading}
                            onChange={({ selected }) => {
                                setPeriodId(selected)
                                setPreview({ loading: false })
                                setSent(null)
                            }}
                        >
                            {periods.map((p) => (
                                <SingleSelectOption key={p.id} value={p.id} label={p.label} />
                            ))}
                        </SingleSelectField>
                    </div>
                    <Button
                        primary={!rows}
                        loading={preview.loading}
                        onClick={() => {
                            setSent(null)
                            load()
                        }}
                    >
                        {rows ? 'Count again' : 'Count cases'}
                    </Button>
                </div>
                <p className={classes.muted}>
                    A case counts in the {weekly ? 'week' : 'month'} its symptoms began, or the{' '}
                    {weekly ? 'week' : 'month'} it was reported if no onset date is recorded. A death counts with its
                    case, not on the date of death. Each case belongs to the district responsible for it in SORMAS.
                    {weekly &&
                        ' Go by the dates: in some years SORMAS and DHIS2 give the same week different numbers.'}
                </p>
            </section>

            {preview.error && (
                <NoticeBox error title="Could not load the counts">
                    {preview.error.message}
                </NoticeBox>
            )}
            {sent && (
                <NoticeBox
                    valid={!refused}
                    warning={refused}
                    title={refused ? 'DHIS2 did not accept every value' : 'Sent to DHIS2'}
                >
                    {sent.imported} added, {sent.updated} updated, {sent.ignored} refused. {sent.problems.join(' ')}
                </NoticeBox>
            )}
            {preview.loading && (
                <CenteredContent>
                    <CircularLoader />
                    <p className={classes.muted}>Counting cases in SORMAS. With many cases this can take a few minutes.</p>
                </CenteredContent>
            )}

            {rows && (
                <section className={`${classes.card} ${classes.spaced}`}>
                    <h2>{preview.period.label}</h2>
                    <p className={classes.muted}>
                        {plural(preview.counted.totalCases, 'case', 'cases')} in SORMAS · {howMany('new')} new values ·{' '}
                        {howMany('change')} to change · {howMany('same')} already in DHIS2
                    </p>
                    <NotSent counted={preview.counted} setup={setup} />
                    <div className={classes.toolbar}>
                        <CheckboxField
                            label={`Also send 0 where there are no cases (${plural(howMany('zero'), 'value', 'values')})`}
                            checked={includeZeros}
                            onChange={({ checked }) => setIncludeZeros(checked)}
                        />
                        <CheckboxField
                            label="Show every value"
                            checked={showAll}
                            onChange={({ checked }) => setShowAll(checked)}
                        />
                        <div className={classes.grow} />
                        <Button primary disabled={!outgoing.length} onClick={() => setSending(true)}>
                            {outgoing.length ? `Send ${plural(outgoing.length, 'value', 'values')}` : 'Nothing to send'}
                        </Button>
                    </div>
                    <PreviewTable rows={showAll ? rows : outgoing} names={names} />
                </section>
            )}

            {sending && (
                <SendModal
                    rows={outgoing}
                    period={preview.period}
                    dataSetName={setup.dataSet.displayName}
                    post={post}
                    onSent={onSent}
                    onClose={() => setSending(false)}
                />
            )}
        </>
    )
}
