/**
 * Reads the values DHIS2 holds now for a data set, period and units.
 *
 * Not done with the app runtime's data engine because DHIS2 2.42 answers with
 * an empty body (HTTP 200) when there are no values, which the engine cannot
 * read. Here an empty answer means "no values yet".
 *
 * orgUnit is repeated for each unit, the documented form, rather than joined
 * with commas: if a DHIS2 version did not split the list, values would go
 * missing from the comparison without any error.
 */

const UNITS_PER_REQUEST = 50

export const readDataValues = async ({ baseUrl, dataSet, period, units, fetch = globalThis.fetch }) => {
    const found = []
    for (let i = 0; i < units.length; i += UNITS_PER_REQUEST) {
        const params = new URLSearchParams({ dataSet, period })
        units.slice(i, i + UNITS_PER_REQUEST).forEach((id) => params.append('orgUnit', id))
        const response = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/api/dataValueSets?${params}`, {
            credentials: 'include',
            cache: 'no-store',
            headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        })
        const text = (await response.text()).trim()
        let answer = {}
        if (text) {
            try {
                answer = JSON.parse(text)
            } catch {
                // Such as a login page.
                throw new Error('DHIS2 did not return its current values. Log in to DHIS2 again and retry.')
            }
        }
        if (!response.ok) {
            throw new Error(
                `DHIS2 could not return its current values: ${answer.message ?? `HTTP ${response.status}`}`
            )
        }
        found.push(...(answer.dataValues ?? []))
    }
    return found
}
