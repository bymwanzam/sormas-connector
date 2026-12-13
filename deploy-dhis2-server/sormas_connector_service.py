#!/usr/bin/env python3
"""
The server side of the SORMAS Connector app. Runs on the DHIS2 server, behind
nginx, and needs nothing but Python 3.8+.

    browser -> nginx /dhis/sormas-rest/ -> this service -> SORMAS REST API

It does three things:
  * lets in only people who are logged in to DHIS2 and may open the app;
  * adds the SORMAS service account, which no browser ever sees;
  * counts cases. SORMAS case lists hold names, so they are read here, reduced
    to numbers and thrown away. Only the numbers leave this service.

Only the calls listed in READS and WRITES are forwarded. Cases, persons and
everything else in the SORMAS REST API stay out of reach.

Settings (environment variables, see service.env):
  SORMAS_URL          e.g. http://192.168.0.106
  SORMAS_BASIC_AUTH   the service account, base64 of username:password
  DHIS2_URL           address of DHIS2 as people open it, e.g. https://example.org/dhis
  DHIS2_CONNECT       optional host:port to connect to instead of looking DHIS2_URL
                      up, e.g. 127.0.0.1:443 when DHIS2 is on this same server
  REQUIRED_AUTHORITY  DHIS2 authority a user needs (superusers always pass)
  LISTEN              host:port, default 127.0.0.1:8095

Check the SORMAS side without starting it:  sormas_connector_service.py --check
"""

import base64
import binascii
import http.client
import json
import os
import socket
import ssl
import sys
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

READS = {
    "/info/version",
    "/regions/all/0",
    "/districts/all/0",
    "/diseaseconfigurations/diseaseNames",
}
WRITES = {"/regions/push", "/districts/push"}
COUNTS = "/connector/case-counts"

PAGE_SIZE = 2000
MAX_DAYS = 31  # one month is the longest period the app sends
MAX_BODY = 20 * 1024 * 1024


class Problem(Exception):
    """An answer for the browser: HTTP status and a message a person can act on."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def parse_day(text):
    try:
        return date.fromisoformat(text or "")
    except ValueError:
        raise Problem(400, "Give 'from' and 'to' as dates such as 2026-11-30.")


def noon_ms(day):
    """
    Midday UTC as SORMAS expects dates (milliseconds). SORMAS widens the two
    dates to the start and end of their day in its own time zone; midday lands
    on the right day in any zone from UTC-12 to UTC+11.
    """
    return int(datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc).timestamp() * 1000)


def criteria(first, last):
    # No newCaseDateType: SORMAS then uses its "most relevant" date, which is
    # symptom onset, or the report date when no onset is recorded.
    # No relevanceStatus: active and archived cases, never deleted ones.
    return {
        "criteria": {"newCaseDateFrom": noon_ms(first), "newCaseDateTo": noon_ms(last)},
        "sortProperties": [{"propertyName": "uuid", "ascending": True}],
    }


class Sormas:
    def __init__(self, url, basic_auth, timeout=300):
        self.url = url.rstrip("/")
        self.auth = "Basic " + basic_auth
        try:
            self.user = base64.b64decode(basic_auth).decode().partition(":")[0]
        except (binascii.Error, UnicodeDecodeError):
            sys.exit("SORMAS_BASIC_AUTH is not base64 of username:password.")
        self.timeout = timeout

    def call(self, method, path, query="", body=None):
        """Returns (status, content type, body bytes)."""
        target = urlsplit(self.url)
        secure = target.scheme == "https"
        cls = http.client.HTTPSConnection if secure else http.client.HTTPConnection
        conn = cls(target.hostname, target.port or (443 if secure else 80), timeout=self.timeout)
        headers = {"Authorization": self.auth, "Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        try:
            conn.request(method, f"{target.path}/sormas-rest{path}" + (f"?{query}" if query else ""), body, headers)
            res = conn.getresponse()
            return res.status, res.getheader("Content-Type") or "application/json", res.read()
        except socket.timeout:
            raise Problem(504, "SORMAS took too long to answer.")
        except (OSError, http.client.HTTPException):
            raise Problem(502, "SORMAS is not answering.")
        finally:
            conn.close()

    def case_page(self, first, last, offset, size):
        status, _, raw = self.call(
            "POST", "/cases/indexList", f"offset={offset}&size={size}", json.dumps(criteria(first, last)).encode()
        )
        if status == 401:
            raise Problem(502, "SORMAS refused the service account's username or password.")
        if status == 403:
            raise Problem(403, "The SORMAS service account may not read cases. Its role needs the right to view cases.")
        if status != 200:
            raise Problem(502, f"SORMAS answered HTTP {status} when asked for cases.")
        try:
            page = json.loads(raw)
            return page["elements"], int(page["totalElementCount"])
        except (ValueError, KeyError, TypeError):
            raise Problem(502, "SORMAS sent a case list this version of the connector cannot read.")

    def read(self, path, what):
        status, _, raw = self.call("GET", path)
        if status == 401:
            raise Problem(502, "SORMAS refused the service account's username or password.")
        if status == 403:
            raise Problem(403, f"The SORMAS service account may not read {what}. Its role needs the SORMAS_REST right.")
        if status != 200:
            raise Problem(502, f"SORMAS answered HTTP {status} when asked for {what}.")
        try:
            return json.loads(raw)
        except ValueError:
            raise Problem(502, f"SORMAS gave an answer about {what} this connector cannot read.")

    def check_account(self):
        """
        SORMAS quietly leaves out cases its user may not see, so an account
        tied to a region or a disease would give totals that are too low
        without any error. Only an account that sees every case may count.
        """
        users = self.read("/users/all/0", "users")
        me = next((u for u in users if (u.get("userName") or "").lower() == self.user.lower()), None)
        if not me:
            raise Problem(502, "The connector could not check what its SORMAS account may see, so it did not count.")
        advice = " Give it a national role such as National Observer, with no disease limit."
        if me.get("jurisdictionLevel") != "NATION":
            raise Problem(403, "The SORMAS service account does not see the whole country, so totals would be too low." + advice)
        if me.get("limitedDiseases"):
            raise Problem(403, "The SORMAS service account only sees some diseases, so totals would be too low." + advice)
        mine = {role.get("uuid") for role in me.get("userRoles") or []}
        for role in self.read("/userroles/all/0", "user roles"):
            if role.get("uuid") in mine and (role.get("portHealthUser") or role.get("restrictAccessToAssignedEntities")):
                raise Problem(403, f"The SORMAS role {role.get('caption')} does not see every case, so totals would be too low." + advice)

    def check_date_filter(self):
        """If SORMAS ever ignored our dates, every count would be wrong. Ask for a week with no cases."""
        _, total = self.case_page(date(1900, 1, 1), date(1900, 1, 7), 0, 1)
        if total:
            raise Problem(502, "SORMAS did not apply the dates asked for, so the counts cannot be trusted.")

    def count_cases(self, first, last):
        """Cases from `first` to `last`, grouped by everything the app's rules look at."""
        self.check_account()
        self.check_date_filter()
        # The list can shift between pages while people enter cases: every case
        # must turn up exactly once, or it is read again.
        for _ in range(3):
            seen = {}
            offset = 0
            while True:
                elements, total = self.case_page(first, last, offset, PAGE_SIZE)
                for c in elements:
                    seen[c["uuid"]] = (
                        c.get("disease"),
                        # The district responsible for the case.
                        c.get("responsibleDistrictUuid") or c.get("districtUuid"),
                        c.get("caseClassification"),
                        c.get("outcome"),
                    )
                offset += PAGE_SIZE
                if not elements or offset >= total:
                    break
            if len(seen) == total:
                break
        else:
            raise Problem(503, "Cases were being changed in SORMAS while they were counted. Try again.")
        groups = Counter(seen.values())
        return {
            "from": first.isoformat(),
            "to": last.isoformat(),
            "total": total,
            "groups": [
                {"disease": d, "district": u, "caseClassification": c, "outcome": o, "count": n}
                for (d, u, c, o), n in groups.items()
            ],
        }


class Dhis2:
    """Asks DHIS2 who the caller is, with the caller's own session."""

    def __init__(self, url, connect="", authority=""):
        self.url = urlsplit(url.rstrip("/"))
        self.connect = connect
        self.authority = authority

    def _connection(self):
        secure = self.url.scheme == "https"
        host, port = self.url.hostname, self.url.port or (443 if secure else 80)
        if not self.connect:
            cls = http.client.HTTPSConnection if secure else http.client.HTTPConnection
            return cls(host, port, timeout=30)
        to_host, _, to_port = self.connect.partition(":")
        conn = http.client.HTTPConnection(host, port, timeout=30)
        sock = socket.create_connection((to_host, int(to_port or port)), timeout=30)
        if secure:
            # A fixed address on this server or network, whose certificate may be
            # in the name of the public site or self-signed.
            context = ssl.create_default_context()
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            sock = context.wrap_socket(sock, server_hostname=host)
        conn.sock = sock
        return conn

    def authorise(self, cookie, authorization):
        if not cookie and not authorization:
            raise Problem(401, "Log in to DHIS2 first.")
        headers = {
            "Accept": "application/json",
            "Host": self.url.netloc,
            # Makes DHIS2 answer 401 instead of redirecting to its login page.
            "X-Requested-With": "XMLHttpRequest",
        }
        if cookie:
            headers["Cookie"] = cookie
        if authorization:
            headers["Authorization"] = authorization
        conn = None
        try:
            conn = self._connection()
            conn.request("GET", f"{self.url.path}/api/me?fields=username,authorities", headers=headers)
            res = conn.getresponse()
            raw = res.read()
            if res.status in (301, 302, 303, 401, 403):
                raise Problem(401, "Your DHIS2 session has expired. Log in again.")
            if res.status != 200:
                raise Problem(502, f"DHIS2 answered HTTP {res.status} when asked who you are.")
            me = json.loads(raw)
            authorities = me["authorities"]
        except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
            raise Problem(502, "The connector could not check your login with DHIS2.")
        finally:
            if conn:
                conn.close()
        if "ALL" not in authorities and self.authority not in authorities:
            raise Problem(403, "Your DHIS2 account may not use the SORMAS Connector app.")
        return me.get("username")


class Handler(BaseHTTPRequestHandler):
    sormas = None
    dhis2 = None
    protocol_version = "HTTP/1.1"
    server_version = "sormas-connector"
    sys_version = ""

    def reply(self, status, body, content_type="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        # A refused request may leave an unread body behind on the connection.
        self.send_header("Connection", "close")
        self.close_connection = True
        self.end_headers()
        self.wfile.write(body)

    def handle_call(self, method):
        try:
            url = urlsplit(self.path)
            allowed = READS | {COUNTS} if method == "GET" else WRITES
            if url.path not in allowed:
                raise Problem(404, "The SORMAS Connector does not offer this address.")
            self.dhis2.authorise(self.headers.get("Cookie"), self.headers.get("Authorization"))
            if url.path == COUNTS:
                query = parse_qs(url.query)
                first = parse_day(query.get("from", [""])[0])
                last = parse_day(query.get("to", [""])[0])
                if not timedelta(0) <= last - first < timedelta(days=MAX_DAYS):
                    raise Problem(400, f"Ask for between 1 and {MAX_DAYS} days.")
                self.reply(200, json.dumps(self.sormas.count_cases(first, last)).encode())
                return
            body = None
            if method == "POST":
                # Browsers cannot send this type from another site without asking first.
                if (self.headers.get("Content-Type") or "").split(";")[0].strip() != "application/json":
                    raise Problem(415, "Send JSON.")
                length = int(self.headers.get("Content-Length") or 0)
                if length > MAX_BODY:
                    raise Problem(413, "Too much data in one request.")
                body = self.rfile.read(length)
            status, content_type, raw = self.sormas.call(method, url.path, url.query, body)
            if status == 401:
                raise Problem(502, "SORMAS refused the service account's username or password.")
            self.reply(status, raw, content_type)
        except Problem as p:
            self.reply(p.status, json.dumps({"message": p.message}).encode())
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        self.handle_call("GET")

    def do_POST(self):
        self.handle_call("POST")


def from_environment():
    env = os.environ
    missing = [k for k in ("SORMAS_URL", "SORMAS_BASIC_AUTH", "DHIS2_URL") if not env.get(k)]
    if missing:
        sys.exit("Missing settings: " + ", ".join(missing))
    return (
        Sormas(env["SORMAS_URL"], env["SORMAS_BASIC_AUTH"]),
        Dhis2(env["DHIS2_URL"], env.get("DHIS2_CONNECT", ""), env.get("REQUIRED_AUTHORITY", "M_sormasconnector")),
    )


def check(sormas, dhis2):
    """Tries both sides and says in words what works. Prints counts only, never cases."""
    try:
        for path, what in (("/info/version", "version"), ("/regions/all/0", "regions"), ("/districts/all/0", "districts")):
            value = sormas.read(path, what)
            print(f"  SORMAS {what}: {len(value) if isinstance(value, list) else value}")
        today = date.today()
        total = sormas.count_cases(today - timedelta(days=MAX_DAYS - 1), today)["total"]
        print(f"  SORMAS cases in the last {MAX_DAYS} days: {total}")
        try:
            dhis2.authorise("JSESSIONID=connector-check", None)
        except Problem as p:
            if p.status != 401:
                raise
        print("  DHIS2 answers the login check")
    except Problem as p:
        print("  PROBLEM: " + p.message)
        return 1
    return 0


def main():
    Handler.sormas, Handler.dhis2 = from_environment()
    if "--check" in sys.argv:
        sys.exit(check(Handler.sormas, Handler.dhis2))
    host, _, port = os.environ.get("LISTEN", "127.0.0.1:8095").partition(":")
    server = ThreadingHTTPServer((host, int(port)), Handler)
    print(f"SORMAS Connector service listening on {host}:{port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
