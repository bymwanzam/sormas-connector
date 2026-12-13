import { useDataEngine, useDataQuery } from '@dhis2/app-runtime'
import {
    Button,
    ButtonStrip,
    CenteredContent,
    CheckboxField,
    CircularLoader,
    InputField,
    NoticeBox,
    SingleSelectField,
    SingleSelectOption,
    Tab,
    TabBar,
} from '@dhis2/ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { readKey, writeKey } from '../api/datastore.js'
import { summarisePushResult } from '../api/sormas.js'
import classes from '../App.module.css'
import { MappingTable } from '../components/MappingTable.jsx'
import { WriteToSormasModal } from '../components/WriteToSormasModal.jsx'
import { buildRows, hasUnsavedChanges, initialDraft, pendingSormasWrites } from '../lib/mappingStatus.js'
import { suggestMatches } from '../lib/matching.js'
import { useSettings } from '../settings.jsx'

const LEVELS = [
    { key: 'regions', label: 'Regions', plural: 'regions', settingKey: 'regionLevel' },
    { key: 'districts', label: 'Districts', plural: 'districts', settingKey: 'districtLevel' },
]
const EMPTY = { regions: {}, districts: {} }

// filledOrganisationUnitLevels also lists levels that have no name in DHIS2
// (as "Level 1", "Level 2", ...), which organisationUnitLevels leaves out.
const LEVELS_QUERY = {
    levels: { resource: 'filledOrganisationUnitLevels' },
}

const unitsAt = (level) => ({
    resource: 'organisationUnits',
    params: { level, fields: 'id,displayName,code,path,parent[id,displayName]', paging: false },
})

const byName = (a, b) => a.name.localeCompare(b.name)

const toUnits = (response) =>
    (response?.organisationUnits ?? [])
        .map((u) => ({
            id: u.id,
            name: u.displayName,
            code: u.code,
            path: u.path,
            label: u.parent ? `${u.displayName} (${u.parent.displayName})` : u.displayName,
        }))
        .sort(byName)

const toItems = (dtos, withParent) =>
    (Array.isArray(dtos) ? dtos : [])
        .filter((d) => !d.archived)
        .map((d) => ({
            uuid: d.uuid,
            name: d.name,
            externalID: d.externalID || '',
            parentUuid: withParent ? d.region?.uuid ?? null : null,
            parentName: withParent ? d.region?.caption ?? null : null,
            raw: d,
        }))
        .sort(byName)

/** Drops cleared choices, so the saved mapping only holds real links. */
const clean = (map) => Object.fromEntries(Object.entries(map).filter(([, id]) => id))

export const PlaceMappingPage = () => {
    const engine = useDataEngine()
    const { settings, save, sormas } = useSettings()
    const levelsQuery = useDataQuery(LEVELS_QUERY)

    const [level, setLevel] = useState('regions')
    const [reloadKey, setReloadKey] = useState(0)
    const [data, setData] = useState({ loading: true, error: null })
    const [draft, setDraft] = useState(EMPTY)
    const [sources, setSources] = useState(EMPTY)
    const [editing, setEditing] = useState(null)
    const [search, setSearch] = useState('')
    const [onlyAttention, setOnlyAttention] = useState(false)
    const [message, setMessage] = useState(null)
    const [saving, setSaving] = useState(false)
    const [writeOpen, setWriteOpen] = useState(false)

    // Load SORMAS places, DHIS2 units at the configured levels, and the saved mapping.
    useEffect(() => {
        let cancelled = false
        setData((d) => ({ ...d, loading: true, error: null }))
        Promise.all([
            sormas.regions(),
            sormas.districts(),
            engine.query({ regions: unitsAt(settings.regionLevel), districts: unitsAt(settings.districtLevel) }),
            readKey(engine, 'orgUnitMapping', {}),
        ])
            .then(([sRegions, sDistricts, dhis2, saved]) => {
                if (cancelled) {
                    return
                }
                const items = { regions: toItems(sRegions, false), districts: toItems(sDistricts, true) }
                const units = { regions: toUnits(dhis2.regions), districts: toUnits(dhis2.districts) }
                const savedMaps = { regions: saved?.regions ?? {}, districts: saved?.districts ?? {} }
                const nextDraft = {}
                const nextSources = {}
                for (const { key } of LEVELS) {
                    const init = initialDraft(items[key], savedMaps[key], units[key])
                    nextDraft[key] = init.draft
                    nextSources[key] = init.sources
                }
                setData({ loading: false, error: null, items, units, saved: savedMaps, savedRecord: saved ?? {} })
                setDraft(nextDraft)
                setSources(nextSources)
                setEditing(null)
            })
            .catch((error) => {
                if (!cancelled) {
                    setData({ loading: false, error })
                }
            })
        return () => {
            cancelled = true
        }
    }, [engine, sormas, settings.regionLevel, settings.districtLevel, reloadKey])

    const ready = !data.loading && !data.error && data.items
    const items = ready ? data.items[level] : []
    const units = ready ? data.units[level] : []
    const saved = ready ? data.saved[level] : {}
    const levelInfo = LEVELS.find((l) => l.key === level)

    const unsaved = ready && LEVELS.some(({ key }) => hasUnsavedChanges(data.items[key], draft[key], data.saved[key]))

    // Warn before leaving the page with unsaved choices.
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

    // Districts are offered from within their linked region when there is one.
    const candidatesFor = useCallback(
        (item) => {
            if (level !== 'districts') {
                return units
            }
            const regionId = draft.regions[item.parentUuid]
            if (!regionId) {
                return units
            }
            const inRegion = units.filter((u) => u.path?.includes(`/${regionId}/`))
            return inRegion.length ? inRegion : units
        },
        [level, units, draft.regions]
    )

    const rows = useMemo(
        () => buildRows({ items, units, draft: draft[level], saved, sources: sources[level] }),
        [items, units, draft, saved, sources, level]
    )

    const counts = useMemo(() => {
        const c = { linked: 0, pending: 0, unsaved: 0, problems: 0 }
        rows.forEach(({ status }) => {
            if (status.kind === 'linked' || status.kind === 'pending' || status.kind === 'unsaved') {
                c[status.kind]++
            } else {
                c.problems++
            }
        })
        return c
    }, [rows])

    const visibleRows = useMemo(() => {
        const q = search.trim().toLowerCase()
        return rows.filter(
            (r) =>
                (!onlyAttention || r.needsAttention) &&
                (!q ||
                    r.item.name.toLowerCase().includes(q) ||
                    r.item.externalID.toLowerCase().includes(q) ||
                    r.unit?.name.toLowerCase().includes(q))
        )
    }, [rows, search, onlyAttention])

    const writes = useMemo(() => (ready ? pendingSormasWrites(items, saved, units) : []), [ready, items, saved, units])

    const setLink = (uuid, id) => {
        setDraft((d) => {
            const next = { ...d[level] }
            if (id) {
                next[uuid] = id
            } else {
                delete next[uuid]
            }
            return { ...d, [level]: next }
        })
        setSources((s) => ({ ...s, [level]: { ...s[level], [uuid]: { type: 'manual' } } }))
        setEditing(null)
    }

    const suggest = () => {
        const found = suggestMatches(items, candidatesFor, draft[level])
        const n = Object.keys(found).length
        setDraft((d) => ({
            ...d,
            [level]: { ...d[level], ...Object.fromEntries(Object.entries(found).map(([u, s]) => [u, s.id])) },
        }))
        setSources((s) => ({
            ...s,
            [level]: {
                ...s[level],
                ...Object.fromEntries(Object.entries(found).map(([u, m]) => [u, { type: 'suggested', score: m.score }])),
            },
        }))
        const left = items.filter((i) => !draft[level][i.uuid] && !found[i.uuid]).length
        const regionHint =
            level === 'districts' && Object.keys(draft.regions).length === 0
                ? ' Link the regions first: districts are then matched within their region, which is more accurate.'
                : ''
        setMessage({
            kind: n ? 'valid' : 'warning',
            title: n ? `${n} matches suggested` : 'No new matches found',
            text: `Check the suggestions, then save.${left ? ` ${left} ${levelInfo.plural} still need to be chosen by hand.` : ''}${regionHint}`,
        })
    }

    const discard = () => {
        const nextDraft = {}
        const nextSources = {}
        for (const { key } of LEVELS) {
            const init = initialDraft(data.items[key], data.saved[key], data.units[key])
            nextDraft[key] = init.draft
            nextSources[key] = init.sources
        }
        setDraft(nextDraft)
        setSources(nextSources)
        setEditing(null)
        setMessage(null)
    }

    const saveMapping = async () => {
        setSaving(true)
        setMessage(null)
        const record = {
            ...data.savedRecord,
            regions: clean(draft.regions),
            districts: clean(draft.districts),
            updatedAt: new Date().toISOString(),
        }
        try {
            await writeKey(engine, 'orgUnitMapping', record)
            setData((d) => ({ ...d, saved: { regions: record.regions, districts: record.districts }, savedRecord: record }))
            setSources(EMPTY)
            setMessage({
                kind: 'valid',
                title: 'Mapping saved in DHIS2',
                text: 'Everyone using this app on this DHIS2 server now sees the same links.',
            })
        } catch (error) {
            setMessage({ kind: 'error', title: 'Could not save the mapping', text: error.message })
        } finally {
            setSaving(false)
        }
    }

    const writeToSormas = async () => {
        const dtos = writes.map(({ item, newId }) => ({ ...item.raw, externalID: newId }))
        const result = level === 'regions' ? await sormas.pushRegions(dtos) : await sormas.pushDistricts(dtos)
        const summary = summarisePushResult(result, dtos)
        setWriteOpen(false)
        setMessage(
            summary.failed
                ? {
                      kind: 'error',
                      title: `${summary.failed} of ${summary.total} External IDs were not written`,
                      text: summary.failures.join('; '),
                  }
                : {
                      kind: 'valid',
                      title: `${summary.total} External IDs written to SORMAS`,
                      text: 'SORMAS and DHIS2 now share these IDs.',
                  }
        )
        setReloadKey((k) => k + 1)
    }

    const changeLevelSetting = async (settingKey, value) => {
        try {
            await save({ [settingKey]: Number(value) })
        } catch (error) {
            setMessage({ kind: 'error', title: 'Could not save the level', text: error.message })
        }
    }

    const rawLevels = levelsQuery.data?.levels
    const dhis2Levels = (Array.isArray(rawLevels) ? rawLevels : rawLevels?.organisationUnitLevels ?? [])
        .slice()
        .sort((a, b) => a.level - b.level)

    return (
        <>
            <section className={classes.card}>
                <h2>Which DHIS2 levels match SORMAS?</h2>
                <div className={classes.toolbar}>
                    {LEVELS.map(({ key, label, settingKey }) => (
                        <div key={key} className={classes.levelSelect}>
                            <SingleSelectField
                                dense
                                label={`SORMAS ${label.toLowerCase()} are DHIS2 level`}
                                loading={levelsQuery.loading}
                                disabled={unsaved || !dhis2Levels.length}
                                helpText={unsaved ? 'Save or discard changes first' : undefined}
                                selected={dhis2Levels.length ? String(settings[settingKey]) : ''}
                                onChange={({ selected }) => changeLevelSetting(settingKey, selected)}
                            >
                                {dhis2Levels.map((l) => (
                                    <SingleSelectOption
                                        key={l.level}
                                        value={String(l.level)}
                                        label={
                                            l.displayName === `Level ${l.level}`
                                                ? l.displayName
                                                : `Level ${l.level}: ${l.displayName}`
                                        }
                                    />
                                ))}
                            </SingleSelectField>
                        </div>
                    ))}
                </div>
                <p className={classes.muted}>
                    Links are saved in DHIS2 first. Writing them to SORMAS (into each place’s External ID) is a
                    separate step, so you can check them before SORMAS changes.
                </p>
            </section>

            {data.loading && (
                <CenteredContent>
                    <CircularLoader />
                </CenteredContent>
            )}
            {data.error && (
                <NoticeBox error title="Could not load places">
                    {data.error.message}{' '}
                    <Button small onClick={() => setReloadKey((k) => k + 1)}>
                        Try again
                    </Button>
                </NoticeBox>
            )}

            {ready && (
                <section className={classes.card}>
                    <TabBar>
                        {LEVELS.map(({ key, label }) => (
                            <Tab
                                key={key}
                                selected={key === level}
                                onClick={() => {
                                    setLevel(key)
                                    setEditing(null)
                                    setMessage(null)
                                }}
                            >
                                {label} ({data.items[key].length})
                            </Tab>
                        ))}
                    </TabBar>

                    <p className={classes.muted}>
                        {counts.linked} linked · {counts.pending} saved, not yet in SORMAS · {counts.unsaved} not
                        saved · {counts.problems} need a choice or a fix
                        {units.length === 0 && ' · No DHIS2 units found at this level'}
                    </p>

                    <div className={classes.toolbar}>
                        <div className={classes.search}>
                            <InputField
                                dense
                                placeholder="Search by name or ID"
                                value={search}
                                onChange={({ value }) => setSearch(value)}
                            />
                        </div>
                        <CheckboxField
                            dense
                            label="Only show places that need attention"
                            checked={onlyAttention}
                            onChange={({ checked }) => setOnlyAttention(checked)}
                        />
                        <div className={classes.grow} />
                        <ButtonStrip>
                            <Button onClick={suggest} disabled={!units.length}>
                                Suggest matches
                            </Button>
                            <Button onClick={discard} disabled={!unsaved || saving}>
                                Discard changes
                            </Button>
                            <Button primary onClick={saveMapping} disabled={!unsaved} loading={saving}>
                                Save mapping
                            </Button>
                            <Button
                                onClick={() => setWriteOpen(true)}
                                disabled={unsaved || writes.length === 0}
                                title={unsaved ? 'Save the mapping first' : undefined}
                            >
                                Write {writes.length || ''} IDs to SORMAS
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
                        <MappingTable
                            rows={visibleRows}
                            placeLabel={levelInfo.label.toLowerCase().replace(/s$/, '')}
                            editingUuid={editing}
                            candidatesFor={candidatesFor}
                            onEdit={setEditing}
                            onChange={setLink}
                        />
                    </div>
                </section>
            )}

            {writeOpen && (
                <WriteToSormasModal
                    changes={writes}
                    placeLabel={levelInfo.plural}
                    onConfirm={writeToSormas}
                    onClose={() => setWriteOpen(false)}
                />
            )}
        </>
    )
}
