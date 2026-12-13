/** @type {import('@dhis2/cli-app-scripts').D2Config} */
const config = {
    type: 'app',
    name: 'sormas-connector',
    title: 'SORMAS Connector',
    description: 'Sends SORMAS case totals to DHIS2 as aggregate data',

    // The app keeps its settings and mappings here (DHIS2 dataStore).
    // Declaring the namespace limits access to users who can open the app.
    dataStoreNamespace: 'sormas-connector',

    entryPoints: {
        app: './src/App.jsx',
    },
}

module.exports = config
