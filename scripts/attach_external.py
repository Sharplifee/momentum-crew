"""Release a processed build to the external TestFlight group automatically.

Apple never adds new builds to external groups by itself, so without this the
public TestFlight link keeps serving the old build. Connor directed (2026-11-26)
that every new build go to testers automatically. Runs on GitHub's Ubuntu
runners with the App Store Connect API key from repo secrets — no Mac.
"""
import base64, json, os, sys, time, urllib.request, urllib.error
import jwt  # PyJWT

APP_ID = os.environ.get("ASC_APP_ID", "6796900378")
GROUP = os.environ.get("EXTERNAL_GROUP", "Momentum Crew — Field")
WANT = (os.environ.get("BUILD_NUMBER") or "").strip()
if not WANT:
    # Release exactly the build this commit produced — Apple can take minutes
    # to list a fresh upload, and "newest listed" would pick the previous one.
    try:
        WANT = str(json.load(open("app.json"))["expo"]["ios"]["buildNumber"])
    except Exception:
        WANT = ""

def token():
    key = base64.b64decode(os.environ["KEY_P8"]).decode()
    now = int(time.time())
    return jwt.encode({"iss": os.environ["ISSUER"], "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"},
                      key, algorithm="ES256", headers={"kid": os.environ["KEY_ID"], "typ": "JWT"})

def call(method, path, body=None):
    req = urllib.request.Request("https://api.appstoreconnect.apple.com" + path, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")

st, groups = call("GET", f"/v1/apps/{APP_ID}/betaGroups?limit=50")
group = next((g for g in groups.get("data", []) if g["attributes"]["name"] == GROUP), None)
if not group:
    sys.exit(f"group {GROUP!r} not found (HTTP {st}): {[g['attributes']['name'] for g in groups.get('data', [])]}")

for _ in range(100):  # Apple processing usually takes 5-20 minutes
    st, builds = call("GET", f"/v1/builds?filter[app]={APP_ID}&sort=-uploadedDate&limit=10")
    cands = [b for b in builds.get("data", []) if not WANT or b["attributes"]["version"] == WANT]
    b = cands[0] if cands else None
    state = b and b["attributes"]["processingState"]
    if state == "VALID":
        break
    if state in ("FAILED", "INVALID"):
        sys.exit(f"build {b['attributes']['version']} processing {state}")
    print(f"waiting for build {WANT or 'latest'}: {state}", flush=True)
    time.sleep(30)
else:
    sys.exit("build never finished processing")

num, bid = b["attributes"]["version"], b["id"]

# Export compliance: the app uses only standard HTTPS, so no non-exempt encryption.
if b["attributes"].get("usesNonExemptEncryption") is None:
    st, _ = call("PATCH", f"/v1/builds/{bid}", {"data": {"type": "builds", "id": bid, "attributes": {"usesNonExemptEncryption": False}}})
    print(f"export compliance set for build {num}: HTTP {st}")

st, r = call("POST", f"/v1/betaGroups/{group['id']}/relationships/builds", {"data": [{"type": "builds", "id": bid}]})
print(f"add build {num} to {GROUP!r}: HTTP {st}")
if st not in (204, 409):
    sys.exit(json.dumps(r)[:500])

st, r = call("POST", "/v1/betaAppReviewSubmissions",
             {"data": {"type": "betaAppReviewSubmissions", "relationships": {"build": {"data": {"type": "builds", "id": bid}}}}})
print(f"beta review submission for build {num}: HTTP {st}" + ("" if st < 300 else " " + json.dumps(r)[:400]))
if st >= 300 and st != 409 and not any(k in json.dumps(r).upper() for k in ("ALREADY", "INVALID_QC_STATE")):
    sys.exit(1)
