package agent402bond

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func loadVectors(t *testing.T) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "test-vectors.json"))
	if err != nil {
		t.Fatal(err)
	}
	v, err := DecodeJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	return v.(map[string]any)
}

// canon turns any value into plain JSON values (float64 numbers) so results compare by value, not by Go type.
func canon(t *testing.T, v any) any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func list(v any) []any { l, _ := v.([]any); return l }

func TestParseVectors(t *testing.T) {
	v := loadVectors(t)
	for _, x := range list(v["parse"]) {
		tc := x.(map[string]any)
		got := canon(t, ParsedJSON(ParseBondClaim(tc["extensions"])))
		if want := canon(t, tc["expect"]); !reflect.DeepEqual(got, want) {
			t.Errorf("%v: got %v want %v", tc["name"], got, want)
		}
	}
}

func TestVersionMustBeTheNumberOne(t *testing.T) {
	for _, bad := range []string{`true`, `1.0`, `"1"`} {
		ext, err := DecodeJSON([]byte(`{"bond":{"version":` + bad + `,"scheme":"agent402-bond-v2","network":"` + SolanaMainnetCAIP2 +
			`","program":"BondV2Prog1111111111111111111111111111111111","seller":"Se11erAddr1111111111111111111111111111111111",` +
			`"bondAccount":"BondAcct11111111111111111111111111111111111","asset":{"symbol":"USDC","mint":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"},"maxCover":"5000000"}}`))
		if err != nil {
			t.Fatal(err)
		}
		p := ParseBondClaim(ext)
		if p == nil || p.Claim != nil || len(p.Invalid) != 1 || p.Invalid[0] != "unsupported bond extension version" {
			t.Errorf("version %s: got %+v", bad, p)
		}
	}
}

func TestVerifyVectors(t *testing.T) {
	v := loadVectors(t)
	deps := v["deps"].(map[string]any)
	prog, mint := deps["v2Program"].(string), deps["usdcMint"].(string)
	for _, x := range list(v["verify"]) {
		tc := x.(map[string]any)
		p := ParseBondClaim(map[string]any{"bond": tc["claim"]})
		if p == nil || p.Claim == nil {
			t.Fatalf("%v: claim did not parse", tc["name"])
		}
		var sent map[string]any
		got := VerifyBondClaim(p.Claim, prog, mint, func(body map[string]any) (any, error) {
			sent = body
			return tc["rpc"], nil
		})
		if want := canon(t, tc["expect"]); !reflect.DeepEqual(canon(t, got), want) {
			t.Errorf("%v: got %v want %v", tc["name"], canon(t, got), want)
		}
		if sent["method"] != "getAccountInfo" {
			t.Errorf("%v: method %v", tc["name"], sent["method"])
		}
		params := canon(t, sent["params"]).([]any)
		if !reflect.DeepEqual(params[1], map[string]any{"encoding": "jsonParsed", "commitment": "confirmed"}) {
			t.Errorf("%v: params %v", tc["name"], params)
		}
	}
}

func TestReadFailure(t *testing.T) {
	v := loadVectors(t)
	deps := v["deps"].(map[string]any)
	p := ParseBondClaim(list(v["parse"])[2].(map[string]any)["extensions"])
	got := VerifyBondClaim(p.Claim, deps["v2Program"].(string), deps["usdcMint"].(string), func(map[string]any) (any, error) {
		return nil, errors.New("timeout")
	})
	want := map[string]any{"verified": false, "reasons": []any{"bond account could not be read: timeout"}, "coverUsd": nil, "reservedForThisPayment": false}
	if !reflect.DeepEqual(canon(t, got), want) {
		t.Errorf("got %v", canon(t, got))
	}
}

func TestNeverVerifiedWithoutAnAnswer(t *testing.T) {
	v := loadVectors(t)
	deps := v["deps"].(map[string]any)
	p := ParseBondClaim(list(v["parse"])[2].(map[string]any)["extensions"])
	for _, ans := range []any{nil, "x", map[string]any{}, map[string]any{"result": nil}, map[string]any{"result": map[string]any{"value": "x"}}} {
		got := VerifyBondClaim(p.Claim, deps["v2Program"].(string), deps["usdcMint"].(string), func(map[string]any) (any, error) { return ans, nil })
		if got["verified"] != false || got["coverUsd"] != nil {
			t.Errorf("answer %v: got %v", ans, got)
		}
	}
}
