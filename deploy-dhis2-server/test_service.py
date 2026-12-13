"""Tests for the connector service, against stand-ins for SORMAS and DHIS2.  Run: python test_service.py"""

import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import sormas_connector_service as svc

NOON = 12 * 3600 * 1000


def case(i, disease="CHOLERA", district="D1", cls="CONFIRMED", outcome="NO_OUTCOME", day="2026-12-01", **extra):
    return {
        "uuid": f"C{i}", "disease": disease, "responsibleDistrictUuid": district, "caseClassification": cls,
        "outcome": outcome, "personFirstName": "Secretname", "personLastName": "Hidden", "_day": day, **extra,
    }


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, status, value):
        raw = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class FakeSormas(Fake):
    cases, ignore_dates, shift, calls, status = [], False, False, [], 200
    me, role = {}, {}

    def do_GET(self):
        FakeSormas.calls.append(("GET", self.path, dict(self.headers)))
        if "/users/" in self.path:
            return self.send(200, [{"userName": "other", "jurisdictionLevel": "NATION"}, FakeSormas.me])
        if "/userroles/" in self.path:
            return self.send(200, [FakeSormas.role])
        self.send(200, "1.106.0" if "version" in self.path else [{"uuid": "x"}])

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        FakeSormas.calls.append(("POST", self.path, dict(self.headers)))
        if FakeSormas.status != 200:
            return self.send(FakeSormas.status, {})
        if not self.path.startswith("/sormas-rest/cases/indexList"):
            return self.send(200, [{"statusCode": 200} for _ in body])
        q = parse_qs(urlsplit(self.path).query)
        offset, size = int(q["offset"][0]), int(q["size"][0])
        lo, hi = body["criteria"]["newCaseDateFrom"], body["criteria"]["newCaseDateTo"]
        found = [c for c in FakeSormas.cases if FakeSormas.ignore_dates or lo <= svc.noon_ms(svc.parse_day(c["_day"])) <= hi]
        page = found[offset:offset + size]
        if FakeSormas.shift and offset:
            page = found[offset + 1:offset + 1 + size]  # one case slips between two pages
        self.send(200, {"elements": page, "offset": offset, "size": size, "totalElementCount": len(found)})


class FakeDhis2(Fake):
    def do_GET(self):
        users = {"JSESSIONID=app": ["M_sormasconnector"], "JSESSIONID=super": ["ALL"], "JSESSIONID=other": ["F_X"]}
        authorities = users.get(self.headers.get("Cookie"))
        if self.path.startswith("/dhis/api/me") and authorities is not None:
            return self.send(200, {"username": "u", "authorities": authorities})
        self.send(401, {})


def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}"


class ServiceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        svc.Handler.log_message = lambda *a: None
        svc.Handler.sormas = svc.Sormas(serve(FakeSormas), "c3ZjOnB3")
        svc.Handler.dhis2 = svc.Dhis2(serve(FakeDhis2) + "/dhis", "", "M_sormasconnector")
        cls.base = serve(svc.Handler)

    def setUp(self):
        FakeSormas.cases, FakeSormas.ignore_dates, FakeSormas.shift = [], False, False
        FakeSormas.me = {"userName": "svc", "jurisdictionLevel": "NATION", "userRoles": [{"uuid": "R"}]}
        FakeSormas.role = {"uuid": "R", "caption": "National Observer"}
        FakeSormas.calls, FakeSormas.status, svc.PAGE_SIZE = [], 200, 2000

    def ask(self, path, cookie="JSESSIONID=app", body=None, ctype="application/json"):
        req = urllib.request.Request(self.base + path, data=body)
        if cookie:
            req.add_header("Cookie", cookie)
        if body is not None:
            req.add_header("Content-Type", ctype)
        try:
            with urllib.request.urlopen(req) as res:
                return res.status, res.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()

    WEEK = "/connector/case-counts?from=2026-11-30&to=2026-12-06"

    def test_who_gets_in(self):
        self.assertEqual(self.ask("/info/version", cookie=None)[0], 401)
        self.assertEqual(self.ask("/info/version", cookie="JSESSIONID=old")[0], 401)
        self.assertEqual(self.ask("/info/version", cookie="JSESSIONID=other")[0], 403)
        self.assertEqual(FakeSormas.calls, [])
        self.assertEqual(self.ask("/info/version")[0], 200)
        self.assertEqual(self.ask("/info/version", cookie="JSESSIONID=super")[0], 200)

    def test_only_listed_calls(self):
        for path in ("/cases/all/0", "/persons/all/0", "/cases/indexList", "/regions/push", "/info/version/../../cases/all/0"):
            self.assertEqual(self.ask(path)[0], 404, path)
        self.assertEqual(self.ask("/cases/push", body=b"[]")[0], 404)
        self.assertEqual(self.ask("/connector/case-counts", body=b"[]")[0], 404)
        self.assertEqual(FakeSormas.calls, [])

    def test_forwards_account_not_cookies(self):
        self.assertEqual(self.ask("/regions/push", body=b'[{"uuid":"r"}]')[0], 200)
        headers = FakeSormas.calls[0][2]
        self.assertTrue(headers["Authorization"].startswith("Basic "))
        self.assertNotIn("Cookie", headers)
        self.assertEqual(self.ask("/regions/push", body=b"[]", ctype="text/plain")[0], 415)

    def test_counts(self):
        FakeSormas.cases = [
            case(1), case(2), case(3, outcome="DECEASED"), case(4, district="D2"), case(5, disease="MEASLES", cls="SUSPECT"),
            case(6, day="2026-11-30"), case(7, day="2026-12-06"), case(8, day="2026-11-29"), case(9, day="2026-12-07"),
            case(10, district=None), case(11, district=None, districtUuid="D9"),
        ]
        status, text = self.ask(self.WEEK)
        self.assertEqual(status, 200)
        data = json.loads(text)
        counts = {(g["disease"], g["district"], g["caseClassification"], g["outcome"]): g["count"] for g in data["groups"]}
        self.assertEqual(data["total"], 9)
        self.assertEqual(counts, {
            ("CHOLERA", "D1", "CONFIRMED", "NO_OUTCOME"): 4, ("CHOLERA", "D1", "CONFIRMED", "DECEASED"): 1,
            ("CHOLERA", "D2", "CONFIRMED", "NO_OUTCOME"): 1, ("MEASLES", "D1", "SUSPECT", "NO_OUTCOME"): 1,
            ("CHOLERA", None, "CONFIRMED", "NO_OUTCOME"): 1, ("CHOLERA", "D9", "CONFIRMED", "NO_OUTCOME"): 1,
        })
        for private in ("Secretname", "Hidden", "C1"):
            self.assertNotIn(private, text)

    def test_pages_add_up(self):
        svc.PAGE_SIZE = 3
        FakeSormas.cases = [case(i) for i in range(10)]
        self.assertEqual(json.loads(self.ask(self.WEEK)[1])["groups"][0]["count"], 10)
        FakeSormas.shift = True
        self.assertEqual(self.ask(self.WEEK)[0], 503)

    def test_account_must_see_every_case(self):
        good = dict(FakeSormas.me)
        for change in ({"jurisdictionLevel": "REGION"}, {"jurisdictionLevel": None}, {"limitedDiseases": ["CHOLERA"]}):
            FakeSormas.me = {**good, **change}
            status, text = self.ask(self.WEEK)
            self.assertEqual(status, 403, change)
            self.assertIn("too low", text)
        FakeSormas.me = {**good, "userName": "someone-else"}
        self.assertEqual(self.ask(self.WEEK)[0], 502)
        FakeSormas.me = good
        for flag in ("portHealthUser", "restrictAccessToAssignedEntities"):
            FakeSormas.role = {"uuid": "R", "caption": "X", flag: True}
            self.assertEqual(self.ask(self.WEEK)[0], 403, flag)

    def test_refuses_untrustworthy_counts(self):
        FakeSormas.cases, FakeSormas.ignore_dates = [case(1)], True
        self.assertEqual(self.ask(self.WEEK)[0], 502)

    def test_sormas_problems(self):
        FakeSormas.status = 403
        self.assertEqual(self.ask(self.WEEK)[0], 403)
        FakeSormas.status = 401
        status, text = self.ask(self.WEEK)
        self.assertEqual(status, 502)
        self.assertIn("password", text)

    def test_bad_dates(self):
        for q in ("", "?from=x&to=y", "?from=2026-12-06&to=2026-11-30", "?from=2026-01-01&to=2026-12-31"):
            self.assertEqual(self.ask("/connector/case-counts" + q)[0], 400, q)


if __name__ == "__main__":
    unittest.main()
