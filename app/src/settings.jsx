import { useConfig, useDataEngine } from '@dhis2/app-runtime'
import { CenteredContent, CircularLoader, NoticeBox } from '@dhis2/ui'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { readKey, writeKey } from './api/datastore.js'
import { createRouteRunner } from './api/routes.js'
import { createGatewayClient, createRouteClient, resolveSormasBase } from './api/sormas.js'

export const DEFAULT_SETTINGS = {
    // How SORMAS is reached: 'route' (through DHIS2 itself) or 'gateway' (a service on the DHIS2 server).
    via: 'route',
    // For 'route': { address, username, version }, null until it is set up. The password is only in DHIS2's routes.
    connection: null,
    // For 'gateway'. Empty: <DHIS2>/sormas-rest/
    sormasUrl: '',
    // DHIS2 organisation unit levels that match SORMAS regions and districts.
    // In DHIMS2: 1 Ghana, 2 Region, 3 District.
    regionLevel: 2,
    districtLevel: 3,
}

/** Up to version 0.2.2 there was only the gateway. Where its address was typed in, go on using it. */
const withDefaults = (stored) => ({
    ...DEFAULT_SETTINGS,
    ...(stored?.sormasUrl ? { via: 'gateway' } : {}),
    ...stored,
})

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

    const { via, sormasUrl, connection } = settings
    const sormas = useMemo(
        () =>
            via === 'gateway'
                ? createGatewayClient(resolveSormasBase(sormasUrl, baseUrl))
                : createRouteClient(createRouteRunner({ baseUrl })),
        // `connection` is not used here, but the other tabs must load again when it changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [via, sormasUrl, connection, baseUrl]
    )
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
