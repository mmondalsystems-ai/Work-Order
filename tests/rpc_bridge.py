"""
Test helper: a tiny stand-in for Supabase's PostgREST /rest/v1/rpc/<function> endpoint, running the functions
against the LOCAL test database. Lets tests/sync_test.js run the real Apps Script file end to end.
(/__sql is a test-only endpoint to read the database.)
    DATABASE_URL=... python tests/rpc_bridge.py 8799
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg
from psycopg.rows import dict_row

URL = os.environ["DATABASE_URL"]


def run_rpc(fn, args):
    with psycopg.connect(URL, row_factory=dict_row, autocommit=True) as conn:
        row = conn.execute(
            "select pg_get_function_identity_arguments(p.oid) as a from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
            "where n.nspname = 'public' and p.proname = %s", (fn,)).fetchone()
        if not row:
            raise ValueError("function %s does not exist" % fn)
        sig = [a.strip().split(" ", 1) for a in row["a"].split(",") if a.strip()]
        names = {n: t for n, t in sig}
        parts, params = [], []
        for k, v in (args or {}).items():
            t = names.get(k)
            if t is None:
                raise ValueError("unknown argument " + k)
            if t == "jsonb":
                parts.append("%s := %%s::jsonb" % k)
                params.append(json.dumps(v))
            else:
                parts.append("%s := %%s::%s" % (k, t))
                params.append(v)
        res = conn.execute("select %s(%s) as r" % (fn, ", ".join(parts)), params).fetchone()["r"]
        return res


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        try:
            if self.path.startswith("/rest/v1/rpc/"):
                out = run_rpc(self.path.rsplit("/", 1)[1], body)
                code, text = 200, json.dumps(out)
            elif self.path == "/__sql":
                with psycopg.connect(URL, row_factory=dict_row, autocommit=True) as conn:
                    rows = conn.execute(body["sql"]).fetchall()
                code, text = 200, json.dumps(rows, default=str)
            else:
                code, text = 404, "{}"
        except Exception as e:  # noqa
            code, text = 400, json.dumps({"message": str(e)})
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(text.encode())


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 8799), H).serve_forever()
