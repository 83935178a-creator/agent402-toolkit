package agent402bond

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func strs(v any) []string {
	out := []string{}
	for _, x := range list(v) {
		out = append(out, x.(string))
	}
	return out
}

func loadSpecVectors(t *testing.T) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "test-vectors-spec.json"))
	if err != nil {
		t.Fatal(err)
	}
	v, err := DecodeJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	return v.(map[string]any)
}

func TestSpecParseVectors(t *testing.T) {
	v := loadSpecVectors(t)
	for _, x := range list(v["parse"]) {
		tc := x.(map[string]any)
		got := canon(t, SpecParsedJSON(ParseBondInfo(tc["extensions"])))
		if want := canon(t, tc["expect"]); !reflect.DeepEqual(got, want) {
			t.Errorf("%v: got %v want %v", tc["name"], got, want)
		}
	}
}

func TestSpecVerifyVectors(t *testing.T) {
	v := loadSpecVectors(t)
	deps := v["deps"].(map[string]any)
	policy := SpecPolicy{SupportedNetworks: strs(deps["supportedNetworks"]), TrustedPrograms: strs(deps["trustedPrograms"]), USDCMint: deps["usdcMint"].(string)}
	for _, x := range list(v["verify"]) {
		tc := x.(map[string]any)
		info := map[string]string{}
		for k, s := range tc["info"].(map[string]any) {
			info[k] = s.(string)
		}
		calls := 0
		got := VerifyBondInfo(info, policy, func(body map[string]any) (any, error) {
			calls++
			if body["method"] != "getAccountInfo" || !reflect.DeepEqual(canon(t, body["params"]), []any{info["bondAccount"], map[string]any{"encoding": "jsonParsed", "commitment": "confirmed"}}) {
				t.Errorf("%v: body %v", tc["name"], body)
			}
			if e, ok := tc["rpcError"].(string); ok {
				return nil, errors.New(e)
			}
			return tc["rpc"], nil
		})
		if want := canon(t, tc["expect"]); !reflect.DeepEqual(canon(t, got), want) {
			t.Errorf("%v: got %v want %v", tc["name"], canon(t, got), want)
		}
		if wantCalls := map[bool]int{true: 1, false: 0}[tc["read"] == true]; calls != wantCalls {
			t.Errorf("%v: %d RPC calls, want %d", tc["name"], calls, wantCalls)
		}
	}
}
