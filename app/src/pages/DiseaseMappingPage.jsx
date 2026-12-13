import { useDataEngine, useDataQuery } from '@dhis2/app-runtime'
import {
    Button,
    ButtonStrip,
    CenteredContent,
    CircularLoader,
    NoticeBox,
    SingleSelectField,
    SingleSelectOption,
} from '@dhis2/ui'
import { useEffect, useMemo, useState } from 'react'
import { readKey, writeKey } from '../api/datastore.js'
import classes from '../App.module.css'
import { RuleTable } from '../components/RuleTable.jsx'
import {
    NUMERIC_VALUE_TYPES,
    SUPPORTED_PERIOD_TYPES,
    blockingProblems,
    ruleStatuses,
    rulesChanged,
    suggestRules,
} from '../lib/diseases.js'
import { useSettings } from '../settings.jsx'

const DATA_SETS_QUERY = {
    dataSets: {
        resource: 'dataSets',
        params: { fields: 'id,displayName,periodType', order: 'displayName:asc', paging: false },
    },
}

const COMBO_FIELDS = 'id,displayName,categoryOptionCombos[id,displayName]'
const dataSetQuery = (id) => ({
    dataSet: {
        resource: `dataSets/${id}`,
        params: {
            fields: `id,displayName,periodType,dataSetElements[categoryCombo[${COMBO_FIELDS}],dataElement[id,displayName,valueType,categoryCombo[${COMBO_FIELDS}]]]`,
        },
    },
})

const byName = (a, b) => a.name.localeCompare(b.name)

/** Data elements of a data set, with the category options each one takes there. */
const toElements = (dataSet) =>
    (dataSet?.dataSetElements ?? [])
        .map(({ dataElement: de, categoryCombo }) => {
            // A data set can override a data element's category combination.
            const combo = categoryCombo ?? de.categoryCombo
            return {
                id: de.id,
                name: de.displayName,
                numeric: NUMERIC_VALUE_TYPES.has(de.valueType),
                cocs: (combo?.categoryOptionCombos ?? [])
                    .map((c) => ({ id: c.id, name: c.displayName }))
                    .sort(byName),
            }
        })
        .sort(byName)

const newRuleId = () => `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

const EMPTY_MAPPING = { dataSet: null, rules: [] }

export const DiseaseMappingPage = () => {
    const engine = useDataEngine()
    const { sormas } = useSettings()
    const dataSetsQuery = useDataQuery(DATA_SETS_QUERY)

    const [reloadKey, setReloadKey] = useState(0)
    const [base, setBase] = useState({ loading: true, error: null })
    const [saved, setSaved] = useState(EMPTY_MAPPING)
    const [dataSetId, setDataSetId] = useState('')
    const [rules, setRules] = useState([])
    const [editing, setEditing] = useState(null)
    const [dataSet, setDataSet] = useState({ loading: false, error: null, value: null })
    const [message, setMessage] = useState(null)
    const [saving, setSaving] = useState(false)

    // SORMAS diseases and the saved mapping.
    useEffect(() => {
        let cancelled = false
        setBase({ loading: true, error: null })
        Promise.all([sormas.diseases(), readKey(engine, 'diseaseMapping', EMPTY_MAPPING)])
            .then(([diseases, mapping]) => {
                if (cancelled) {
                    return
                }
                const savedMapping = { ...EMPTY_MAPPING, ...mapping }
                setBase({ loading: false, error: null, diseases: [...diseases].sort() })
                setSaved(savedMapping)
                setDataSetId(savedMapping.dataSet?.id ?? '')
                setRules(savedMapping.rules)
                setEditing(null)
            })
            .catch((error) => !cancelled && setBase({ loading: false, error }))
        return () => {
            cancelled = true
        }
    }, [engine, sormas, reloadKey])

    // Details of the chosen data set.
    useEffect(() => {
        if (!dataSetId) {
            setDataSet({ loading: false, error: null, value: null })
            return undefined
        }
        let cancelled = false
        setDataSet({ loading: true, error: null, value: null })
        engine
            .query(dataSetQuery(dataSetId))
            .then(({ dataSet: ds }) => !cancelled && setDataSet({ loading: false, error: null, value: ds }))
            .catch((error) => !cancelled && setDataSet({ loading: false, error, value: null }))
        return () => {
            cancelled = true
        }
    }, [engine, dataSetId])

    const allElements = useMemo(() => toElements(dataSet.value), [dataSet.value])
    const elements = useMemo(() => allElements.filter((e) => e.numeric), [allElements])
    const diseases = base.diseases ?? []
    const activeDiseases = useMemo(() => new Set(diseases), [diseases])

    const statuses = useMemo(
        () => ruleStatuses({ rules, elements, activeDiseases, savedRules: saved.rules }),
        [rules, elements, activeDiseases, saved.rules]
    )
    const problems = blockingProblems(statuses)
    // Only judged once the data set has loaded, or every rule would look wrong meanwhile.
    const unfitting = dataSet.value ? rules.filter((r) => statuses[r.id]?.kind === 'invalid').length : 0
    const unsaved = (dataSetId || null) !== (saved.dataSet?.id ?? null) || rulesChanged(rules, saved.rules)

    // Warn before leaving the page with unsaved rules.
    useEffect(() => {
        if (!unsaved) {
            return undefined
        }
        const warn = (e) => {
            e.preventDefault()
            e.returnValue = ''
        }
        window.addEventListener('beforeunload', warn)
        return () => window.removeEventListener('beforeunload', warn)
    }, [unsaved])

    const periodType = dataSet.value?.periodType
    const periodSupported = !periodType || SUPPORTED_PERIOD_TYPES.has(periodType)

    // --- rule editing ---------------------------------------------------------
    const addRule = () => {
        const rule = { id: newRuleId(), disease: '', measure: 'cases', dataElement: '', categoryOptionCombo: '', isNew: true }
        setRules((rs) => [...rs, rule])
        setEditing(rule)
        setMessage(null)
    }
    const finishEdit = () => {
        const { isNew, ...rule } = editing
        setRules((rs) => rs.map((r) => (r.id === rule.id ? rule : r)))
        setEditing(null)
    }
    const cancelEdit = () => {
        if (editing?.isNew) {
            setRules((rs) => rs.filter((r) => r.id !== editing.id))
        }
        setEditing(null)
    }
    const removeRule = (id) => setRules((rs) => rs.filter((r) => r.id !== id))
    const removeUnfitting = () => setRules((rs) => rs.filter((r) => statuses[r.id]?.kind !== 'invalid'))

    const suggest = () => {
        const found = suggestRules({ elements, diseases, rules, newId: newRuleId })
        setRules((rs) => [...rs, ...found])
        setMessage(
            found.length
                ? {
                      kind: 'valid',
                      title: `${found.length} rules suggested`,
                      text: 'They are matched on names only: check each disease and count, then save.',
                  }
                : {
                      kind: 'warning',
                      title: 'No rules could be suggested',
                      text: 'No data element in this data set names a SORMAS disease, or those values already have rules. Add rules by hand instead.',
                  }
        )
    }

    const discard = () => {
        setDataSetId(saved.dataSet?.id ?? '')
        setRules(saved.rules)
        setEditing(null)
        setMessage(null)
    }

    const save = async () => {
        setSaving(true)
        setMessage(null)
        const record = {
            dataSet: dataSet.value
                ? { id: dataSet.value.id, name: dataSet.value.displayName, periodType: dataSet.value.periodType }
                : null,
            rules: rules.map(({ id, disease, measure, dataElement, categoryOptionCombo }) => ({
                id,
                disease,
                measure,
                dataElement,
                categoryOptionCombo,
            })),
            updatedAt: new Date().toISOString(),
        }
        try {
            await writeKey(engine, 'diseaseMapping', record)
            setSaved(record)
            setMessage({ kind: 'valid', title: 'Disease mapping saved in DHIS2', text: `${record.rules.length} rules.` })
        } catch (error) {
            setMessage({ kind: 'error', title: 'Could not save the disease mapping', text: error.message })
        } finally {
            setSaving(false)
        }
    }

    // --- render ---------------------------------------------------------------
    if (base.loading) {
        return (
            <CenteredContent>
                <CircularLoader />
            </CenteredContent>
        )
    }
    if (base.error) {
        return (
            <NoticeBox error title="Could not load SORMAS diseases">
                {base.error.message}{' '}
                <Button small onClick={() => setReloadKey((k) => k + 1)}>
                    Try again
                </Button>
            </NoticeBox>
        )
    }

    const dataSets = dataSetsQuery.data?.dataSets?.dataSets ?? []

    return (
        <>
            <section className={classes.card}>
                <h2>Which DHIS2 data set receives the counts?</h2>
                <div className={classes.toolbar}>
                    <div className={classes.dataSetSelect}>
                        <SingleSelectField
                            dense
                            filterable
                            label="Data set"
                            placeholder="Choose a data set"
                            loading={dataSetsQuery.loading}
                            disabled={Boolean(editing)}
                            selected={dataSets.some((d) => d.id === dataSetId) ? dataSetId : ''}
                            onChange={({ selected }) => {
                                setDataSetId(selected)
                                setMessage(null)
                            }}
                        >
                            {dataSets.map((d) => (
                                <SingleSelectOption key={d.id} value={d.id} label={`${d.displayName} (${d.periodType})`} />
                            ))}
                        </SingleSelectField>
                    </div>
                </div>
                {dataSetsQuery.error && (
                    <NoticeBox error title="Could not list DHIS2 data sets">{dataSetsQuery.error.message}</NoticeBox>
                )}
                {dataSet.error && (
                    <NoticeBox error title="Could not read the data set">{dataSet.error.message}</NoticeBox>
                )}
                {dataSet.value && !periodSupported && (
                    <NoticeBox warning title={`This data set is ${periodType}`}>
                        Case counts can be sent for weekly or monthly data sets. You can prepare rules here, but
                        sending will not be possible for this data set.
                    </NoticeBox>
                )}
                {dataSet.value && elements.length === 0 && (
                    <NoticeBox warning title="No number fields in this data set" className={classes.spaced}>
                        Case counts need data elements that hold numbers.{' '}
                        {allElements.length > 0 && `This data set has ${allElements.length} data elements, none of them numeric.`}
                    </NoticeBox>
                )}
                <p className={classes.muted}>
                    Each rule fills one DHIS2 value: a SORMAS disease and what to count in it, for example confirmed
                    cases or deaths, go to a data element and category option. Counts are made per linked district
                    and period. Splits by age or sex are not available yet.
                </p>
            </section>

            {dataSet.loading && (
                <CenteredContent>
                    <CircularLoader />
                </CenteredContent>
            )}

            {(dataSet.value || rules.length > 0) && (
                <section className={classes.card}>
                    <h2>Rules</h2>
                    <p className={classes.muted}>
                        {rules.length} rules · {diseases.length} diseases active in SORMAS · {elements.length} numeric
                        data elements in the data set
                    </p>
                    <div className={classes.toolbar}>
                        <div className={classes.grow} />
                        <ButtonStrip>
                            <Button onClick={suggest} disabled={!elements.length || Boolean(editing)}>
                                Suggest rules
                            </Button>
                            <Button onClick={addRule} disabled={!elements.length || Boolean(editing)}>
                                Add rule
                            </Button>
                            {unfitting > 0 && (
                                <Button destructive secondary onClick={removeUnfitting} disabled={Boolean(editing)}>
                                    Remove {unfitting} rules that don’t fit this data set
                                </Button>
                            )}
                            <Button onClick={discard} disabled={!unsaved || saving}>
                                Discard changes
                            </Button>
                            <Button
                                primary
                                onClick={save}
                                loading={saving}
                                disabled={!unsaved || Boolean(editing) || problems > 0}
                                title={problems ? 'Fix the incomplete or duplicate rules first' : undefined}
                            >
                                Save mapping
                            </Button>
                        </ButtonStrip>
                    </div>

                    {message && (
                        <NoticeBox
                            title={message.title}
                            valid={message.kind === 'valid'}
                            warning={message.kind === 'warning'}
                            error={message.kind === 'error'}
                        >
                            {message.text}
                        </NoticeBox>
                    )}

                    <div className={classes.spaced}>
                        <RuleTable
                            rules={rules}
                            statuses={statuses}
                            diseases={diseases}
                            elements={elements}
                            editing={editing}
                            onEdit={(rule) => setEditing({ ...rule })}
                            onEditChange={setEditing}
                            onEditDone={finishEdit}
                            onEditCancel={cancelEdit}
                            onRemove={removeRule}
                        />
                    </div>
                </section>
            )}
        </>
    )
}
