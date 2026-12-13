# SORMAS Connector

A DHIS2 web app that sends SORMAS case totals to DHIS2 / DHIMS2 as aggregate data.

**Built so far**

- **Connection:** shows the DHIS2 server and user, and tests the link to SORMAS (version, number of regions and districts).
- **Place mapping:** links SORMAS regions and districts to DHIS2 organisation units.
  - Suggests matches by name. Districts are matched within their linked region.
  - Saves the links in the DHIS2 dataStore (namespace `sormas-connector`), shared by everyone using the app.
  - Writes the DHIS2 IDs into each SORMAS place's External ID, after showing exactly what will change.

- **Disease mapping:** chooses the DHIS2 data set that receives the counts, then holds one rule per DHIS2 value.
  - A rule is: SORMAS disease + what to count (all cases, suspected, probable, confirmed, or deaths) → DHIS2 data element + category option.
  - **Suggest rules** matches disease names in data element names ("Cholera deaths" → Cholera, Deaths).
  - It flags incomplete rules, two rules filling the same value, rules that don't fit the data set, and diseases not active in SORMAS.
  - Saved in the dataStore as `diseaseMapping`.
  - Not yet supported: splits by age or sex, data sets other than weekly or monthly, and data sets with an extra category on the whole form.

- **Send data:** counts the cases of one week or month and sends the totals. Only periods that have ended are offered: the last 53 weeks or 24 months.
  - Shows each total next to the value now in DHIS2, and lists cases that will not be sent (district not linked, data set not assigned, no rule).
  - DHIS2 checks the values first (dry run). They are sent only after someone clicks **Send to DHIS2**.
  - Sending replaces values already in DHIS2, including any typed in by hand. The app warns before it does.
  - Only new and changed values are sent. If a total drops to 0 in SORMAS, the old value in DHIS2 becomes 0. "No cases" is sent as 0 only if asked for.

**What is counted**

- A case counts in the week or month its symptoms began, or was reported if no onset date is recorded. This is SORMAS's own default.
- A death counts with its case, not on the date of death.
- A case belongs to its responsible district. Archived cases count; deleted cases and those classified "not a case" do not.
- Weeks are matched by dates (Monday to Sunday). In some years, 2027 for example, SORMAS and DHIS2 give the same week different numbers.

**Not built yet:** splits by age or sex, automatic sending on a schedule, and a history of sends.

```
sormas-connector/
├── app/                   the DHIS2 app (React, DHIS2 App Platform)
├── deploy-dhis2-server/   the connector service and its installer for a DHIS2 server
├── local-dev/             gateway for development, optional local DHIS2
└── release/               built files, ready to install
```

## How the pieces connect

```
 browser: SORMAS Connector app
        │  (one origin, one DHIS2 session)
        ▼
 nginx  ──  /dhis/              ──►  DHIS2
        └─  /dhis/sormas-rest/  ──►  connector service  ──►  SORMAS REST API
                                     lets in only DHIS2 users who may open the app,
                                     adds the SORMAS service account, counts cases
```

SORMAS case lists hold names. The connector service reads them, reduces them to numbers and throws them away, so no case details reach a browser or DHIS2.

The SORMAS login lives only in the connector service's settings. The browser and the app never see it.

## Development setup (Windows, PowerShell)

You need Docker Desktop, Node.js 18+ and Yarn 1.

**1. In SORMAS, create a service account** with the role **National Observer** (see [The SORMAS service account](#the-sormas-service-account)).

**2. Create `local-dev/.env`.** It asks for the password and doesn't echo it:

```powershell
cd local-dev
.\scripts\new-env.ps1 -SormasUser <sormas-service-user>
```

`.env` points the gateway at the DHIS2 test server `https://blessingmusic.online/dhis` and at SORMAS on this machine (`http://host.docker.internal:6080`). Edit `.env` to change either.

**3. Start the gateway:**

```powershell
docker compose up -d
```

To check it, open <http://localhost:8090/api/loginConfig>. It should show the DHIS2 server's JSON.

**4. Start the app:**

```powershell
cd ..\app
yarn install
yarn start
```

Open <http://localhost:3001>. In the login screen, enter server **`http://localhost:8090`** (the gateway, not the DHIS2 address) and your DHIS2 username and password.

**5. Before you start mapping:**

- Make sure SORMAS and its PostgreSQL database are running. The Connection tab's **Test connection** says which one is failing.
- Pick DHIS2 levels in Place mapping. On the test server: level 2 = regions (16), level 3 = districts (253).

### Optional: a DHIS2 of your own on this machine

This needs 2–3 GB of free memory. In `.env`, set `DHIS2_UPSTREAM=http://dhis2:8080` and `DHIS2_CONTEXT_PATH=` (empty). Then:

```powershell
.\scripts\download-demo-db.ps1          # Sierra Leone demo database, about 85 MB
docker compose --profile local-dhis2 up -d
```

The first start takes several minutes. The demo login is `admin` / `district`.

### Optional: the installed app with a DHIS2 already on this machine

`local-dev/this-machine` runs a second gateway, for trying the installed app (not `yarn start`) when DHIS2 runs at `http://127.0.0.1:8085` and SORMAS on port 6180. The ports are set in its `compose.yml`, and the SORMAS port also in `connect.ps1`.

```powershell
cd local-dev\this-machine
.\connect.ps1        # asks for the SORMAS service account, tries it, starts the gateway
```

Then open DHIS2 at `http://127.0.0.1:8085` (not `localhost`, which the gateway refuses). On the app's Connection tab, set the SORMAS REST address to `http://127.0.0.1:8091/sormas-rest/` and save it.

### Optional: a test data set

`create_test_dataset.py` adds a weekly data set, **SORMAS TEST - IDSR weekly**, to a DHIS2 test server: 10 diseases, each split into cases and deaths, assigned to every district. It needs Python 3 and asks for the DHIS2 password. Never run it against DHIMS2 or any production server.

```powershell
cd local-dev
python scripts\create_test_dataset.py <DHIS2 address> <user> --dry-run   # checks only
python scripts\create_test_dataset.py <DHIS2 address> <user>
```

## Building and installing in DHIS2

```powershell
cd app
yarn build      # -> app/build/bundle/sormas-connector-<version>.zip
```

The version comes from `app/package.json`. `release/` holds the latest build, `sormas-connector-0.2.2.zip`.

To install, go to DHIS2 → App Management → *Upload app* and choose the zip. This needs a DHIS2 superuser, so DHIMS2 needs GHS approval.

## Connecting a DHIS2 server to SORMAS

The app needs the DHIS2 server to pass `<DHIS2>/sormas-rest/` on to the connector service. `deploy-dhis2-server/install.sh` sets that up on Ubuntu or Debian, with nginx on the server itself or in an LXD container (as dhis2-server-tools installs it; the service then runs in that container). It needs Python 3.8 or newer and systemd where nginx runs.

Copy `release/sormas-connector-dhis2-server.tar.gz` to the server, then:

```bash
tar xzf sormas-connector-dhis2-server.tar.gz
sudo SORMAS_URL=<SORMAS address> DHIS2_URL=<DHIS2 address> sh install.sh   # asks for the SORMAS service account
sudo sh install.sh --remove                                              # takes it all out again
```

Give both addresses each time you install. Without them, the script uses the test servers set at its top. `DHIS2_URL` is the address people open, such as `https://example.org/dhis`. With LXD, give `DHIS2_URL` to `--remove` too if DHIS2 is not under `/dhis`: the script uses that path to find the container.

It tries the SORMAS account before changing anything, backs up the nginx site file in `/root`, adds one line to it, and takes the line out again if nginx does not accept it. Run it again to change the SORMAS password.

When it says DONE, open the app's Connection tab, leave the SORMAS REST address empty and click **Test connection**. If the service has a problem, see its log with `sudo journalctl -u sormas-connector -n 30` (with LXD, run it inside the nginx container).

Each DHIS2 user needs the **SORMAS Connector app** authority (superusers have it).

### The SORMAS service account

SORMAS quietly leaves out cases an account may not see. So the account must see **the whole country** and **have no disease limit**, or totals would be too low. The connector checks this before every count and refuses otherwise; even `admin` is refused, because its role has no area. The built-in role **National Observer** is right for counting. Any other role also needs the `SORMAS_REST` right.

Writing External IDs to SORMAS (Place mapping) also needs the right to edit regions and districts, which National Observer does not have.

## Tests

```powershell
cd app
yarn test       # name matching, mapping status, disease rules, periods, totals, comparison, reading DHIS2 values

cd ..\deploy-dhis2-server
python test_service.py    # needs Python 3.8+: access, privacy and counting in the connector service
```
