"""HTTP layer check (needs the seeded test database from smoke_test.py)."""
import os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("APP_ENV", "dev")
from fastapi.testclient import TestClient
import app as A

c = TestClient(A.app)
r = c.post("/api/woAppGetData", json={"args": [""]})
assert r.status_code == 401, r.status_code
assert c.get("/", follow_redirects=False).status_code in (302, 307)
c.get("/auth/dev?email=req@oswalgroup.net")
r = c.post("/api/woAppGetData", json={"args": [""]})
d = r.json()
assert d["ok"] and d["result"]["user"]["email"] == "req@oswalgroup.net", d
r = c.post("/api/woAppSubmitRequest", json={"args": [{"project": "HO"}]})
assert r.status_code == 400 and r.json()["ok"] is False and "required fields" in r.json()["error"], r.text
assert c.post("/api/nope", json={"args": []}).status_code == 404
assert c.get("/health").json() == {"ok": True}
html = c.get("/").text
assert "/static/shim.js" in html and "WO Approval Tracker" in html
assert c.get("/static/shim.js").status_code == 200
print("HTTP OK")
