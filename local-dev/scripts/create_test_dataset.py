"""
Creates a small weekly disease data set on a DHIS2 TEST server, for trying
the SORMAS Connector's disease mapping and sending:

  "SORMAS TEST - IDSR weekly"  (Weekly)
    10 data elements, one per disease, each split into Cases / Deaths,
    assigned to every organisation unit at the district level.

Everything it creates has a code starting with SORMAS_TEST_, and anything
already there is reused, so running it twice changes nothing. It only adds:
it never edits or deletes existing metadata it did not create.

Never run this against DHIMS2 or any production server.

Usage (asks for the password unless DHIS2_PASSWORD is set):
  python create_test_dataset.py https://blessingmusic.online/dhis admin --dry-run
  python create_test_dataset.py https://blessingmusic.online/dhis admin [--district-level 3]
"""

import argparse
import base64
import getpass
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

PREFIX = "SORMAS_TEST_"

# (code suffix, data element name). Names are chosen so the app's
# "Suggest rules" recognises the disease in each.
DISEASES = [
    ("CHOLERA", "Cholera"),
    ("MEASLES", "Measles"),
    ("CSM", "Meningitis"),
    ("YELLOW_FEVER", "Yellow fever"),
    ("AFP", "Acute flaccid paralysis"),
    ("LASSA", "Lassa fever"),
    ("MPOX", "Mpox"),
    ("EVD", "Ebola virus disease"),
    ("COVID", "COVID-19"),
    ("MALARIA", "Malaria"),
]

PUBLIC_DATA_WRITE = {"public": "rwrw----"}  # metadata read/write, data read/write


class Dhis2:
    def __init__(self, base, user, password):
        self.base = base.rstrip("/")
        token = base64.b64encode(f"{user}:{password}".encode()).decode()
        self.headers = {
            "Authorization": f"Basic {token}",
            "Accept": "application/json",
            # Cloudflare in front of some servers blocks Python's default "Python-urllib" client name.
            "User-Agent": "sormas-connector-setup/0.1",
        }

    def request(self, method, path, params=None, body=None):
        url = f"{self.base}/api/{path}"
        if params:
            url += "?" + urllib.parse.urlencode(params)
        data = None
        headers = dict(self.headers)
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=120) as res:
                text = res.read().decode()
                return json.loads(text) if text else None
        except urllib.error.HTTPError as e:
            text = e.read().decode(errors="replace")
            try:
                return json.loads(text)  # DHIS2 import reports come back as 409 with a body
            except ValueError:
                sys.exit(f"{method} {path}: HTTP {e.code}\n{text[:500]}")

    def get(self, path, **params):
        return self.request("GET", path, params)

    def find(self, resource, code, name=None):
        """Existing object by our code, else by exact name (names must be unique in DHIS2)."""
        for field, value in (("code", code), ("name", name)):
            if value is None:
                continue
            found = self.get(resource, fields="id,name,code", filter=f"{field}:eq:{value}", paging="false")[resource]
            if found:
                return found[0]
        return None


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("server", help="DHIS2 base URL, e.g. https://blessingmusic.online/dhis")
    p.add_argument("user")
    p.add_argument("--district-level", type=int, default=3)
    p.add_argument("--dry-run", action="store_true", help="only validate, change nothing")
    args = p.parse_args()

    password = os.environ.get("DHIS2_PASSWORD") or getpass.getpass(f"DHIS2 password for {args.user}: ")
    api = Dhis2(args.server, args.user, password)

    me = api.get("me", fields="username")
    if "username" not in (me or {}):
        sys.exit(f"Login failed: {me}")
    info = api.get("system/info")
    print(f"Connected to {info.get('contextPath')} (DHIS2 {info.get('version')}) as {me['username']}")

    # Ids: reuse what exists, ask DHIS2 for new ones otherwise.
    new_ids = iter(api.get("system/id", limit=40)["codes"])

    def resolve(resource, code, name):
        found = api.find(resource, code, name)
        if found:
            print(f"  reuse  {resource[:-1]:<20} {found['name']}")
            return found["id"], False
        print(f"  create {resource[:-1]:<20} {name}")
        return next(new_ids), True

    payload = {k: [] for k in ("categoryOptions", "categories", "categoryCombos", "dataElements", "dataSets")}

    print("Planned changes:")
    option_ids = []
    for suffix, name in (("CASES", "Cases"), ("DEATHS", "Deaths")):
        oid, is_new = resolve("categoryOptions", PREFIX + suffix, name)
        option_ids.append(oid)
        if is_new:
            payload["categoryOptions"].append(
                {"id": oid, "code": PREFIX + suffix, "name": name, "shortName": name, "sharing": PUBLIC_DATA_WRITE}
            )

    cat_name = "SORMAS TEST Case or death"
    cat_id, is_new = resolve("categories", PREFIX + "CASE_OR_DEATH", cat_name)
    if is_new:
        payload["categories"].append(
            {
                "id": cat_id,
                "code": PREFIX + "CASE_OR_DEATH",
                "name": cat_name,
                "shortName": cat_name,
                "dataDimensionType": "DISAGGREGATION",
                "dataDimension": True,
                "categoryOptions": [{"id": i} for i in option_ids],
            }
        )

    combo_name = "SORMAS TEST Cases and deaths"
    combo_id, is_new = resolve("categoryCombos", PREFIX + "CASES_DEATHS", combo_name)
    if is_new:
        payload["categoryCombos"].append(
            {
                "id": combo_id,
                "code": PREFIX + "CASES_DEATHS",
                "name": combo_name,
                "dataDimensionType": "DISAGGREGATION",
                "categories": [{"id": cat_id}],
            }
        )

    element_ids = []
    for suffix, disease in DISEASES:
        name = f"SORMAS TEST - {disease}"
        de_id, is_new = resolve("dataElements", PREFIX + suffix, name)
        element_ids.append(de_id)
        if is_new:
            payload["dataElements"].append(
                {
                    "id": de_id,
                    "code": PREFIX + suffix,
                    "name": name,
                    "shortName": f"ST {disease}"[:50],
                    "formName": disease,
                    "domainType": "AGGREGATE",
                    "valueType": "INTEGER_ZERO_OR_POSITIVE",
                    "aggregationType": "SUM",
                    "zeroIsSignificant": True,
                    "categoryCombo": {"id": combo_id},
                }
            )

    districts = api.get(
        "organisationUnits", level=args.district_level, fields="id", paging="false"
    )["organisationUnits"]
    if not districts:
        sys.exit(f"No organisation units at level {args.district_level}.")

    ds_name = "SORMAS TEST - IDSR weekly"
    ds_id, is_new = resolve("dataSets", PREFIX + "IDSR_WEEKLY", ds_name)
    if is_new:
        payload["dataSets"].append(
            {
                "id": ds_id,
                "code": PREFIX + "IDSR_WEEKLY",
                "name": ds_name,
                "shortName": "SORMAS TEST IDSR weekly",
                "periodType": "Weekly",
                "openFuturePeriods": 1,
                "expiryDays": 0,
                "sharing": PUBLIC_DATA_WRITE,
                "dataSetElements": [{"dataSet": {"id": ds_id}, "dataElement": {"id": i}} for i in element_ids],
                "organisationUnits": [{"id": o["id"]} for o in districts],
            }
        )
        print(f"         (assigned to {len(districts)} organisation units at level {args.district_level})")

    payload = {k: v for k, v in payload.items() if v}
    if not payload:
        print("Everything already exists. Nothing to do.")
        return

    # Validate first; commit only if DHIS2 reports no errors.
    report = api.request("POST", "metadata", {"importMode": "VALIDATE", "atomicMode": "ALL"}, payload)
    errors = [
        e.get("message")
        for t in (report.get("typeReports") or [])
        for o in (t.get("objectReports") or [])
        for e in (o.get("errorReports") or [])
    ]
    if report.get("status") == "ERROR" or errors:
        print("DHIS2 rejected the change (nothing was saved):")
        for m in errors or [json.dumps(report)[:800]]:
            print("  -", m)
        sys.exit(1)
    print("Validation passed.")
    if args.dry_run:
        print("Dry run: nothing saved.")
        return

    report = api.request("POST", "metadata", {"importMode": "COMMIT", "atomicMode": "ALL"}, payload)
    stats = report.get("stats", {})
    print(f"Saved: status {report.get('status')}, {stats.get('created', 0)} created, {stats.get('updated', 0)} updated")

    # Make sure the Cases / Deaths category option combinations exist.
    api.request("POST", "maintenance/categoryOptionComboUpdate")

    ds = api.get(
        f"dataSets/{ds_id}",
        fields="name,periodType,organisationUnits~size,dataSetElements[dataElement[name,categoryCombo[categoryOptionCombos[name]]]]",
    )
    cocs = ds["dataSetElements"][0]["dataElement"]["categoryCombo"]["categoryOptionCombos"]
    print(
        f"Check: '{ds['name']}', {ds['periodType']}, {len(ds['dataSetElements'])} data elements, "
        f"{ds['organisationUnits']} org units, splits: {sorted(c['name'] for c in cocs)}"
    )


if __name__ == "__main__":
    main()
