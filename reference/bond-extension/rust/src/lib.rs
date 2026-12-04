//! Reference implementation (Rust) of the x402 `extensions.bond` buyer-side check, version 1, scheme agent402-bond-v2.
//!
//! Read only: parses the seller's claim from a 402 answer and reads the bond token account with one Solana RPC call
//! (getAccountInfo, jsonParsed, commitment "confirmed"). Never signs or pays. A claim is never trusted; a verified bond
//! can only remove an *extra* confirmation a buyer added for unbonded sellers, never an existing check or limit.
//! The RPC transport is supplied by the caller (`post`), so this crate has no HTTP dependency.
//! Same results and reason strings as the Python and TypeScript references and `../test-vectors.json`.
//! Internal review only, not independently audited.

use serde_json::{json, Map, Value};

pub mod spec;

pub const SOLANA_MAINNET_CAIP2: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
pub const BOND_READ_COMMITMENT: &str = "confirmed";
const TOKEN_PROGRAMS: [&str; 2] = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BondClaim {
    pub network: String,
    pub program: String,
    pub seller: String,
    pub bond_account: String,
    pub asset_symbol: String,
    pub asset_mint: String,
    pub max_cover: u128,
}

impl BondClaim {
    pub fn to_json(&self) -> Value {
        json!({"version": 1, "scheme": "agent402-bond-v2", "network": self.network, "program": self.program,
               "seller": self.seller, "bondAccount": self.bond_account,
               "asset": {"symbol": self.asset_symbol, "mint": self.asset_mint}, "maxCover": self.max_cover.to_string()})
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Parsed {
    Claim(BondClaim),
    Invalid(Vec<String>),
}

fn is_b58(v: Option<&Value>) -> bool {
    match v.and_then(Value::as_str) {
        Some(s) => (32..=44).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() && !matches!(c, '0' | 'O' | 'I' | 'l')),
        None => false,
    }
}

fn is_pos_dec(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.as_bytes()[0] != b'0' && s.bytes().all(|b| b.is_ascii_digit())
}

/// None when there is no claim; Some(Claim) or Some(Invalid(reasons)) otherwise.
pub fn parse_bond_claim(extensions: &Value) -> Option<Parsed> {
    let ext = extensions.as_object()?;
    let b = ext.get("bond")?;
    let Some(b) = b.as_object() else { return Some(Parsed::Invalid(vec!["bond extension is not an object".into()])) };
    let mut bad: Vec<String> = Vec::new();
    // the number 1 only (not 1.0, not true)
    if !(b.get("version").map_or(false, |v| v.is_u64() && v.as_u64() == Some(1))) {
        bad.push("unsupported bond extension version".into());
    }
    if b.get("scheme").and_then(Value::as_str) != Some("agent402-bond-v2") {
        bad.push("unsupported bond scheme".into());
    }
    if b.get("network").and_then(Value::as_str) != Some(SOLANA_MAINNET_CAIP2) {
        bad.push("bond is not on Solana mainnet".into());
    }
    for k in ["program", "seller", "bondAccount"] {
        if !is_b58(b.get(k)) {
            bad.push(format!("bond {k} is not a base58 address"));
        }
    }
    let asset = b.get("asset").and_then(Value::as_object);
    let asset_ok = asset.map_or(false, |a| a.get("symbol").map_or(false, Value::is_string) && is_b58(a.get("mint")));
    if !asset_ok {
        bad.push("bond asset is missing or malformed".into());
    }
    let mc = b.get("maxCover").and_then(Value::as_str).filter(|s| is_pos_dec(s));
    if mc.is_none() {
        bad.push("bond maxCover is not a positive integer string".into());
    }
    if !bad.is_empty() {
        return Some(Parsed::Invalid(bad));
    }
    let s = |k: &str| b[k].as_str().unwrap_or_default().to_string();
    let a = asset.unwrap();
    Some(Parsed::Claim(BondClaim {
        network: s("network"),
        program: s("program"),
        seller: s("seller"),
        bond_account: s("bondAccount"),
        asset_symbol: a["symbol"].as_str().unwrap_or_default().to_string(),
        asset_mint: a["mint"].as_str().unwrap_or_default().to_string(),
        max_cover: mc.unwrap().parse().unwrap_or(0),
    }))
}

/// Same shape as the vectors: {"claim": {...}} / {"invalid": [...]} / null
pub fn parsed_to_json(p: &Option<Parsed>) -> Value {
    match p {
        None => Value::Null,
        Some(Parsed::Claim(c)) => json!({"claim": c.to_json()}),
        Some(Parsed::Invalid(r)) => json!({"invalid": r}),
    }
}

/// Read the bond token account and compare it with the claim. `post(body)` sends one JSON-RPC request and returns the
/// parsed JSON answer or an error text. `reservedForThisPayment` is always false: a balance read is not cover.
pub fn verify_bond_claim<F>(c: &BondClaim, v2_program: &str, usdc_mint: &str, post: F) -> Value
where
    F: FnOnce(&Value) -> Result<Value, String>,
{
    let mut out = read(c, v2_program, usdc_mint, post);
    out.insert("reservedForThisPayment".into(), Value::Bool(false));
    Value::Object(out)
}

fn fail(reasons: Vec<String>, at: &Map<String, Value>) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("verified".into(), Value::Bool(false));
    m.insert("reasons".into(), json!(reasons));
    m.insert("coverUsd".into(), Value::Null);
    m.extend(at.clone());
    m
}

fn read<F>(c: &BondClaim, v2_program: &str, usdc_mint: &str, post: F) -> Map<String, Value>
where
    F: FnOnce(&Value) -> Result<Value, String>,
{
    let mut reasons: Vec<String> = Vec::new();
    if c.program != v2_program {
        reasons.push("bond program is not the Agent402 Bond v2 program".into());
    }
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo",
                      "params": [c.bond_account, {"encoding": "jsonParsed", "commitment": BOND_READ_COMMITMENT}]});
    let j = match post(&body) {
        Ok(j) => j,
        Err(e) => {
            reasons.push(format!("bond account could not be read: {e}"));
            return fail(reasons, &Map::new());
        }
    };
    let result = j.get("result").filter(|r| r.is_object());
    let mut at = Map::new();
    if let Some(slot) = result.and_then(|r| r.get("context")).and_then(|x| x.get("slot")).and_then(Value::as_u64) {
        if slot <= (1u64 << 53) - 1 {
            at.insert("readAtSlot".into(), json!(slot));
            at.insert("readCommitment".into(), json!(BOND_READ_COMMITMENT));
        }
    }
    let info = result.and_then(|r| r.get("value")).filter(|v| !v.is_null() && v.as_object().map_or(true, |o| !o.is_empty()));
    let Some(info) = info else {
        reasons.push("bond account does not exist".into());
        return fail(reasons, &at);
    };
    let owner = info.get("owner").and_then(Value::as_str).unwrap_or("");
    if !TOKEN_PROGRAMS.contains(&owner) {
        reasons.push("bond account is not a token account".into());
    }
    let p = info.get("data").and_then(|d| d.get("parsed")).and_then(|x| x.get("info")).and_then(Value::as_object).filter(|o| !o.is_empty());
    let Some(p) = p else {
        reasons.push("bond account data could not be parsed".into());
        return fail(reasons, &at);
    };
    if p.get("mint").and_then(Value::as_str) != Some(c.asset_mint.as_str()) {
        reasons.push("bond account holds a different mint than claimed".into());
    }
    if p.get("owner").and_then(Value::as_str) != Some(c.seller.as_str()) {
        reasons.push("bond account does not belong to the claimed seller".into());
    }
    if let Some(state) = p.get("state").and_then(Value::as_str) {
        if !state.is_empty() && state != "initialized" {
            reasons.push(format!("bond account is {state}"));
        }
    }
    let balance: Option<u128> = p
        .get("tokenAmount")
        .and_then(|t| t.get("amount"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse().ok());
    match balance {
        None => reasons.push("bond balance could not be read".into()),
        Some(b) if b < c.max_cover => reasons.push("bond balance is below the claimed maxCover".into()),
        _ => {}
    }
    let ok = reasons.is_empty();
    let mut m = Map::new();
    m.insert("verified".into(), Value::Bool(ok));
    m.insert("reasons".into(), json!(reasons));
    if let Some(b) = balance {
        m.insert("balance".into(), json!(b.to_string()));
    }
    let cover = if ok && c.asset_mint == usdc_mint { json!(c.max_cover as f64 / 1e6) } else { Value::Null };
    m.insert("coverUsd".into(), cover);
    m.extend(at);
    m
}
