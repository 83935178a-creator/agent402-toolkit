// Package agent402bond is the reference implementation (Go) of the x402 `extensions.bond` buyer-side check,
// version 1, scheme agent402-bond-v2.
//
// Read only: it parses the seller's claim from a 402 answer and reads the bond token account with one Solana RPC
// call (getAccountInfo, jsonParsed, commitment "confirmed"). It never signs or pays. A claim is never trusted; a
// verified bond can only remove an *extra* confirmation a buyer added for unbonded sellers, never an existing check
// or limit. Standard library only. Same results and reason strings as the Python, TypeScript and Rust references and
// ../test-vectors.json. Internal review only, not independently audited.
package agent402bond

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"time"
)

const (
	SolanaMainnetCAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
	BondReadCommitment = "confirmed"
	scheme             = "agent402-bond-v2"
	maxSafeInteger     = uint64(1)<<53 - 1
)

var tokenPrograms = map[string]bool{
	"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA": true,
	"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb": true,
}

// BondClaim is a parsed, well-formed seller claim. It is not yet verified.
type BondClaim struct {
	Network     string
	Program     string
	Seller      string
	BondAccount string
	AssetSymbol string
	AssetMint   string
	MaxCover    *big.Int
}

// JSON returns the claim in the wire shape of the extension.
func (c *BondClaim) JSON() map[string]any {
	return map[string]any{
		"version": json.Number("1"), "scheme": scheme, "network": c.Network, "program": c.Program,
		"seller": c.Seller, "bondAccount": c.BondAccount,
		"asset":    map[string]any{"symbol": c.AssetSymbol, "mint": c.AssetMint},
		"maxCover": c.MaxCover.String(),
	}
}

// Parsed is either a well-formed Claim or the list of reasons it is Invalid.
type Parsed struct {
	Claim   *BondClaim
	Invalid []string
}

// DecodeJSON decodes JSON keeping numbers as json.Number, so that 1 and 1.0 stay different (only 1 is accepted).
func DecodeJSON(data []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, err
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, errors.New("trailing data after JSON value")
	}
	return v, nil
}

func isB58(v any) bool {
	s, ok := v.(string)
	if !ok || len(s) < 32 || len(s) > 44 {
		return false
	}
	for _, r := range s {
		isAlnum := (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
		if !isAlnum || r == '0' || r == 'O' || r == 'I' || r == 'l' {
			return false
		}
	}
	return true
}

func isPosDec(s string) bool {
	if len(s) == 0 || len(s) > 20 || s[0] == '0' {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// ParseBondClaim reads `extensions.bond` from a decoded 402 answer (use DecodeJSON). It returns nil when there is no
// claim, otherwise a Parsed with either Claim or Invalid set.
func ParseBondClaim(extensions any) *Parsed {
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
		return &Parsed{Invalid: []string{"bond extension is not an object"}}
	}
	bad := []string{}
	// the number 1 only (not 1.0, not true, not "1")
	if n, ok := b["version"].(json.Number); !ok || n.String() != "1" {
		bad = append(bad, "unsupported bond extension version")
	}
	if s, _ := b["scheme"].(string); s != scheme {
		bad = append(bad, "unsupported bond scheme")
	}
	if s, _ := b["network"].(string); s != SolanaMainnetCAIP2 {
		bad = append(bad, "bond is not on Solana mainnet")
	}
	for _, k := range []string{"program", "seller", "bondAccount"} {
		if !isB58(b[k]) {
			bad = append(bad, fmt.Sprintf("bond %s is not a base58 address", k))
		}
	}
	asset, _ := b["asset"].(map[string]any)
	symbol, symOK := asset["symbol"].(string)
	if asset == nil || !symOK || !isB58(asset["mint"]) {
		bad = append(bad, "bond asset is missing or malformed")
	}
	mc, mcOK := b["maxCover"].(string)
	if !mcOK || !isPosDec(mc) {
		bad = append(bad, "bond maxCover is not a positive integer string")
	}
	if len(bad) > 0 {
		return &Parsed{Invalid: bad}
	}
	maxCover, _ := new(big.Int).SetString(mc, 10)
	str := func(k string) string { s, _ := b[k].(string); return s }
	mint, _ := asset["mint"].(string)
	return &Parsed{Claim: &BondClaim{
		Network: str("network"), Program: str("program"), Seller: str("seller"), BondAccount: str("bondAccount"),
		AssetSymbol: symbol, AssetMint: mint, MaxCover: maxCover,
	}}
}

// ParsedJSON gives the same shape as the vectors: {"claim": {...}} / {"invalid": [...]} / nil.
func ParsedJSON(p *Parsed) any {
	switch {
	case p == nil:
		return nil
	case p.Claim != nil:
		return map[string]any{"claim": p.Claim.JSON()}
	default:
		return map[string]any{"invalid": p.Invalid}
	}
}

// PostFunc sends one JSON-RPC request body and returns the decoded answer (decoded with DecodeJSON) or an error.
type PostFunc func(body map[string]any) (any, error)

// HTTPPost returns a PostFunc that sends the request to rpcURL with net/http.
func HTTPPost(rpcURL string, timeout time.Duration) PostFunc {
	client := &http.Client{Timeout: timeout}
	return func(body map[string]any) (any, error) {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		resp, err := client.Post(rpcURL, "application/json", bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("RPC HTTP %d", resp.StatusCode)
		}
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		if err != nil {
			return nil, err
		}
		return DecodeJSON(raw)
	}
}

// VerifyBondClaim reads the bond token account and compares it with the claim. reservedForThisPayment is always
// false: a balance read is not cover.
func VerifyBondClaim(c *BondClaim, v2Program, usdcMint string, post PostFunc) map[string]any {
	out := read(c, v2Program, usdcMint, post)
	out["reservedForThisPayment"] = false
	return out
}

func fail(reasons []string, at map[string]any) map[string]any {
	m := map[string]any{"verified": false, "reasons": reasons, "coverUsd": nil}
	for k, v := range at {
		m[k] = v
	}
	return m
}

func obj(v any, k string) any {
	if m, ok := v.(map[string]any); ok {
		return m[k]
	}
	return nil
}

func read(c *BondClaim, v2Program, usdcMint string, post PostFunc) map[string]any {
	reasons := []string{}
	if c.Program != v2Program {
		reasons = append(reasons, "bond program is not the Agent402 Bond v2 program")
	}
	body := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "getAccountInfo",
		"params": []any{c.BondAccount, map[string]any{"encoding": "jsonParsed", "commitment": BondReadCommitment}}}
	j, err := post(body)
	if err != nil {
		reasons = append(reasons, "bond account could not be read: "+err.Error())
		return fail(reasons, map[string]any{})
	}
	result, _ := obj(j, "result").(map[string]any)
	at := map[string]any{}
	if n, ok := obj(obj(result, "context"), "slot").(json.Number); ok {
		var slot uint64
		if _, err := fmt.Sscan(n.String(), &slot); err == nil && isDigits(n.String()) && slot <= maxSafeInteger {
			at["readAtSlot"] = json.Number(n.String())
			at["readCommitment"] = BondReadCommitment
		}
	}
	info := obj(result, "value")
	if m, isMap := info.(map[string]any); info == nil || (isMap && len(m) == 0) {
		reasons = append(reasons, "bond account does not exist")
		return fail(reasons, at)
	}
	if owner, _ := obj(info, "owner").(string); !tokenPrograms[owner] {
		reasons = append(reasons, "bond account is not a token account")
	}
	p, _ := obj(obj(obj(info, "data"), "parsed"), "info").(map[string]any)
	if len(p) == 0 {
		reasons = append(reasons, "bond account data could not be parsed")
		return fail(reasons, at)
	}
	if s, ok := p["mint"].(string); !ok || s != c.AssetMint {
		reasons = append(reasons, "bond account holds a different mint than claimed")
	}
	if s, ok := p["owner"].(string); !ok || s != c.Seller {
		reasons = append(reasons, "bond account does not belong to the claimed seller")
	}
	if state, ok := p["state"].(string); ok && state != "" && state != "initialized" {
		reasons = append(reasons, "bond account is "+state)
	}
	var balance *big.Int
	if s, ok := obj(p["tokenAmount"], "amount").(string); ok && isDigits(s) {
		if v, ok := new(big.Int).SetString(s, 10); ok && v.BitLen() <= 128 {
			balance = v
		}
	}
	switch {
	case balance == nil:
		reasons = append(reasons, "bond balance could not be read")
	case balance.Cmp(c.MaxCover) < 0:
		reasons = append(reasons, "bond balance is below the claimed maxCover")
	}
	ok := len(reasons) == 0
	m := map[string]any{"verified": ok, "reasons": reasons}
	if balance != nil {
		m["balance"] = balance.String()
	}
	if ok && c.AssetMint == usdcMint {
		f, _ := new(big.Float).SetInt(c.MaxCover).Float64()
		m["coverUsd"] = f / 1e6
	} else {
		m["coverUsd"] = nil
	}
	for k, v := range at {
		m[k] = v
	}
	return m
}
