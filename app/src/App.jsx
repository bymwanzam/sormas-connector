import { Tab, TabBar } from '@dhis2/ui'
import { useState } from 'react'
import classes from './App.module.css'
import logo from './logo.svg'
import { ConnectionPage } from './pages/ConnectionPage.jsx'
import { DiseaseMappingPage } from './pages/DiseaseMappingPage.jsx'
import { PlaceMappingPage } from './pages/PlaceMappingPage.jsx'
import { SendDataPage } from './pages/SendDataPage.jsx'
import { SettingsProvider } from './settings.jsx'

const PAGES = [
    { id: 'connection', label: 'Connection', Component: ConnectionPage },
    { id: 'places', label: 'Place mapping', Component: PlaceMappingPage },
    { id: 'diseases', label: 'Disease mapping', Component: DiseaseMappingPage },
    { id: 'send', label: 'Send data', Component: SendDataPage },
]

const App = () => {
    const [current, setCurrent] = useState('connection')
    // Pages are opened once and then kept, so unsaved choices survive switching tabs.
    const [opened, setOpened] = useState(new Set(['connection']))

    const open = (id) => {
        setCurrent(id)
        setOpened((s) => new Set(s).add(id))
    }

    return (
        <SettingsProvider>
            <div className={classes.app}>
                <header className={classes.header}>
                    <img className={classes.logo} src={logo} alt="" />
                    <div>
                        <h1>SORMAS Connector</h1>
                        <p>Send SORMAS case totals to DHIS2</p>
                    </div>
                </header>
                <TabBar>
                    {PAGES.map((p) => (
                        <Tab key={p.id} selected={p.id === current} onClick={() => open(p.id)}>
                            {p.label}
                        </Tab>
                    ))}
                </TabBar>
                {PAGES.filter((p) => opened.has(p.id)).map(({ id, Component }) => (
                    <main key={id} className={classes.main} hidden={id !== current}>
                        <Component active={id === current} />
                    </main>
                ))}
            </div>
        </SettingsProvider>
    )
}

export default App
