/**
 * Name matching between SORMAS and DHIS2 places.
 *
 * Names are compared after removing words that differ between systems but not
 * between places ("Region", "Municipal", "District Health Directorate", ...),
 * using the Dice coefficient on letter pairs (1 = same, 0 = nothing shared).
 */

const NOISE_WORDS = new Set([
    'region',
    'regional',
    'district',
    'districts',
    'municipal',
    'municipality',
    'metropolitan',
    'metro',
    'assembly',
    'health',
    'directorate',
    'office',
    'dha',
    'dhd',
    'dhmt',
    'rhd',
    'the',
    'of',
])

/** Minimum score for an automatic suggestion. */
export const SUGGEST_THRESHOLD = 0.8
/** A best match this close to the second best is too uncertain to suggest. */
export const AMBIGUITY_MARGIN = 0.05

export const normalizeName = (name) =>
    String(name ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .split(' ')
        .filter((word) => word && !NOISE_WORDS.has(word))
        .join(' ')

const letterPairs = (text) => {
    const compact = text.replace(/ /g, '')
    const pairs = new Map()
    for (let i = 0; i < compact.length - 1; i++) {
        const pair = compact.slice(i, i + 2)
        pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
    }
    return pairs
}

/** Similarity of two already-normalised names, from 0 to 1. */
export const similarity = (a, b) => {
    if (!a || !b) {
        return 0
    }
    if (a === b) {
        return 1
    }
    const pairsA = letterPairs(a)
    const pairsB = letterPairs(b)
    let sizeA = 0
    let sizeB = 0
    let shared = 0
    pairsA.forEach((count) => (sizeA += count))
    pairsB.forEach((count) => (sizeB += count))
    pairsA.forEach((count, pair) => (shared += Math.min(count, pairsB.get(pair) ?? 0)))
    return sizeA + sizeB === 0 ? 0 : (2 * shared) / (sizeA + sizeB)
}

/**
 * Best candidate for a name. candidates: [{ id, name }].
 * Returns { candidate, score, ambiguous } or null when there are no candidates.
 */
export const findBestMatch = (name, candidates) => {
    const target = normalizeName(name)
    let best = null
    let bestScore = -1
    let secondScore = -1
    for (const candidate of candidates) {
        const score = similarity(target, normalizeName(candidate.name))
        if (score > bestScore) {
            secondScore = bestScore
            bestScore = score
            best = candidate
        } else if (score > secondScore) {
            secondScore = score
        }
    }
    if (!best) {
        return null
    }
    const ambiguous = bestScore < 1 && secondScore >= 0 && bestScore - secondScore < AMBIGUITY_MARGIN
    return { candidate: best, score: bestScore, ambiguous }
}

/**
 * Suggests a DHIS2 unit for every SORMAS item that has none in `draft`,
 * never using a DHIS2 unit twice. Strongest matches are placed first.
 *
 * items:          [{ uuid, name }]
 * candidatesFor:  item => [{ id, name }]
 * draft:          { <uuid>: <DHIS2 id> } (current choices, left untouched)
 * returns         { <uuid>: { id, score } }
 */
export const suggestMatches = (items, candidatesFor, draft) => {
    const used = new Set(Object.values(draft).filter(Boolean))
    const proposals = items
        .filter((item) => !draft[item.uuid])
        .map((item) => ({
            item,
            match: findBestMatch(
                item.name,
                candidatesFor(item).filter((c) => !used.has(c.id))
            ),
        }))
        .filter(({ match }) => match && match.score >= SUGGEST_THRESHOLD && !match.ambiguous)
        .sort((a, b) => b.match.score - a.match.score)

    const suggestions = {}
    for (const { item, match } of proposals) {
        if (used.has(match.candidate.id)) {
            continue
        }
        used.add(match.candidate.id)
        suggestions[item.uuid] = { id: match.candidate.id, score: match.score }
    }
    return suggestions
}
