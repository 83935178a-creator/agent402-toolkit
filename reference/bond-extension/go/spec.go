package agent402bond

// Spec form of the x402 `bond` extension (`extensions.bond.info`, draft specs/extensions/bond.md), buyer side.
// Read only; results use the spec's error codes and match ../test-vectors-spec.json. A balance read is not cover
// reserved for one payment. Internal review only, not independently audited.

import (
	"encoding/json"
	"math/big"
	"regexp"
)

// SpecFields are the `info` fields, in the order invalid fields are reported.
var SpecFields = []string{"network", "bondProgram", "seller", "bondAccount", "asset", "maxCover"}

var maxCoverPattern = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)

// SpecParsed is either Info (all six fields) or Invalid ("bond_invalid") with the failing field names.
type SpecParsed struct {
	Info    map[string]string
	Invalid string
	Fields  []string
}

// ParseBondInfo returns nil when there is no `bond` in extensions.
func ParseBondInfo(extensions any) *SpecParsed {
	ext, ok := extensions.(map[string]any)
	if !ok {
		return nil
	}
	raw, ok := ext["bond"]
	if !ok {
		return nil
	}
	b, ok := raw.(map[string]any)
	if !ok {
		return &SpecParsed{Invalid: "bond_invalid", Fields: []string{"bond"}}
	}
	info, ok := b["info"].(map[string]any)
	if !ok {
		return &SpecParsed{Invalid: "bond_invalid", Fields: []string{"info"}}
	}
	out := map[string]string{}
	bad := []string{}
	for _, k := range SpecFields {
		s, ok := info[k].(string)
		if !ok || (k == "maxCover" && !maxCoverPattern.MatchString(s)) {
			bad = append(bad, k)
			continue
		}
		out[k] = s
	}
	if len(bad) > 0 {
		return &SpecParsed{Invalid: "bond_invalid", Fields: bad}
	}
	return &SpecParsed{Info: out}
}

// SpecParsedJSON gives the vector shape: {"info": {...}} / {"invalid": "bond_invalid", "fields": [...]} / nil.
func SpecParsedJSON(p *SpecParsed) any {
	switch {
	case p == nil:
		return nil
	case p.Info != nil:
		return map[string]any{"info": p.Info}
	default:
		return map[string]any{"invalid": p.Invalid, "fields": p.Fields}
	}
}

// SpecPolicy is the client's own policy: which networks it can read and which bond programs it trusts.
type SpecPolicy struct {
	SupportedNetworks []string
	TrustedPrograms   []string
	USDCMint          string
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

func specResult(codes []string, extra map[string]any) map[string]any {
	m := map[string]any{"verified": len(codes) == 0, "codes": codes, "coverUsd": nil, "reservedForThisPayment": false}
	if len(codes) > 0 {
		m["code"] = codes[0]
	} else {
		m["code"] = nil
	}
	for k, v := range extra {
		m[k] = v
	}
	return m
}

// VerifyBondInfo checks a parsed info against the policy and, when that passes, reads the bond account once.
func VerifyBondInfo(info map[string]string, policy SpecPolicy, post PostFunc) map[string]any {
	if !contains(policy.SupportedNetworks, info["network"]) {
		return specResult([]string{"bond_network_unsupported"}, nil)
	}
	if !contains(policy.TrustedPrograms, info["bondProgram"]) {
		return specResult([]string{"bond_program_untrusted"}, nil)
	}
	for _, k := range []string{"bondProgram", "seller", "bondAccount", "asset"} {
		if !isB58(info[k]) {
			return specResult([]string{"bond_invalid"}, nil)
		}
	}
	body := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo",
		"params": []any{info["bondAccount"], map[string]any{"encoding": "jsonParsed", "commitment": BondReadCommitment}}}
	answer, err := post(body)
	if err != nil {
		return specResult([]string{"bond_read_failed"}, nil)
	}
	result, ok := obj(answer, "result").(map[string]any)
	if !ok {
		return specResult([]string{"bond_read_failed"}, nil)
	}
	at := map[string]any{}
	if n, ok := obj(obj(result, "context"), "slot").(json.Number); ok && isDigits(n.String()) {
		if v, ok := new(big.Int).SetString(n.String(), 10); ok && v.IsUint64() && v.Uint64() <= maxSafeInteger {
			at["readAtSlot"] = json.Number(n.String())
			at["readCommitment"] = BondReadCommitment
		}
	}
	value := result["value"]
	if m, isMap := value.(map[string]any); value == nil || (isMap && len(m) == 0) {
		return specResult([]string{"bond_account_missing"}, at)
	}
	codes := []string{}
	if owner, _ := obj(value, "owner").(string); !tokenPrograms[owner] {
		codes = append(codes, "bond_not_token_account")
	}
	p, _ := obj(obj(obj(value, "data"), "parsed"), "info").(map[string]any)
	if len(p) == 0 {
		if len(codes) == 0 {
			codes = append(codes, "bond_not_token_account")
		}
		return specResult(codes, at)
	}
	if s, ok := p["mint"].(string); !ok || s != info["asset"] {
		codes = append(codes, "bond_asset_mismatch")
	}
	if s, ok := p["owner"].(string); !ok || s != info["seller"] {
		codes = append(codes, "bond_owner_mismatch")
	}
	state, _ := p["state"].(string)
	delegate, _ := p["delegate"].(string)
	closeAuth, _ := p["closeAuthority"].(string)
	if (state != "" && state != "initialized") || delegate != "" || (closeAuth != "" && closeAuth != info["seller"]) {
		codes = append(codes, "bond_account_state")
	}
	var balance *big.Int
	if s, ok := obj(p["tokenAmount"], "amount").(string); ok && isDigits(s) {
		if v, ok := new(big.Int).SetString(s, 10); ok && v.BitLen() <= 128 {
			balance = v
		}
	}
	if balance == nil {
		if !contains(codes, "bond_not_token_account") {
			codes = append(codes, "bond_not_token_account")
		}
		return specResult(codes, at)
	}
	maxCover, _ := new(big.Int).SetString(info["maxCover"], 10)
	if balance.Cmp(maxCover) < 0 {
		codes = append(codes, "bond_below_max_cover")
	}
	extra := map[string]any{"balance": balance.String()}
	for k, v := range at {
		extra[k] = v
	}
	if len(codes) == 0 && info["asset"] == policy.USDCMint {
		f, _ := new(big.Float).SetInt(maxCover).Float64()
		extra["coverUsd"] = f / 1e6
	}
	return specResult(codes, extra)
}
