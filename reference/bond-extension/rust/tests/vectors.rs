use agent402_bond::{parse_bond_claim, parsed_to_json, verify_bond_claim, Parsed};
use serde_json::{json, Value};

fn vectors() -> Value {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../test-vectors.json");
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

#[test]
fn parse_vectors() {
    let v = vectors();
    for t in v["parse"].as_array().unwrap() {
        assert_eq!(parsed_to_json(&parse_bond_claim(&t["extensions"])), t["expect"], "{}", t["name"]);
    }
}

#[test]
fn bool_version_rejected() {
    let v = vectors();
    let mut b = v["parse"][2]["extensions"]["bond"].clone();
    b["version"] = json!(true);
    match parse_bond_claim(&json!({ "bond": b })) {
        Some(Parsed::Invalid(r)) => assert!(r.contains(&"unsupported bond extension version".to_string())),
        other => panic!("{other:?}"),
    }
}

#[test]
fn verify_vectors() {
    let v = vectors();
    let (prog, mint) = (v["deps"]["v2Program"].as_str().unwrap(), v["deps"]["usdcMint"].as_str().unwrap());
    for t in v["verify"].as_array().unwrap() {
        let Some(Parsed::Claim(c)) = parse_bond_claim(&json!({ "bond": t["claim"] })) else { panic!("claim {}", t["name"]) };
        let mut sent = Value::Null;
        let got = verify_bond_claim(&c, prog, mint, |b| { sent = b.clone(); Ok(t["rpc"].clone()) });
        assert_eq!(got, t["expect"], "{}", t["name"]);
        assert_eq!(sent["method"], "getAccountInfo");
        assert_eq!(sent["params"][1], json!({"encoding": "jsonParsed", "commitment": "confirmed"}));
    }
}

#[test]
fn read_failure() {
    let v = vectors();
    let Some(Parsed::Claim(c)) = parse_bond_claim(&v["parse"][2]["extensions"]) else { panic!() };
    let got = verify_bond_claim(&c, v["deps"]["v2Program"].as_str().unwrap(), v["deps"]["usdcMint"].as_str().unwrap(), |_| Err("timeout".into()));
    assert_eq!(got, json!({"verified": false, "reasons": ["bond account could not be read: timeout"], "coverUsd": null, "reservedForThisPayment": false}));
}
