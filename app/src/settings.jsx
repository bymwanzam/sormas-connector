import { useConfig, useDataEngine } from '@dhis2/app-runtime'
import { CenteredContent, CircularLoader, NoticeBox } from '@dhis2/ui'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { readKey, writeKey } from './api/datastore.js'
import { createSormasClient, resolveSormasBase } from './api/sormas.js'

export const DEFAULT_SETTINGS = {
    // Empty: use the gateway on the DHIS2 server, <DHIS2>/sormas-rest/
    sormasUrl: '',
    // DHIS2 organisation unit levels that match SORMAS regions and districts.
    // In DHIMS2: 1 Ghana, 2 Region, 3 District.
    regionLevel: 2,
    districtLevel: 3,
}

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
                    setState({ loading: false, error: null, settings: { ...DEFAULT_SETTINGS, ...stored } })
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

    const sormasBase = useMemo(() => resolveSormasBase(settings.sormasUrl, baseUrl), [settings.sormasUrl, baseUrl])
    const sormas = useMemo(() => createSormasClient(sormasBase), [sormasBase])
    const defaultSormasBase = useMemo(() => resolveSormasBase('', baseUrl), [baseUrl])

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
        <SettingsContext.Provider value={{ settings, save, sormas, defaultSormasBase, dhis2BaseUrl: baseUrl }}>
            {children}
        </SettingsContext.Provider>
    )
}

export const useSettings = () => useContext(SettingsContext)
