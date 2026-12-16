/**
 * Helpers for the app's DHIS2 dataStore namespace, shared by every user of
 * the app on the same DHIS2 server.
 *
 *   settings        { connection, regionLevel, districtLevel, autoSend }
 *   orgUnitMapping  { regions: { <SORMAS uuid>: <DHIS2 id> }, districts: {...}, updatedAt, updatedBy }
 */

export const NAMESPACE = 'sormas-connector'

const isNotFound = (error) => error?.details?.httpStatusCode === 404

export const readKey = async (engine, key, fallback) => {
    try {
        const { value } = await engine.query({
            value: { resource: `dataStore/${NAMESPACE}/${key}` },
        })
        return value
    } catch (error) {
        if (isNotFound(error)) {
            return fallback
        }
        throw error
    }
}

export const writeKey = async (engine, key, value) => {
    const resource = `dataStore/${NAMESPACE}/${key}`
    try {
        await engine.mutate({ resource, type: 'update', data: value })
    } catch (error) {
        if (!isNotFound(error)) {
            throw error
        }
        await engine.mutate({ resource, type: 'create', data: value })
    }
}
