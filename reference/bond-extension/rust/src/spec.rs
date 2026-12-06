//! Spec form of the x402 `bond` extension (`extensions.bond.info`, draft specs/extensions/bond.md), buyer side.
//!
//! Read only: never signs or pays. The declaration is untrusted input; every field is checked against client policy or
//! read on chain. A verified bond can only remove an *extra* confirmation a buyer added for unbonded sellers, never a
//! check or limit applied to every payment. A balance read is not cover reserved for one payment. Results use the
//! spec's error codes and match `../test-vectors-spec.json`. Internal review only, not independently audited.

use serde_json::{json, Map, Value};

pub const SPEC_FIELDS: [&str; 6] = ["network", "bondProgram", "seller", "bondAccount", "asset", "maxCover"];
const TOKEN_PROGRAMS: [&str; 2] = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const MAX_SAFE_INTEGER: u64 = (1u64 << 53) - 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpecParsed {
    Info(Map<String, Value>),
    Invalid(Vec<String>),
}

pub struct SpecPolicy<'a> {
    pub supported_networks: &'a [String],
    pub trusted_programs: &'a [String],
    pub usdc_mint: &'a str,
}

fn is_b58(s: &str) -> bool {
    (32..=44).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() && !matches!(c, '0' | 'O' | 'I' | 'l'))
}

fn is_max_cover(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.as_bytes()[0] != b'0' && s.bytes().all(|b| b.is_ascii_digit())
}

/// None when there is no `bond`; Some(Info) with the six fields or Some(Invalid(field names)) otherwise.
pub fn parse_bond_info(extensions: &Value) -> Option<SpecParsed> {
    let b = extensions.as_object()?.get("bond")?;
    let Some(b) = b.as_object() else { return Some(SpecParsed::Invalid(vec!["bond".into()])) };
    let Some(info) = b.get("info").and_then(Value::as_object) else { return Some(SpecParsed::Invalid(vec!["info".into()])) };
    let mut out = Map::new();
    let mut bad = Vec::new();
    for k in SPEC_FIELDS {
        match info.get(k).and_then(Value::as_str) {
            Some(s) if k != "maxCover" || is_max_cover(s) => {
                out.insert(k.to_string(), Value::String(s.to_string()));
            }
            _ => bad.push(k.to_string()),
        }
    }
    Some(if bad.is_empty() { SpecParsed::Info(out) } else { SpecParsed::Invalid(bad) })
}

/// Vector shape: {"info": {...}} / {"invalid": "bond_invalid", "fields": [...]} / null
pub fn spec_parsed_to_json(p: &Option<SpecParsed>) -> Value {
    match p {
        None => Value::Null,
        Some(SpecParsed::Info(i)) => json!({ "info": i }),
        Some(SpecParsed::Invalid(f)) => json!({"invalid": "bond_invalid", "fields": f}),
    }
}

fn result(codes: Vec<&str>, extra: Map<String, Value>) -> Value {
    let mut m = Map::new();
    m.insert("verified".into(), Value::Bool(codes.is_empty()));
    m.insert("code".into(), codes.first().map_or(Value::Null, |c| json!(c)));
    m.insert("codes".into(), json!(codes));
    m.insert("coverUsd".into(), Value::Null);
    m.extend(extra);
    m.insert("reservedForThisPayment".into(), Value::Bool(false));
    Value::Object(m)
}

/// Check a parsed info against the policy and, when that passes, read the bond account once with `post(body)`.
pub fn verify_bond_info<F>(info: &Map<String, Value>, policy: &SpecPolicy, post: F) -> Value
where
    F: FnOnce(&Value) -> Result<Value, String>,
{
    let f = |k: &str| info.get(k).and_then(Value::as_str).unwrap_or("");
    if !policy.supported_networks.iter().any(|n| n == f("network")) {
        return result(vec!["bond_network_unsupported"], Map::new());
    }
    if !policy.trusted_programs.iter().any(|p| p == f("bondProgram")) {
        return result(vec!["bond_program_untrusted"], Map::new());
    }
    if !["bondProgram", "seller", "bondAccount", "asset"].iter().all(|k| is_b58(f(k))) {
        return result(vec!["bond_invalid"], Map::new());
    }
    let max_cover: u128 = match f("maxCover").parse() {
        Ok(v) if is_max_cover(f("maxCover")) => v,
        _ => return result(vec!["bond_invalid"], Map::new()),
    };
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo",
                      "params": [f("bondAccount"), {"encoding": "jsonParsed", "commitment": "confirmed"}]});
    let Ok(answer) = post(&body) else { return result(vec!["bond_read_failed"], Map::new()) };
    let Some(res) = answer.get("result").and_then(Value::as_object) else { return result(vec!["bond_read_failed"], Map::new()) };
    let mut at = Map::new();
    if let Some(slot) = res.get("context").and_then(|c| c.get("slot")).and_then(Value::as_u64) {
        if slot <= MAX_SAFE_INTEGER {
            at.insert("readAtSlot".into(), json!(slot));
            at.insert("readCommitment".into(), json!("confirmed"));
        }
    }
    let value = res.get("value").unwrap_or(&Value::Null);
    if value.is_null() || value.as_object().map_or(false, Map::is_empty) {
        return result(vec!["bond_account_missing"], at);
    }
    let mut codes: Vec<&str> = Vec::new();
    if !value.get("owner").and_then(Value::as_str).map_or(false, |o| TOKEN_PROGRAMS.contains(&o)) {
        codes.push("bond_not_token_account");
    }
    let p = value.get("data").and_then(|d| d.get("parsed")).and_then(|x| x.get("info")).and_then(Value::as_object).filter(|o| !o.is_empty());
    let Some(p) = p else {
        if codes.is_empty() {
            codes.push("bond_not_token_account");
        }
        return result(codes, at);
    };
    if p.get("mint").and_then(Value::as_str) != Some(f("asset")) {
        codes.push("bond_asset_mismatch");
    }
    if p.get("owner").and_then(Value::as_str) != Some(f("seller")) {
        codes.push("bond_owner_mismatch");
    }
    let state = p.get("state").and_then(Value::as_str).unwrap_or("");
    let delegate = p.get("delegate").and_then(Value::as_str).unwrap_or("");
    let close = p.get("closeAuthority").and_then(Value::as_str).unwrap_or("");
    if (!state.is_empty() && state != "initialized") || !delegate.is_empty() || (!close.is_empty() && close != f("seller")) {
        codes.push("bond_account_state");
    }
    let balance: Option<u128> = p
        .get("tokenAmount")
        .and_then(|t| t.get("amount"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse().ok());
    let Some(balance) = balance else {
        if !codes.contains(&"bond_not_token_account") {
            codes.push("bond_not_token_account");
        }
        return result(codes, at);
    };
    if balance < max_cover {
        codes.push("bond_below_max_cover");
    }
    let mut extra = Map::new();
    extra.insert("balance".into(), json!(balance.to_string()));
    if codes.is_empty() && f("asset") == policy.usdc_mint {
        extra.insert("coverUsd".into(), json!(max_cover as f64 / 1e6));
    }
    extra.extend(at);
    result(codes, extra)
}
