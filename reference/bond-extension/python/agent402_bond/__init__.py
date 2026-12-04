"""Reference implementation (Python) of the x402 `extensions.bond` buyer-side check, version 1, scheme agent402-bond-v2.

Read only: parses the seller's claim from a 402 answer and reads the bond token account with one Solana RPC call
(getAccountInfo, jsonParsed, commitment "confirmed"). Never signs or pays. A claim is never trusted; a verified bond
can only remove an *extra* confirmation a buyer added for unbonded sellers, never an existing check or limit.
Standard library only. Internal review only, not independently audited.
"""
from __future__ import annotations

import json
import re
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Optional

__all__ = ["BondClaim", "parse_bond_claim", "verify_bond_claim", "SOLANA_MAINNET_CAIP2", "BOND_READ_COMMITMENT"]

SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
BOND_READ_COMMITMENT = "confirmed"
_B58 = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")
_DEC = re.compile(r"^[1-9]\d{0,19}$")
_TOKEN_PROGRAMS = {"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}


@dataclass(frozen=True)
class BondClaim:
    program: str
    seller: str
    bond_account: str
    asset_symbol: str
    asset_mint: str
    max_cover: int
    network: str

    def to_json(self) -> dict:
        return {"version": 1, "scheme": "agent402-bond-v2", "network": self.network, "program": self.program,
                "seller": self.seller, "bondAccount": self.bond_account,
                "asset": {"symbol": self.asset_symbol, "mint": self.asset_mint}, "maxCover": str(self.max_cover)}


def _is_b58(v: Any) -> bool:
    return isinstance(v, str) and bool(_B58.fullmatch(v))


def parse_bond_claim(extensions: Any) -> Optional[dict]:
    """None when there is no claim; {"claim": BondClaim} or {"invalid": [reasons]} otherwise."""
    if not isinstance(extensions, dict):
        return None
    if "bond" not in extensions:
        return None
    b = extensions["bond"]
    if not isinstance(b, dict):
        return {"invalid": ["bond extension is not an object"]}
    bad: list[str] = []
    # bool is an int in Python; version must be the number 1
    if not (type(b.get("version")) is int and b.get("version") == 1):
        bad.append("unsupported bond extension version")
    if b.get("scheme") != "agent402-bond-v2":
        bad.append("unsupported bond scheme")
    if b.get("network") != SOLANA_MAINNET_CAIP2:
        bad.append("bond is not on Solana mainnet")
    for k in ("program", "seller", "bondAccount"):
        if not _is_b58(b.get(k)):
            bad.append(f"bond {k} is not a base58 address")
    asset = b.get("asset")
    if not isinstance(asset, dict) or not isinstance(asset.get("symbol"), str) or not _is_b58(asset.get("mint")):
        bad.append("bond asset is missing or malformed")
    mc = b.get("maxCover")
    if not isinstance(mc, str) or not _DEC.fullmatch(mc):
        bad.append("bond maxCover is not a positive integer string")
    if bad:
        return {"invalid": bad}
    return {"claim": BondClaim(program=b["program"], seller=b["seller"], bond_account=b["bondAccount"],
                               asset_symbol=asset["symbol"], asset_mint=asset["mint"], max_cover=int(mc), network=b["network"])}


RpcPost = Callable[[str, dict], dict]


def _default_post(url: str, body: dict) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"content-type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=15) as r:  # noqa: S310 (caller supplies the RPC URL)
        return json.loads(r.read().decode())


def verify_bond_claim(claim: BondClaim, *, rpc_url: str, v2_program: str, usdc_mint: str, post: RpcPost = _default_post) -> dict:
    """Read the bond token account and compare it with the claim. Same result shape and reason strings as the
    TypeScript implementation (camelCase keys). `reservedForThisPayment` is always False: a balance read is not cover."""
    out = _read(claim, rpc_url, v2_program, usdc_mint, post)
    out["reservedForThisPayment"] = False
    return out


def _read(c: BondClaim, rpc_url: str, v2_program: str, usdc_mint: str, post: RpcPost) -> dict:
    reasons: list[str] = []
    if c.program != v2_program:
        reasons.append("bond program is not the Agent402 Bond v2 program")
    at: dict = {}
    try:
        j = post(rpc_url, {"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo",
                           "params": [c.bond_account, {"encoding": "jsonParsed", "commitment": BOND_READ_COMMITMENT}]})
        result = j.get("result") if isinstance(j, dict) else None
        info = result.get("value") if isinstance(result, dict) else None
        ctx = result.get("context") if isinstance(result, dict) else None
        slot = ctx.get("slot") if isinstance(ctx, dict) else None
        if type(slot) is int and 0 <= slot <= 2**53 - 1:
            at = {"readAtSlot": slot, "readCommitment": BOND_READ_COMMITMENT}
    except Exception as e:  # network, JSON, anything: the read failed
        return {"verified": False, "reasons": reasons + [f"bond account could not be read: {e}"], "coverUsd": None}
    if not info:
        return {"verified": False, "reasons": reasons + ["bond account does not exist"], "coverUsd": None, **at}
    if info.get("owner") not in _TOKEN_PROGRAMS:
        reasons.append("bond account is not a token account")
    p = (((info.get("data") or {}) if isinstance(info.get("data"), dict) else {}).get("parsed") or {})
    p = p.get("info") if isinstance(p, dict) else None
    if not isinstance(p, dict) or not p:
        return {"verified": False, "reasons": reasons + ["bond account data could not be parsed"], "coverUsd": None, **at}
    if p.get("mint") != c.asset_mint:
        reasons.append("bond account holds a different mint than claimed")
    if p.get("owner") != c.seller:
        reasons.append("bond account does not belong to the claimed seller")
    if p.get("state") and p.get("state") != "initialized":
        reasons.append(f"bond account is {p.get('state')}")
    amt = (p.get("tokenAmount") or {}).get("amount") if isinstance(p.get("tokenAmount"), dict) else None
    balance = int(amt) if isinstance(amt, str) and re.fullmatch(r"\d+", amt) else None
    if balance is None:
        reasons.append("bond balance could not be read")
    elif balance < c.max_cover:
        reasons.append("bond balance is below the claimed maxCover")
    is_usdc = c.asset_mint == usdc_mint
    out: dict = {"verified": not reasons, "reasons": reasons}
    if balance is not None:
        out["balance"] = str(balance)
    out["coverUsd"] = (c.max_cover / 1e6) if (is_usdc and not reasons) else None
    out.update(at)
    return out
