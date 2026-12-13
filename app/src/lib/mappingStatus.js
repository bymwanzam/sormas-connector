/**
 * Works out, for each SORMAS place, where its link to DHIS2 stands.
 *
 * A link goes through three stages:
 *   draft  (chosen on screen) -> saved (DHIS2 dataStore) -> written (SORMAS External ID)
 */

/**
 * First draft when the page loads: the saved mapping, else what the SORMAS
 * External ID already says (a DHIS2 id, or a DHIS2 code).
 * Returns { draft: {uuid: id}, sources: {uuid: {type, ...}} }.
 */
export const initialDraft = (items, saved, units) => {
    const byId = new Map(units.map((u) => [u.id, u]))
    const byCode = new Map(units.filter((u) => u.code).map((u) => [u.code, u]))
    const draft = {}
    const sources = {}
    for (const item of items) {
        const savedId = saved[item.uuid]
        if (savedId) {
            draft[item.uuid] = savedId
            continue
        }
        const ext = item.externalID
        if (ext && byId.has(ext)) {
            draft[item.uuid] = ext
            sources[item.uuid] = { type: 'externalId' }
        } else if (ext && byCode.has(ext)) {
            draft[item.uuid] = byCode.get(ext).id
            sources[item.uuid] = { type: 'externalCode' }
        }
    }
    return { draft, sources }
}

/** SORMAS names per DHIS2 id, to spot one DHIS2 unit chosen for two places. */
const namesByDhis2Id = (items, draft) => {
    const map = new Map()
    for (const item of items) {
        const id = draft[item.uuid]
        if (id) {
            map.set(id, [...(map.get(id) ?? []), item.name])
        }
    }
    return map
}

const sourceLabel = (source) => {
    switch (source?.type) {
        case 'suggested':
            return `Suggested, ${Math.round(source.score * 100)}% name match. Not saved`
        case 'externalId':
            return 'Taken from SORMAS External ID. Not saved'
        case 'externalCode':
            return 'Taken from SORMAS External ID (DHIS2 code). Not saved'
        default:
            return 'Changed. Not saved'
    }
}

/**
 * kind is one of: linked, pending, unsaved, duplicate, invalid, unmatched.
 * "needsAttention" is everything but linked.
 */
export const buildRows = ({ items, units, draft, saved, sources }) => {
    const unitsById = new Map(units.map((u) => [u.id, u]))
    const usage = namesByDhis2Id(items, draft)
    return items.map((item) => {
        const draftId = draft[item.uuid] ?? null
        const unit = draftId ? unitsById.get(draftId) ?? null : null
        let status
        if (!draftId) {
            status = { kind: 'unmatched', label: 'Not matched' }
        } else if (!unit) {
            status = { kind: 'invalid', label: 'DHIS2 unit not found at this level' }
        } else if ((usage.get(draftId) ?? []).length > 1) {
            const others = usage.get(draftId).filter((n) => n !== item.name)
            status = { kind: 'duplicate', label: `Same DHIS2 unit as ${others.join(', ')}` }
        } else if (draftId !== saved[item.uuid]) {
            status = { kind: 'unsaved', label: sourceLabel(sources[item.uuid]) }
        } else if (item.externalID !== draftId) {
            status = { kind: 'pending', label: 'Saved. Not yet written to SORMAS' }
        } else {
            status = { kind: 'linked', label: 'Linked' }
        }
        return { item, draftId, unit, status, needsAttention: status.kind !== 'linked' }
    })
}

/** Saved links whose DHIS2 id is not yet in the SORMAS External ID. */
export const pendingSormasWrites = (items, saved, units) => {
    const unitsById = new Map(units.map((u) => [u.id, u]))
    return items
        .filter((item) => saved[item.uuid] && item.externalID !== saved[item.uuid])
        .map((item) => ({
            item,
            newId: saved[item.uuid],
            unitName: unitsById.get(saved[item.uuid])?.name ?? '(not found in DHIS2)',
        }))
}

export const hasUnsavedChanges = (items, draft, saved) =>
    items.some((item) => (draft[item.uuid] ?? null) !== (saved[item.uuid] ?? null))
