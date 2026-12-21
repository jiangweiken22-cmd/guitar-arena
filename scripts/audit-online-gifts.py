#!/usr/bin/env python3
"""Read production gift rules with credentials supplied on stdin, never argv/logs.

Input: {"accounts": [{"username": "…", "password": "…"}], "base": "…"}
Cookie jars stay in memory. Output omits credentials, cookies, and secret config fields.
"""
import datetime
import http.cookiejar
import json
from pathlib import Path
import sys
import urllib.error
import urllib.request


def authenticated_client(base, username, password):
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def call(path, method="GET", body=None, *, idempotency_key=None, timeout=25):
        headers = {} if body is None else {"content-type": "application/json"}
        if idempotency_key is not None:
            headers["Idempotency-Key"] = str(idempotency_key)
        request = urllib.request.Request(
            base + path, method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers=headers,
        )
        try:
            with opener.open(request, timeout=timeout) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as response:
            return response.code, json.load(response)

    status, _ = call("/api/v1/auth/login", "POST", {"username": username, "password": password})
    return status, call


def audit(payload):
    base = payload.get("base", "https://lianjita.com").rstrip("/")
    results = {"checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(), "base": base, "accounts": []}
    for account in payload["accounts"]:
        status, call = authenticated_client(base, account["username"], account["password"])
        view = {"username": account["username"], "loginStatus": status, "reads": {}}
        if status == 200:
            for name, path in [("catalog", "/api/v1/catalog"), ("family", "/api/v1/family-gifts"), ("teacher", "/api/v1/teacher/todos"), ("admin", "/api/v1/admin/rewards/redemptions")]:
                code, data = call(path)
                safe = {"error": data.get("error")} if code != 200 else (
                    {"gifts": data.get("gifts")} if name == "catalog" else
                    {"gifts": data.get("gifts"), "points": data.get("points"), "redemptionCount": len(data.get("redemptions", []))} if name == "family" else
                    {"counts": data.get("counts")} if name == "teacher" else
                    {"redemptionCount": len(data.get("redemptions", []))}
                )
                view["reads"][name] = {"status": code, "data": safe}
            code, config = call("/api/v1/admin/config")
            if code == 200:
                allow = {"kimi.model", "kimi.visionModel", "minimax.imageModel"}
                view["models"] = {"revision": config.get("revision"), "fields": [
                    {key: field.get(key) for key in ["key", "value", "source", "envForced"]}
                    for group in config.get("groups", []) for field in group.get("fields", [])
                    if field.get("key") in allow
                ]}
        results["accounts"].append(view)
    return results


if __name__ == "__main__":
    result = audit(json.load(sys.stdin))
    rendered = json.dumps(result, ensure_ascii=False, indent=2)
    folder = Path("output/gift-chain-audit-20261010")
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "online-safe-audit.json").write_text(rendered)
    print(rendered)
