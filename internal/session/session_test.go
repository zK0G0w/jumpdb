package session

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zK0G0w/jumpdb/internal/secdb"
)

func fixture(t *testing.T) (secdb.Key, string) {
	t.Helper()
	raw, err := os.ReadFile("../secdb/testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Keys struct {
			DB string `json:"db"`
		} `json:"keys"`
		Cases []struct {
			Format string `json:"format"`
			Input  string `json:"input"`
			Expect struct {
				YxzIP     string `json:"yxzIp"`
				SessionID string `json:"sessionId"`
				Username  string `json:"username"`
			} `json:"expect"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	key, err := secdb.ParseKey(vectors.Keys.DB)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range vectors.Cases {
		if item.Format == "dbfield" && item.Expect.YxzIP != "" && item.Expect.SessionID != "" && item.Expect.Username != "" {
			return key, item.Input
		}
	}
	t.Fatal("没有完整的合成向量")
	return secdb.Key{}, ""
}

func TestLoginProtocolAndClock(t *testing.T) {
	key, encrypted := fixture(t)
	var mutex sync.Mutex
	var ids []any
	var nonces []string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost || request.URL.Path != "/3.0/hostOpsService/loginResource" || request.Header.Get("Content-Type") != "application/json" || request.Header.Get("Accept") != "application/json, text/plain, */*" || request.Header.Get("Origin") != "http://"+request.Host || request.Header.Get("Referer") != "http://"+request.Host+"/" {
			t.Error("请求头或路径不符合协议")
		}
		cookie, err := request.Cookie("YAB_AUTH_TOKEN")
		if err != nil || cookie.Value != "synthetic-token" {
			t.Error("Token Cookie 不符合协议")
		}
		if cookie, err := request.Cookie("YAB_LANGUAGE"); err != nil || cookie.Value != "1" {
			t.Error("语言 Cookie 不符合协议")
		}
		var body struct {
			C map[string]any `json:"c"`
			B struct {
				IDs []any `json:"ids"`
			} `json:"b"`
		}
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil || body.C == nil {
			t.Error("请求体无效")
		}
		timestamp, err := strconv.ParseInt(request.Header.Get("Timestamp"), 10, 64)
		if err != nil {
			t.Error("timestamp 无效")
		}
		nonce := request.Header.Get("Nonce")
		mutex.Lock()
		defer mutex.Unlock()
		if len(body.B.IDs) == 0 {
			probe := sha256.Sum256([]byte("probe"))
			if nonce != hex.EncodeToString(probe[:]) || abs(timestamp-time.Now().UnixMilli()) > 2000 {
				t.Error("探测 nonce 或时间不正确")
			}
			fmt.Fprintf(writer, `{"heartCount":{"timestamp":%d}}`, time.Now().UnixMilli()+60000)
			return
		}
		offset := int64(60000)
		if len(ids) > 0 {
			offset = 90000
		}
		if abs(timestamp-(time.Now().UnixMilli()+offset)) > 2000 || !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(nonce) {
			t.Error("校准后的 timestamp 或 nonce 不正确")
		}
		ids = append(ids, body.B.IDs[0])
		nonces = append(nonces, nonce)
		json.NewEncoder(writer).Encode(map[string]any{"code": 0, "data": map[string]any{"db": encrypted}, "heartCount": map[string]any{"timestamp": time.Now().UnixMilli() + 90000}})
	}))
	defer server.Close()
	client, err := New(context.Background(), Options{Portal: server.URL, Token: "synthetic-token", DBKey: key})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []ResourceID{NumberID(856), StringID("00856")} {
		params, err := client.Login(context.Background(), id)
		if err != nil {
			t.Fatal(err)
		}
		if params.Username == "" || params.YxzIP == "" || params.SessionID == "" {
			t.Fatal("缺少连接参数")
		}
	}
	if len(ids) != 2 || ids[0] != float64(856) || ids[1] != "00856" || nonces[0] == nonces[1] {
		t.Fatal("ID 类型或随机 nonce 不正确")
	}
}

func abs(value int64) int64 {
	if value < 0 {
		return -value
	}
	return value
}

func TestNonceAlgorithm(t *testing.T) {
	salt, timestamp := []byte("ABCDEFGH23456789"), "1700000000123"
	expected := sha256.Sum256([]byte("ABCDEFGH234567891700000000123"))
	if nonceFor(salt, timestamp) != hex.EncodeToString(expected[:]) {
		t.Fatal("nonce 不是 salt 与 timestamp 的 SHA-256")
	}
}

func encryptedObject(t *testing.T, key secdb.Key, plaintext string) string {
	t.Helper()
	block, err := aes.NewCipher(key[:])
	if err != nil {
		t.Fatal(err)
	}
	padding := aes.BlockSize - len(plaintext)%aes.BlockSize
	data := append([]byte(plaintext), bytes.Repeat([]byte{byte(padding)}, padding)...)
	iv := []byte("synthetic-iv-123")
	cipher.NewCBCEncrypter(block, iv).CryptBlocks(data, data)
	encoded := base64.StdEncoding.EncodeToString(data)
	return string(iv[:8]) + encoded[:8] + string(iv[8:]) + encoded[8:]
}

func TestErrorsAndCancellation(t *testing.T) {
	key, encrypted := fixture(t)
	missingFields := encryptedObject(t, key, `{"username":"synthetic-user"}`)
	for _, test := range []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"http", 503, `synthetic-password synthetic-token`, ErrHTTP},
		{"unauthorized", http.StatusUnauthorized, `synthetic-password synthetic-token`, ErrUnauthorized},
		{"business", 200, `{"code":901,"msg":"synthetic-password synthetic-token"}`, ErrBusiness},
		{"clock-rejected", 200, `{"code":44,"heartCount":{"timestamp":1700000000000}}`, ErrBusiness},
		{"invalid-json", 200, `synthetic-password synthetic-token`, ErrResponse},
		{"invalid-data", 200, `{"code":0,"data":{"db":42},"msg":"synthetic-password"}`, ErrResponse},
		{"invalid-cipher", 200, `{"code":0,"data":{"db":"synthetic-password"}}`, secdb.ErrFormat},
		{"invalid-clock", 200, `{"code":0,"heartCount":{"timestamp":"synthetic-password"}}`, ErrResponse},
		{"missing-fields", 200, `{"code":0,"data":{"db":"` + missingFields + `"}}`, ErrResponse},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				var body struct {
					B struct {
						IDs []any `json:"ids"`
					} `json:"b"`
				}
				json.NewDecoder(request.Body).Decode(&body)
				if len(body.B.IDs) == 0 {
					fmt.Fprint(writer, `{}`)
					return
				}
				writer.WriteHeader(test.status)
				fmt.Fprint(writer, test.body)
			}))
			defer server.Close()
			client, err := New(context.Background(), Options{Portal: server.URL, Token: "synthetic-token", DBKey: key})
			if err != nil {
				t.Fatal(err)
			}
			_, err = client.Login(context.Background(), StringID("resource"))
			if !errors.Is(err, test.want) {
				t.Fatalf("错误分类不符: %v", err)
			}
			if strings.Contains(err.Error(), "synthetic-token") || strings.Contains(err.Error(), "synthetic-password") || strings.Contains(err.Error(), encrypted) {
				t.Fatal("错误泄露敏感内容")
			}
		})
	}
	t.Run("cancel", func(t *testing.T) {
		started := make(chan struct{})
		server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			var body struct {
				B struct {
					IDs []any `json:"ids"`
				} `json:"b"`
			}
			json.NewDecoder(request.Body).Decode(&body)
			if len(body.B.IDs) == 0 {
				fmt.Fprint(writer, `{}`)
				return
			}
			close(started)
			<-request.Context().Done()
		}))
		defer server.Close()
		client, err := New(context.Background(), Options{Portal: server.URL, Token: "synthetic-token", DBKey: key})
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { _, err := client.Login(ctx, NumberID(1)); done <- err }()
		<-started
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatalf("取消未传播: %v", err)
		}
	})
}

func TestProbeAndTLSFailures(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) { fmt.Fprint(writer, `{}`) }))
	defer server.Close()
	_, err := New(context.Background(), Options{Portal: server.URL, Token: "synthetic-token"})
	if !errors.Is(err, ErrTLS) {
		t.Fatalf("未知根应返回 TLS 错误: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = New(ctx, Options{Portal: server.URL, Token: "synthetic-token"})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("探测取消未传播: %v", err)
	}
	bad := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(writer, `{"heartCount":{"timestamp":"bad"}}`)
	}))
	defer bad.Close()
	_, err = New(context.Background(), Options{Portal: bad.URL, Token: "synthetic-token"})
	if !errors.Is(err, ErrResponse) {
		t.Fatalf("无效探测响应应报错: %v", err)
	}
}

func TestConcurrentLogin(t *testing.T) {
	key, encrypted := fixture(t)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		json.NewEncoder(writer).Encode(map[string]any{"code": 0, "data": map[string]any{"db": encrypted}, "heartCount": map[string]any{"timestamp": time.Now().UnixMilli()}})
	}))
	defer server.Close()
	client, err := New(context.Background(), Options{Portal: server.URL, Token: "synthetic-token", DBKey: key})
	if err != nil {
		t.Fatal(err)
	}
	var group sync.WaitGroup
	for index := 0; index < 8; index++ {
		group.Add(1)
		go func() {
			defer group.Done()
			if _, err := client.Login(context.Background(), NumberID(1)); err != nil {
				t.Errorf("并发申请失败: %v", err)
			}
		}()
	}
	group.Wait()
}

func TestActivateProtocolAndErrors(t *testing.T) {
	const token, sessionID = "synthetic-activate-token", "synthetic-session-id"
	reply := `{"code":0,"data":{"status":1}}`
	status := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path == "/3.0/hostOpsService/loginResource" {
			fmt.Fprintf(writer, `{"heartCount":{"timestamp":%d}}`, time.Now().UnixMilli()+60000)
			return
		}
		if request.Method != http.MethodPost || request.URL.Path != "/3.0/hostOpsService/checkSSOTool" || request.Header.Get("Content-Type") != "application/json" {
			t.Error("激活请求方法、路径或类型不符合协议")
		}
		if cookie, err := request.Cookie("YAB_AUTH_TOKEN"); err != nil || cookie.Value != token {
			t.Error("激活请求未携带 Token Cookie")
		}
		timestamp, err := strconv.ParseInt(request.Header.Get("Timestamp"), 10, 64)
		if err != nil || abs(timestamp-(time.Now().UnixMilli()+60000)) > 2000 || !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(request.Header.Get("Nonce")) {
			t.Error("激活请求未使用校准后的 timestamp 或签名 nonce")
		}
		var body map[string]map[string]any
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil || len(body) != 2 || body["c"] == nil || len(body["c"]) != 0 || len(body["b"]) != 1 || body["b"]["sessionId"] != sessionID {
			t.Error("激活请求体不是 {\"c\":{},\"b\":{\"sessionId\":...}}")
		}
		writer.WriteHeader(status)
		fmt.Fprint(writer, reply)
	}))
	defer server.Close()
	client, err := New(context.Background(), Options{Portal: server.URL, Token: token})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.Activate(context.Background(), sessionID); err != nil {
		t.Fatalf("激活成功响应被判为失败: %v", err)
	}
	for _, test := range []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"business", http.StatusOK, `{"code":500,"msg":"synthetic-session-id"}`, ErrBusiness},
		{"missing-code", http.StatusOK, `{"data":{"status":1}}`, ErrResponse},
		{"http", http.StatusNotFound, `synthetic-session-id`, ErrHTTP},
	} {
		t.Run(test.name, func(t *testing.T) {
			status, reply = test.status, test.body
			err := client.Activate(context.Background(), sessionID)
			if !errors.Is(err, test.want) {
				t.Fatalf("错误分类不符: %v", err)
			}
			if strings.Contains(err.Error(), sessionID) || strings.Contains(err.Error(), token) {
				t.Fatal("错误泄露会话 ID 或 Token")
			}
		})
	}
	if err := client.Activate(context.Background(), ""); !errors.Is(err, ErrRequest) {
		t.Fatal("空会话 ID 未在本地拒绝")
	}
}

func TestKeepAlive(t *testing.T) {
	var mutex sync.Mutex
	var status int
	var requests int
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		var body struct {
			B struct {
				IDs []any `json:"ids"`
			} `json:"b"`
		}
		cookie, err := request.Cookie("YAB_AUTH_TOKEN")
		if json.NewDecoder(request.Body).Decode(&body) != nil || body.B.IDs == nil || len(body.B.IDs) != 0 || request.URL.Path != "/3.0/hostOpsService/loginResource" || err != nil || cookie.Value != "synthetic-token" || request.Header.Get("Nonce") == "" || request.Header.Get("Timestamp") == "" {
			t.Error("保活请求必须是带 Token 与签名的空资源列表申请")
		}
		mutex.Lock()
		defer mutex.Unlock()
		requests++
		if status != 0 {
			writer.WriteHeader(status)
			fmt.Fprint(writer, `synthetic-password synthetic-token`)
			return
		}
		// 真实门户对空列表返回业务码 51 与空 data，保活不按业务码判定。
		fmt.Fprint(writer, `{"code":51,"data":{},"heartCount":{"timestamp":1700000000000}}`)
	}))
	defer server.Close()
	client, err := New(context.Background(), Options{Portal: server.URL, Token: "synthetic-token"})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.KeepAlive(context.Background()); err != nil {
		t.Fatalf("门户正常响应时保活应成功: %v", err)
	}
	for _, test := range []struct {
		status int
		want   error
	}{{http.StatusUnauthorized, ErrUnauthorized}, {http.StatusServiceUnavailable, ErrHTTP}} {
		mutex.Lock()
		status = test.status
		mutex.Unlock()
		err := client.KeepAlive(context.Background())
		if !errors.Is(err, test.want) || strings.Contains(err.Error(), "synthetic") || strings.Contains(Describe(err), "synthetic") {
			t.Fatalf("保活错误分类不符或泄露内容: %v", err)
		}
	}
	if !strings.Contains(Describe(ErrUnauthorized), "重新录入 Token") {
		t.Fatal("401 应提示重新录入 Token")
	}
	mutex.Lock()
	defer mutex.Unlock()
	if requests != 4 {
		t.Fatalf("探测与保活请求次数为 %d", requests)
	}
}
