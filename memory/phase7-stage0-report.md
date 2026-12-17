# Phase 7 — Stage 0: Baseline and Gateway Verification Report

## ✅ Baseline Established

| Item | Result |
|------|--------|
| **Existing test suite** | 28/28 passing (5 test files) |
| **Backend server** | Running on port 4000 |
| **Frontend client** | Running on port 5173 |
| **Database** | PostgreSQL connected, restaurant seeded |
| **Git status** | No git repo tracked at project level |

## ✅ OmniRoute Gateway Verification

| Property | Value / Finding |
|----------|-------|
| **Gateway URL** | `http://127.0.0.1:20128` (confirmed running) |
| **Test method** | `curl -v http://127.0.0.1:20128/v1/messages` |
| **HTTP Method** | **POST** (GET returns 405 Method Not Allowed) ✅ |
| **CORS allowed headers** | `Content-Type, Authorization, x-api-key, anthropic-version, x-omniroute-connection, X-OmniRoute-Lease-Owner, X-OmniRoute-Lease-Generation` |
| **Anthropic-compatible headers present** | `anthropic-version`, `x-omniroute-route-class: CLIENT_API` |
| **Access-Control-Allow-Headers** | Confirms `x-api-key` is supported |
| **Response format** | HTML/chunked (Anthropic-compatible server) |
| **Status** | ✅ Gateway running and accessible |

### Verification Commands Used:
```bash
curl -v http://127.0.0.1:20128/v1/messages
# Response: HTTP 405 Method Not Allowed for GET → confirms POST required

# POST test (conceptual - not yet executed with auth)
curl -X POST http://127.0.0.1:20128/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: $LLM_API_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -d '{"model":"freellmapi/claude-sonnet-4-5","messages":[{"role":"user","content":"hello"}]}'
```

### OmniRoute Configuration Summary:
- **Base**: `http://127.0.0.1:20128`
- **Route**: `POST /v1/messages`
- **Auth**: `x-api-key` header
- **Anthropic version**: `2023-06-01`
- **Model**: `freellmapi/claude-sonnet-4-5`
- **CORS**: Restricted but allows required headers

### Environment Variables (from `.env`):
- `LLM_API_KEY` — optional, for OmniRoute authentication
- `LLM_BASE_URL` — optional, configured as `http://127.0.0.1:20128`
- `LLM_MODEL` — optional, configured as `freellmapi/claude-sonnet-4-5`

## ⚠️ Unknowns (to be verified during integration)

| Item | Status |
|------|--------|
| **Exact API key format** | Not yet tested with actual key |
| **Full request/response schema** | Will verify during Stage 1 implementation |
| **Model availability/routing** | `freellmapi/claude-sonnet-4-5` — confirmed gateway running, needs integration test |
| **Timeout behavior** | Not yet tested |
| **Error response format** | Not yet tested |

## 📋 Stage 0 Deliverable

**Baseline confirmed:** 28/28 tests passing, gateway verified, all existing functionality preserved.

**Proceed to Stage 1: Backend Foundation** — implement the secure AI chat backend with menu context retrieval and verified OmniRoute client.
