# 0008: OAuth callback authenticated by single-use state; encrypted tokens; disconnect semantics

Status: accepted (2026-11-09)

## Context

Spotify redirects the owner's browser to our callback. A browser redirect cannot send an `Authorization` header, but the project rule is that every endpoint is authenticated. Provider refresh tokens are long-lived credentials and must not sit in D1 in plaintext.

## Decision

- `POST /v1/connect/spotify/start` is bearer-authenticated. It stores a random `state` and a PKCE `code_verifier` in `oauth_states` (TTL 10 minutes) and returns the authorize URL (S256 challenge, scope `user-read-recently-played`).
- `GET /v1/connect/spotify/callback` is the only unauthenticated `/v1` route. Its credential is the `state`: unguessable (32 random bytes), single use (deleted as it is read), short lived, and bound to the server-derived user id. A missing, malformed, expired or replayed state is rejected before any call to Spotify. The response page is static, with `no-store`, a restrictive CSP and `no-referrer`, and never echoes request values or provider details.
- No client secret is used (PKCE public-client flow), so there is no Spotify secret to leak or rotate.
- Tokens are stored as AES-GCM ciphertext with a random IV per write. The row identity (`user_id:source`) is bound as additional authenticated data, so a blob copied to another row fails to decrypt. A key version column allows rotation: new writes use the current key while old rows stay readable.
- Failure codes stored and returned are short machine codes (`unauthorized`, `rate_limited`, ...), never provider text.
- Disconnect removes tokens, sync state and any pending OAuth state. Stored events are kept unless `?purge=true`; see PLAN "Provider policy note: Spotify" for why this differs from Spotify's policy and is an owner-accepted risk.

## Consequences

- Losing `TOKEN_ENC_KEY` makes stored tokens unreadable; the owner reconnects and nothing else is lost.
- The callback route is a small unauthenticated surface. It performs no work without a valid state and has tests for replay, expiry, malformed input and error paths.
- A leaked `state` is useless after first use or ten minutes, and without the verifier (held server-side) the code cannot be exchanged by anyone else.
