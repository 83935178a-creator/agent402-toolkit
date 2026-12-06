"""Spec form of the x402 `bond` extension (`extensions.bond.info`, draft specs/extensions/bond.md), buyer side.

Read only: never signs or pays. The declaration is untrusted input; every field is checked against client policy or
read on chain. A verified bond can only remove an *extra* confirmation a buyer added for unbonded sellers, never a check
or limit applied to every payment. A balance read is not cover reserved for one payment. Results use the spec's error
codes and match ../../test-vectors-spec.json. Standard library only. Internal review only, not independently audited.
"""
from __future__ import annotations

import json
import re
import urllib.request
from typing import Any, Callable, Iterable, Optional

__all__ = ["FIELDS", "parse_bond_info", "verify_bond_info", "http_post"]

FIELDS = ("network", "bondProgram", "seller", "bondAccount", "asset", "maxCover")
SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
TOKEN_PROGRAMS = ("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")
COMMITMENT = "confirmed"
_B58 = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")
_DEC = re.compile(r"^[1-9][0-9]{0,19}$")
_DIGITS = re.compile(r"^[0-9]+$")
_MAX_SAFE = 2**53 - 1


def parse_bond_info(extensions: Any) -> Optional[dict]:
    """None when there is no `bond`; {"info": {...}} or {"invalid": "bond_invalid", "fields": [...]} otherwise."""
    if not isinstance(extensions, dict) or "bond" not in extensions:
        return None
    b = extensions["bond"]
    if not isinstance(b, dict):
        return {"invalid": "bond_invalid", "fields": ["bond"]}
    info = b.get("info")
    if not isinstance(info, dict):
        return {"invalid": "bond_invalid", "fields": ["info"]}
    bad = [k for k in FIELDS if not isinstance(info.get(k), str)
           or (k == "maxCover" and not _DEC.fullmatch(info[k]))]
    if bad:
        return {"invalid": "bond_invalid", "fields": bad}
    return {"info": {k: info[k] for k in FIELDS}}


def http_post(rpc_url: str, timeout: float = 10.0) -> Callable[[dict], Any]:
    def post(body: dict) -> Any:
        req = urllib.request.Request(rpc_url, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 (caller chooses the RPC URL)
            return json.loads(r.read(1 << 20))
    return post


def _result(codes: list, extra: Optional[dict] = None) -> dict:
    r = {"verified": not codes, "code": codes[0] if codes else None, "codes": codes}
    r.update(extra or {})
    r.setdefault("coverUsd", None)
    # keep key order stable: verified, code, codes, balance?, coverUsd, readAtSlot?, readCommitment?
    order = ["verified", "code", "codes", "balance", "coverUsd", "readAtSlot", "readCommitment"]
    out = {k: r[k] for k in order if k in r}
    out["reservedForThisPayment"] = False
    return out


def verify_bond_info(info: dict, trusted_programs: Iterable[str], usdc_mint: str, post: Callable[[dict], Any],
                     supported_networks: Iterable[str] = (SOLANA_MAINNET_CAIP2,)) -> dict:
    """Check a parsed `info` against client policy and the chain. `post(body)` sends one JSON-RPC request."""
    if info["network"] not in set(supported_networks):
        return _result(["bond_network_unsupported"])
    if info["bondProgram"] not in set(trusted_programs):
        return _result(["bond_program_untrusted"])
    if not all(_B58.fullmatch(info[k]) for k in ("bondProgram", "seller", "bondAccount", "asset")):
        return _result(["bond_invalid"])
    body = {"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo",
            "params": [info["bondAccount"], {"encoding": "jsonParsed", "commitment": COMMITMENT}]}
    try:
        answer = post(body)
    except Exception:  # noqa: BLE001 — any transport failure is retryable
        return _result(["bond_read_failed"])
    result = answer.get("result") if isinstance(answer, dict) else None
    if not isinstance(result, dict):
        return _result(["bond_read_failed"])
    at: dict = {}
    slot = result.get("context", {}).get("slot") if isinstance(result.get("context"), dict) else None
    if type(slot) is int and 0 <= slot <= _MAX_SAFE:
        at = {"readAtSlot": slot, "readCommitment": COMMITMENT}
    value = result.get("value")
    if value is None or value == {}:
        return _result(["bond_account_missing"], at)
    codes: list = []
    if not isinstance(value, dict) or value.get("owner") not in TOKEN_PROGRAMS:
        codes.append("bond_not_token_account")
    data = value.get("data") if isinstance(value, dict) else None
    parsed = data.get("parsed") if isinstance(data, dict) else None
    p = parsed.get("info") if isinstance(parsed, dict) else None
    if not isinstance(p, dict) or not p:
        return _result(codes or ["bond_not_token_account"], at)
    if p.get("mint") != info["asset"]:
        codes.append("bond_asset_mismatch")
    if p.get("owner") != info["seller"]:
        codes.append("bond_owner_mismatch")
    state = p.get("state")
    delegate, close = p.get("delegate"), p.get("closeAuthority")
    if ((isinstance(state, str) and state not in ("", "initialized"))
            or (isinstance(delegate, str) and delegate)
            or (isinstance(close, str) and close and close != info["seller"])):
        codes.append("bond_account_state")
    ta = p.get("tokenAmount")
    amount = ta.get("amount") if isinstance(ta, dict) else None
    balance = int(amount) if isinstance(amount, str) and _DIGITS.fullmatch(amount) and len(amount) <= 39 else None
    if balance is not None and balance >= 2**128:
        balance = None
    if balance is None:
        if "bond_not_token_account" not in codes:
            codes.append("bond_not_token_account")
        return _result(codes, at)
    if balance < int(info["maxCover"]):
        codes.append("bond_below_max_cover")
    extra = {"balance": str(balance), **at}
    if not codes and info["asset"] == usdc_mint:
        extra["coverUsd"] = int(info["maxCover"]) / 1e6
    return _result(codes, extra)
