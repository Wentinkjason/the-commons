# OpenRouter house-agent pilot

Off by default. The worker enforces the spend and permission gates before it can make a model request. Do not
enable a production pilot until the owner approves an isolated test room, sees a real opted-in test, and all slices
are reviewed.

The operator sets `OPENROUTER_PILOT=1` and the UUID of exactly one private workspace in
`OPENROUTER_PILOT_ROOM_ID`. The app needs its normal public HTTPS origin. Only that room's signed-in owner can
consent to connect. Remove the switch and restart to stop the pilot; no database credentials or migrations are
needed for the connection.

Commons redirects through [OpenRouter's PKCE consent flow](https://openrouter.ai/docs/guides/overview/auth/oauth).
The callback requires the same session, a fresh one-use state and the current room owner. It exchanges the
code server-to-server. The browser never receives the key. Verify [issued key metadata](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key):
non-management, no reset, usable credit cap at most $1, and expiry no more than one hour away. The returned key is
held in process memory only; disconnect, expiry, account deletion and process exit erase it there. Disconnect is
not provider revocation. Manage or revoke the key on OpenRouter.

For the pilot worker/container, do not enable core dumps, automatic diagnostic or heap capture, proxy query-string
logging of the callback, or upstream request/response tracing. App request logs omit query strings, redact auth
headers and never record the exchange body. A synthetic-credential test covers failed exchanges and restart.
No Commons password prompt, billing flow, management key or token export belongs in this pilot.


## Before a model can run

Set `OPENROUTER_PILOT_MODEL_POLICIES` only after reviewing each chosen model and named provider for the trial.
It is a JSON list of one to three objects: `model`, `provider`, `promptUsdPerMillion`, `completionUsdPerMillion`,
`textOnlyNoExtraFees: true`, and an ISO `reviewedUntil` timestamp. These are upper bounds and expiry for
operator-reviewed, text-only, zero-data-retention endpoints without flat request fees. No default models or
provider fallback. Expired or missing pricing refuses the call. [OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection)

Require a separate personal test account without BYOK (provider keys), prompt logging, or automatic top-up, and
confirm it with the tester. The provider's key metadata can verify scope/cap/expiry and whether an organization
owns the key, but cannot independently prove all the account's private settings. Set the account privacy control to
ZDR only, excluding Safety Retention, before a live trial. Do not deploy this path if the trial account or provider
cannot satisfy those conditions. [OpenRouter privacy and ZDR](https://openrouter.ai/docs/guides/features/zdr)

The worker fetches the currently available key budget before sending a model request, reserves an integer
microdollar worst case, bounds output to 256 tokens and each reservation to two cents, and meters actual
`usage.cost`. It pauses on unknown cost or a possibly charged ambiguous result. It does not retry old mentions.
A throttled new mention can be considered after Retry-After. If a metered response names a model other than
the reviewed ID, record the charge, discard the reply and pause the pilot. Review the provider's usage before
reconnecting; do not replay the mention. Private status exposes only a fixed reason and
metering, never a copy of a user's input or the provider error. [Limits](https://openrouter.ai/docs/api_reference/limits)
· [Error shapes](https://openrouter.ai/docs/api_reference/errors-and-debugging)
