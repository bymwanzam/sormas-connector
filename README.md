<img src="assets/logo.svg" alt="" width="96" align="right">

# SORMAS Connector

A DHIS2 web app that sends SORMAS case totals to DHIS2 / DHIMS2 as aggregate data.

**Built so far**

- **Connection:** connects DHIS2 to SORMAS from the app itself, with nothing to install on the server, and tests the link (version, number of regions and districts).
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

- **Automatic sending:** an optional small service counts and sends every 5 minutes, with nobody at the computer. See [Automatic sending](#automatic-sending).
  - Each run counts the running week or month (its totals grow as cases come in) and the one just ended (for cases reported late).
  - It uses the app's own mappings, SORMAS connection and counting code, and the Send data tab's defaults: new and changed values are sent, empty cells are not filled with 0. DHIS2 checks each period first; a period DHIS2 would refuse in part is not sent at all.
  - The Send data tab shows its last run, and can pause and resume it.

**What is counted**

- A case counts in the week or month its symptoms began, or was reported if no onset date is recorded. This is SORMAS's own default.
- A death counts with its case, not on the date of death.
- A case belongs to its responsible district. Archived cases count; deleted cases and those classified "not a case" do not.
- Weeks are matched by dates (Monday to Sunday). In some years, 2027 for example, SORMAS and DHIS2 give the same week different numbers.

**Not built yet:** splits by age or sex, and a history of sends.

```
sormas-connector/
├── app/                   the DHIS2 app (React, DHIS2 App Platform)
├── assets/                the logo (logo.svg; the app's icons in app/public/ are drawn from it)
├── autosend/              optional: automatic sending every 5 minutes (Node.js), shares the app's code
├── local-dev/             DHIS2 proxy for development, optional local DHIS2
└── release/               built files, ready to install
```

## How the pieces connect

```
 browser: SORMAS Connector app
        │  (the user's own DHIS2 session)
        ▼
 DHIS2  ──  /api/routes/SORMAS_CONNECTOR_.../run  ──►  SORMAS REST API
            lets in only DHIS2 users who may open the app,
            adds the SORMAS login, which it keeps encrypted
```

This uses DHIS2's own Route API, so there is nothing to install beside the app.

- **The SORMAS login** is typed in once, on the Connection tab. DHIS2 stores it encrypted and never gives the password back, not even to this app.
- **Case details** never reach a browser or DHIS2. The route for cases is fixed on an empty page of the SORMAS case list: only the number of cases comes back. The app asks for that number per disease, region and district (`app/src/lib/countCases.js`), and refuses to go on if the parts do not add up to the whole.
- **Other parts of SORMAS** stay out of reach: each route has one fixed address.

Counting takes some hundreds of short questions to SORMAS. In a test with 256 districts and 575 cases in one week it took 17 seconds.

## Development setup (Windows, PowerShell)

You need Docker Desktop, Node.js 18+ and Yarn 1.

**1. Create `local-dev/.env`** from the example:

```powershell
cd local-dev
copy .env.example .env
```

`.env` points the gateway at the DHIS2 test server `https://blessingmusic.online/dhis`. Edit it to use another.

**2. Start the gateway** (it passes the app's calls on to DHIS2):

```powershell
docker compose up -d
```

To check it, open <http://localhost:8090/api/loginConfig>. It should show the DHIS2 server's JSON.

**3. Start the app:**

```powershell
cd ..\app
yarn install
yarn start
```

Open <http://localhost:3001>. In the login screen, enter server **`http://localhost:8090`** (the gateway, not the DHIS2 address) and your DHIS2 username and password. Connect to SORMAS on the Connection tab, as on a real server (see [Connecting to SORMAS](#connecting-to-sormas)). The SORMAS must be one that the DHIS2 server can reach: the test server cannot reach a SORMAS on `localhost` here.

**4. Before you start mapping:**

- Make sure SORMAS and its PostgreSQL database are running. The Connection tab's **Test connection** says which one is failing.
- Pick DHIS2 levels in Place mapping. On the test server: level 2 = regions (16), level 3 = districts (253).

### Optional: a DHIS2 of your own on this machine

This needs 2–3 GB of free memory. In `.env`, set `DHIS2_UPSTREAM=http://dhis2:8080` and `DHIS2_CONTEXT_PATH=` (empty). Then:

```powershell
.\scripts\download-demo-db.ps1          # Sierra Leone demo database, about 85 MB
docker compose --profile local-dhis2 up -d
```

The first start takes several minutes. The demo login is `admin` / `district`.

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

The version comes from `app/package.json`. `release/` holds the latest build, `sormas-connector-0.4.0.zip`.

To install, go to DHIS2 → App Management → *Upload app* and choose the zip. This needs a DHIS2 superuser, so DHIMS2 needs GHS approval.

## Connecting to SORMAS

In the app, open the **Connection** tab, type the SORMAS address and the username and password of [the SORMAS account](#the-sormas-service-account), and click **Connect**. The app tries them first and only then saves them. A DHIS2 superuser does this once. After that, every user with the **SORMAS Connector app** authority can use the connection.

What is needed:

| | |
|---|---|
| DHIS2 | 2.40 or newer. Tested with 2.43; in 2.40 and 2.41 only the DHIS2 source code was checked. |
| SORMAS address | Must start with `https://` and have a valid certificate (see below for `http://`). |
| Network | The **DHIS2 server** must be able to reach SORMAS. It is not enough that your own computer can. |

**If SORMAS only has an `http://` address** (such as `http://192.168.0.106`), DHIS2 refuses to connect to it. No app can change that. Either give SORMAS an `https://` address, or have the DHIS2 administrator add this line to `dhis.conf` and restart DHIS2:

```
route.remote_servers_allowed = https://*,http://192.168.0.106
```

**Disconnect** removes the SORMAS address and login from DHIS2. The mappings stay.

### The SORMAS service account

SORMAS quietly leaves out cases an account may not see. So the account must see **the whole country** and **have no disease limit**, or totals would be too low. The connector checks this before every count and refuses otherwise; even `admin` is refused, because its role has no area. The built-in role **National Observer** is right for counting. Any other role also needs the `SORMAS_REST` right.

Writing External IDs to SORMAS (Place mapping) also needs the right to edit regions and districts, which National Observer does not have.

### Coming from version 0.3.0 or older

Those versions could also reach SORMAS through a connector service on the DHIS2 server. It is gone: everything now runs in the installed app and DHIS2. After the update, connect on the Connection tab as above (the mappings stay), then take the old service out on the server with `sudo sh install.sh --remove`, from the folder it was installed from.

DHIS2 older than 2.40 cannot connect by itself, so it can no longer use the connector.

## Automatic sending

A small Node.js service that counts and sends every 5 minutes. It runs on any machine that can reach DHIS2, such as the DHIS2 server itself; it does not need to reach SORMAS, because it goes through DHIS2's link to SORMAS as the app does. It reads everything else from the app (connection, place and disease mappings), so set those up first and check them once with **Send data**.

**Read this first.** Automatic sending replaces values in DHIS2 without anyone looking, including values typed in by hand, and fills in the running week or month with totals that are not final yet. Use it only for a data set whose values come from SORMAS.

**1. A DHIS2 user for the sender.** Make a DHIS2 user for it alone, with:

- a role with the **SORMAS Connector app** authority (lets it use the link to SORMAS and the app's settings),
- **data capture** organisation units that cover every linked district (the country level is simplest),
- **write data** sharing on the data set.

Log in as that user, open *Profile → Personal access tokens* (DHIS2 2.38 or newer) and make a token. Keep it for step 2.

**2. Install it** (Linux with systemd and Node.js 18 or newer). Make the package, or take `release/sormas-connector-autosend.tar.gz`:

```bash
sh autosend/pack.sh                     # -> release/sormas-connector-autosend.tar.gz
```

Copy it to the machine, then:

```bash
tar xzf sormas-connector-autosend.tar.gz && cd sormas-autosend
sudo DHIS2_URL=https://example.org/dhis sh install.sh    # asks for the token
sudo sh install.sh --remove                              # takes it all out again
```

It tries the token and the app's setup before changing anything (nothing is sent then), and starts the `sormas-autosend` service. Its log: `sudo journalctl -u sormas-autosend -n 30`. To run less often, give `INTERVAL_MINUTES=15` to `install.sh`.

**On Windows**, or to try it from this folder, use Node.js 18+ directly. Put the settings in a file the other users of the computer cannot read, such as `autosend.env`:

```
DHIS2_URL=https://example.org/dhis
DHIS2_TOKEN=d2pat_...
```

```powershell
node autosend\autosend.mjs --config autosend.env --check   # logs in and checks the setup, sends nothing
node autosend\autosend.mjs --config autosend.env --once    # one run
node autosend\autosend.mjs --config autosend.env           # a run every 5 minutes, until stopped
```

To keep it running, start the last command with Task Scheduler *At startup*.

**3. Watch it** on the app's **Send data** tab, under *Automatic sending*: the last run, what each period sent, and why anything was not sent. **Pause automatic sending** there stops it from the next run on, without access to the server. If it has not run for 20 minutes, the tab says so.

## Tests

```powershell
cd app
yarn test       # connecting, counting, name matching, mapping status, disease rules, periods, totals, comparison, reading DHIS2 values, automatic runs

cd ..
node --test autosend/    # the automatic sender's DHIS2 client
```
