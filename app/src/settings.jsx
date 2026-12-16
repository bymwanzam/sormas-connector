import { useConfig, useDataEngine } from '@dhis2/app-runtime'
import { CenteredContent, CircularLoader, NoticeBox } from '@dhis2/ui'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { readKey, writeKey } from './api/datastore.js'
import { createRouteRunner } from './api/routes.js'
import { createRouteClient } from './api/sormas.js'

export const DEFAULT_SETTINGS = {
    // { address, username, version }, null until it is set up. The password is only in DHIS2's routes.
    connection: null,
    // DHIS2 organisation unit levels that match SORMAS regions and districts.
    // In DHIMS2: 1 Ghana, 2 Region, 3 District.
    regionLevel: 2,
    districtLevel: 3,
}

/**
 * Up to version 0.3.0 SORMAS could also be reached through a connector service
 * on the DHIS2 server (`via`, `sormasUrl`). Those settings are dropped: such a
 * server has to connect on the Connection tab once.
 */
const withDefaults = ({ via, sormasUrl, ...stored } = {}) => ({ ...DEFAULT_SETTINGS, ...stored })

const SettingsContext = createContext(null)

export const SettingsProvider = ({ children }) => {
    const engine = useDataEngine()
    const { baseUrl } = useConfig()
    const [state, setState] = useState({ loading: true, error: null, settings: DEFAULT_SETTINGS })

    useEffect(() => {
        let cancelled = false
        readKey(engine, 'settings', {})
            .then((stored) => {
                if (!cancelled) {
                    setState({ loading: false, error: null, settings: withDefaults(stored) })
                }
            })
            .catch((error) => {
                if (!cancelled) {
                    setState({ loading: false, error, settings: DEFAULT_SETTINGS })
                }
            })
        return () => {
            cancelled = true
        }
    }, [engine])

    const { settings } = state
    const save = useCallback(
        async (changes) => {
            const merged = { ...settings, ...changes }
            await writeKey(engine, 'settings', merged)
            setState((s) => ({ ...s, settings: merged }))
        },
        [engine, settings]
    )

    const { connection } = settings
    const sormas = useMemo(
        () => createRouteClient(createRouteRunner({ baseUrl })),
        // `connection` is not used here, but the other tabs must load again when it changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [connection, baseUrl]
    )

    if (state.loading) {
        return (
            <CenteredContent>
                <CircularLoader />
            </CenteredContent>
        )
    }
    if (state.error) {
        return (
            <NoticeBox error title="Could not read the app settings">
                The app keeps its settings in the DHIS2 dataStore and could not read them: {state.error.message}
            </NoticeBox>
        )
    }

    return (
        <SettingsContext.Provider value={{ settings, save, sormas, dhis2BaseUrl: baseUrl }}>
            {children}
        </SettingsContext.Provider>
    )
}

export const useSettings = () => useContext(SettingsContext)
