/**
 * Disease mapping: which SORMAS counts go into which DHIS2 values.
 *
 * A rule is one DHIS2 value:
 *   { id, disease, measure, dataElement, categoryOptionCombo }
 *   disease   SORMAS disease enum name, e.g. "CHOLERA"
 *   measure   one of MEASURES (what to count)
 *   dataElement / categoryOptionCombo   DHIS2 ids
 */

const CONFIRMED = new Set(['CONFIRMED', 'CONFIRMED_NO_SYMPTOMS', 'CONFIRMED_UNKNOWN_SYMPTOMS'])

/** What a rule counts. `test` is applied to each SORMAS case when counting. */
export const MEASURES = [
    {
        id: 'cases',
        label: 'All cases',
        help: 'Every case except those classified "not a case"',
        test: (c) => c.caseClassification !== 'NO_CASE',
    },
    { id: 'suspected', label: 'Suspected cases', test: (c) => c.caseClassification === 'SUSPECT' },
    { id: 'probable', label: 'Probable cases', test: (c) => c.caseClassification === 'PROBABLE' },
    {
        id: 'confirmed',
        label: 'Confirmed cases',
        help: 'Including confirmed with no or unknown symptoms',
        test: (c) => CONFIRMED.has(c.caseClassification),
    },
    {
        id: 'deaths',
        label: 'Deaths',
        help: 'Cases with outcome "deceased"',
        test: (c) => c.outcome === 'DECEASED' && c.caseClassification !== 'NO_CASE',
    },
]
export const MEASURES_BY_ID = new Map(MEASURES.map((m) => [m.id, m]))

/**
 * Names a SORMAS disease goes by, first one used as its label. Diseases not
 * listed here get their enum name in title case ("TYPHOID_FEVER" -> "Typhoid fever").
 */
const DISEASE_NAMES = {
    AFP: ['Acute flaccid paralysis', 'AFP'],
    CSM: ['Cerebrospinal meningitis', 'Meningitis', 'CSM'],
    EVD: ['Ebola virus disease', 'Ebola', 'EVD'],
    CORONAVIRUS: ['COVID-19', 'COVID', 'Coronavirus'],
    MONKEYPOX: ['Mpox', 'Monkeypox'],
    UNSPECIFIED_VHF: ['Viral haemorrhagic fever', 'VHF'],
    NEW_INFLUENZA: ['Influenza (new subtype)', 'New influenza'],
    CONGENITAL_RUBELLA: ['Congenital rubella syndrome', 'Congenital rubella', 'CRS'],
    ARI: ['Acute respiratory infection', 'ARI'],
    DIARRHEA_DEHYDRATION: ['Diarrhoea with dehydration'],
    DIARRHEA_BLOOD: ['Diarrhoea with blood', 'Bloody diarrhoea', 'Dysentery'],
    YAWS_ENDEMIC_SYPHILIS: ['Yaws and endemic syphilis', 'Yaws'],
    NON_NEONATAL_TETANUS: ['Tetanus (non-neonatal)', 'Non-neonatal tetanus'],
    NEONATAL_TETANUS: ['Neonatal tetanus', 'NNT'],
    ACUTE_VIRAL_HEPATITIS: ['Acute viral hepatitis'],
    TYPHOID_FEVER: ['Typhoid fever', 'Typhoid'],
    GUINEA_WORM: ['Guinea worm', 'Dracunculiasis'],
    POST_IMMUNIZATION_ADVERSE_EVENTS_MILD: ['AEFI (mild)'],
    POST_IMMUNIZATION_ADVERSE_EVENTS_SEVERE: ['AEFI (severe)'],
    H_METAPNEUMOVIRUS: ['Human metapneumovirus'],
    RESPIRATORY_SYNCYTIAL_VIRUS: ['Respiratory syncytial virus', 'RSV'],
    HIV: ['HIV'],
}

const titleCase = (enumName) => {
    const words = enumName.toLowerCase().split('_')
    return [words[0].charAt(0).toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
}

export const diseaseNames = (disease) => DISEASE_NAMES[disease] ?? [titleCase(disease)]
export const diseaseLabel = (disease) => diseaseNames(disease)[0]

/** Lower case, no accents or punctuation, British and American spellings made equal. */
export const normalizeText = (text) =>
    ` ${String(text ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/diarrhoea/g, 'diarrhea')
        .replace(/haemorrhagic/g, 'hemorrhagic')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()} `

const MEASURE_WORDS = [
    ['deaths', /\b(death|deaths|died|deceased|fatal|fatalities)\b/],
    ['confirmed', /\bconfirm/],
    ['probable', /\bprobable\b/],
    ['suspected', /\bsuspect/],
    ['cases', /\b(case|cases|total|new)\b/],
]

/** The measure a DHIS2 name speaks of, or null if it names none. */
export const measureFromText = (text) => {
    const t = normalizeText(text)
    return MEASURE_WORDS.find(([, re]) => re.test(t))?.[0] ?? null
}

/**
 * The SORMAS disease a DHIS2 data element name is about: the one whose
 * name appears in it as whole words, longest name winning. null if none
 * or if two diseases tie.
 */
export const diseaseFromText = (text, diseases) => {
    const t = normalizeText(text)
    let best = null
    let bestLength = 0
    let tie = false
    for (const disease of diseases) {
        for (const name of diseaseNames(disease)) {
            const n = normalizeText(name)
            if (t.includes(n)) {
                const length = n.trim().length
                if (length > bestLength) {
                    best = disease
                    bestLength = length
                    tie = false
                } else if (length === bestLength && disease !== best) {
                    tie = true
                }
            }
        }
    }
    return tie ? null : best
}

const isDefaultCombo = (cocs) => cocs.length === 1

/**
 * Proposes rules for DHIS2 values that no rule targets yet.
 *
 * elements: [{ id, name, cocs: [{ id, name }] }]  numeric data elements of the data set
 * Category option combinations are used when they are the default one, or
 * when their name says what to count ("Deaths", "Confirmed"). Others, such as
 * age or sex groups, are left alone: SORMAS counts are not split that way yet.
 */
export const suggestRules = ({ elements, diseases, rules, newId }) => {
    const taken = new Set(rules.map((r) => `${r.dataElement}.${r.categoryOptionCombo}`))
    const suggestions = []
    for (const element of elements) {
        const disease = diseaseFromText(element.name, diseases)
        if (!disease) {
            continue
        }
        for (const coc of element.cocs) {
            if (taken.has(`${element.id}.${coc.id}`)) {
                continue
            }
            let measure
            if (isDefaultCombo(element.cocs)) {
                measure = measureFromText(element.name) ?? 'cases'
            } else {
                const fromCoc = measureFromText(coc.name)
                if (!fromCoc) {
                    continue
                }
                measure = fromCoc
            }
            suggestions.push({
                id: newId(),
                disease,
                measure,
                dataElement: element.id,
                categoryOptionCombo: coc.id,
            })
        }
    }
    return suggestions
}

/**
 * Status of each rule: { kind, label }, kind one of
 * ok, unsaved, incomplete, invalid, duplicate, inactive.
 */
export const ruleStatuses = ({ rules, elements, activeDiseases, savedRules }) => {
    const elementsById = new Map(elements.map((e) => [e.id, e]))
    const savedById = new Map(savedRules.map((r) => [r.id, r]))
    const targets = new Map()
    for (const r of rules) {
        if (r.dataElement && r.categoryOptionCombo) {
            const key = `${r.dataElement}.${r.categoryOptionCombo}`
            targets.set(key, (targets.get(key) ?? 0) + 1)
        }
    }
    const same = (a, b) =>
        a &&
        b &&
        a.disease === b.disease &&
        a.measure === b.measure &&
        a.dataElement === b.dataElement &&
        a.categoryOptionCombo === b.categoryOptionCombo

    const statuses = {}
    for (const r of rules) {
        const element = elementsById.get(r.dataElement)
        let status
        if (!r.disease || !r.measure || !r.dataElement || !r.categoryOptionCombo) {
            status = { kind: 'incomplete', label: 'Incomplete' }
        } else if (!element) {
            status = { kind: 'invalid', label: 'Data element not in this data set' }
        } else if (!element.cocs.some((c) => c.id === r.categoryOptionCombo)) {
            status = { kind: 'invalid', label: 'Category option no longer valid' }
        } else if (!MEASURES_BY_ID.has(r.measure)) {
            status = { kind: 'invalid', label: 'Unknown count type' }
        } else if (targets.get(`${r.dataElement}.${r.categoryOptionCombo}`) > 1) {
            status = { kind: 'duplicate', label: 'Another rule fills the same DHIS2 value' }
        } else if (!activeDiseases.has(r.disease)) {
            status = { kind: 'inactive', label: 'Disease not active in SORMAS' }
        } else if (!same(r, savedById.get(r.id))) {
            status = { kind: 'unsaved', label: 'Not saved' }
        } else {
            status = { kind: 'ok', label: 'Ready' }
        }
        statuses[r.id] = status
    }
    return statuses
}

/** True if rules can be saved: nothing incomplete and no two rules on one value. */
export const blockingProblems = (statuses) =>
    Object.values(statuses).filter((s) => s.kind === 'incomplete' || s.kind === 'duplicate').length

export const rulesChanged = (rules, savedRules) =>
    JSON.stringify(rules.map(stripRule)) !== JSON.stringify(savedRules.map(stripRule))

const stripRule = ({ id, disease, measure, dataElement, categoryOptionCombo }) => ({
    id,
    disease,
    measure,
    dataElement,
    categoryOptionCombo,
})

/** Period types that case counts can be sent for. */
export const SUPPORTED_PERIOD_TYPES = new Set(['Weekly', 'Monthly'])

export const NUMERIC_VALUE_TYPES = new Set(['NUMBER', 'INTEGER', 'INTEGER_POSITIVE', 'INTEGER_ZERO_OR_POSITIVE'])
