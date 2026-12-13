"""Calls to a model deployed on Azure AI Foundry (gf-foundry-0057b8), through its OpenAI v1 API.

The key comes from AZURE_OPENAI_API_KEY, or else from `az cognitiveservices account keys list`
at first use; it is never printed or written anywhere.
"""
import json, os, subprocess, time, urllib.request, urllib.error

ENDPOINT = os.environ.get("FOUNDRY_ENDPOINT", "https://gf-foundry-0057b8.cognitiveservices.azure.com/")
RESOURCE = ("gf-foundry", "gf-foundry-0057b8")
_key = None


def key() -> str:
    global _key
    if _key is None:
        _key = os.environ.get("AZURE_OPENAI_API_KEY") or subprocess.run(
            ["az", "cognitiveservices", "account", "keys", "list", "-g", RESOURCE[0], "-n", RESOURCE[1],
             "--query", "key1", "-o", "tsv"], capture_output=True, text=True, check=True).stdout.strip()
    return _key


def chat(model: str, messages: list, schema: dict | None = None, retries: int = 6, **extra) -> dict:
    """One chat completion. With `schema`, the reply is constrained to that JSON schema and
    returned parsed. Retries 429 and 5xx with backoff."""
    body = {"model": model, "messages": messages, **extra}
    if schema:
        body["response_format"] = {"type": "json_schema", "json_schema": {"name": "out", "strict": True, "schema": schema}}
    data = json.dumps(body).encode()
    for attempt in range(retries):
        req = urllib.request.Request(ENDPOINT + "openai/v1/chat/completions", data=data,
                                     headers={"api-key": key(), "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                out = json.loads(r.read())
            msg = out["choices"][0]["message"]["content"]
            return {"content": json.loads(msg) if schema else msg, "usage": out.get("usage", {})}
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(min(60, 2 ** attempt * 2))
                continue
            raise RuntimeError(f"{e.code}: {e.read()[:300]!r}") from None
    raise RuntimeError("retries exhausted")
