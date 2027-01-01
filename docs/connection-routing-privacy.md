# Connection checks, account evidence and optional privacy

This change adds six small improvements inspired by the Magpie study. Helm keeps
its headless gateway and lane interface. Defaults remain unchanged.

## Verify a client connection

The Portal **Connect** page offers **Test inference** for Claude Code, Codex and
OpenAI SDK clients. Choose a lane (or `auto`), then start the test explicitly.
It first checks authenticated model discovery, then sends one short streamed
request through the normal Messages, Responses or Chat route. Normal key
permissions, quotas and routing still apply. The upstream may charge for it.

Authentication and inference have separate results. Inference succeeds only
after visible output and a successful terminal event, with no later error.
Empty streams, partial streams, failed/incomplete Responses events, timeouts and
non-2xx responses are not success. The test has a 30-second timeout and a
256-KiB response limit. Cancel stops the request. It does not claim to test every
tool or modality, and a browser fixture is not production acceptance.

The connection page separates configuration copying, browser authentication,
completed browser inference, and local client verification. The selected lane is
used in both setup examples and the test. Copying never changes local files.
A browser test cannot confirm a local Claude Code, Codex, or SDK setup: start the
client as instructed and check the resulting request in your history.

When an inference response includes `X-Helm-Request-Id`, the result links to that
request's Portal detail. It never uses the caller-controlled trace ID. Records
may appear after a short delay. Network failures and cancellation leave unproven
stages unconfirmed; they do not label the API key as invalid.

Admin request details also summarize the recorded routing and delivery outcome.
A committed provider attempt followed by an incomplete stream is not presented
as a completed response. Classification fallback remains separate from execution
fallback, and missing historical evidence is stated explicitly.

## Explain an account choice

The administrator's request detail shows **Why this account?** for subscription
pool requests. The stored selection snapshot includes the strategy, reason,
selection time, candidate exclusions, quota freshness/pressure, expiry score,
next reset and available speed observations. At most 20 candidates are retained,
including the selected account; the omitted count is explicit. Unknown data is
`null`, not zero. This is a selection-time snapshot, not a later reconstruction.

It is stored as optional metadata in `serving_account.selection`; old records
remain readable. The Portal's whitelist does not expose candidates or accounts.
No new table or migration is needed.

## Optional speed-first subscription selection

Select **Speed first** in the administrator's subscription account strategy
control. It ranks eligible accounts for the same provider/model and priority.
It never changes lanes, provider capabilities, credential status, quota limits,
capacity checks or strong continuation bindings. Static API key pools retain
their existing configured strategies.

The score estimates a 200-token response using first-output time plus observed
output tokens per second. Missing throughput uses the pool's median when one is
available. Observations decay with a 20-minute half-life and expire after an
hour; memory is bounded to 1,024 account/model observations per pool. A 10%
similarity band retains a sticky account. Normal requests occasionally give an
unmeasured account a turn; there are no background probes or extra model calls.
Restarting the gateway discards these passive observations.

After a real upstream failure interrupts an already-started stream, that stream
still fails and is never replayed. A brief account cooldown lets a subsequent
independent request choose a healthy sibling. Client cancellation does not cool
the account; strong stateful continuations cannot silently switch accounts.

## Experimental text privacy, off by default

Set `runtime.outbound_privacy` in `config/runtime.yaml` or use
`HELM_OUTBOUND_PRIVACY`. The options are `off`, `mask` and `block`. Invalid
values prevent startup. The global policy applies to self-contained HTTP text
requests for Chat, Messages, Responses and Gemini and their token counts.

For Messages alone, open **Settings → Privacy and content recording → Claude
Messages privacy → Configure masking**. The status beside the button includes
the server minimum. In **Settings**, select **Mask and restore** or **Block
request**. Select **Use server policy** to remove the additional restriction.

Use **Test** with synthetic data to check the draft on the gateway. Preview
does not call a model or save changes. Editing the sample or the settings
clears the previous result. **Save** in this dialog applies only to Messages
privacy. If another administrator has changed the policy, **Reload settings**
discards the stale draft and opens the latest version. This setting covers
`/v1/messages`, `/v1/messages/count_tokens` and their unversioned aliases.
It does not control [subscription device grouping](claude-protocol-safety.md).
Existing deployments retain their server policy until an administrator opts in.

The admin API uses `/admin/api/settings/client-privacy` for GET and PUT and
`/preview` beneath that path for POST. Preview always demonstrates masking,
even when the form selects blocking. It returns the transformed sample, counts
and a round-trip check. The setting lives in `privacy.messages.v1` in the
configuration store. Each request checks for changes across replicas. Stale
saves return 409. Invalid stored settings or undecryptable terms prevent
startup or block new Messages requests until repaired.

- Masking covers common macOS, Linux, WSL and Windows home usernames, explicit
  user and host labels, common SSH forms, labelled passwords and API tokens,
  `sk-`, GitHub tokens and AWS access key IDs. Standalone time zone labels
  and `<timezone>` tags are masked. The Anthropic adapter skips gateway
  environment injection and egress-based date changes while privacy is active.
- Email and phone patterns, selected project directory segments and up to 32
  case-sensitive literal terms are optional. Terms use `HELM_OAUTH_ENC_KEY`
  for storage. Save an empty list to clear them before replacing the key,
  then supply them again. GET returns only their count.
- Blocking rejects detected values. Both active modes reject unsupported
  content such as documents, opaque continuations and protected fields requiring
  edits. Plain signed Claude thinking with the expected fields and no detected
  sensitive text is passed through unchanged. The gateway cannot validate upstream
  signatures. Global privacy also blocks unsupported inference APIs, WebSockets,
  admin replay and provider tests. A Messages-only policy does not cover them.

### Long Claude conversations and screenshots

For `/v1/messages` and `/v1/messages/count_tokens`, the gateway authenticates
first and admits the request against the shared memory budget. This includes
chunked uploads and the cost of masking. Requests larger than 1 MiB can proceed.
A busy gateway can return 503 with `Retry-After` before sending. Provider limits
still apply. Other protected request paths and non-streaming JSON responses
retain the 1 MiB limit. SSE restoration also limits buffered events.

With **Mask and restore** and a server minimum of **Off**, administrators can
choose two independent policies. Both default to **Reject request** on upgrade.
The choices apply to all callers covered by this Messages policy.

- **Images** covers the current message and earlier user and tool-result images.
  **Replace with a text placeholder** tells Claude that the image was omitted.
  **Send originals to Claude** preserves inline base64 PNG, JPEG, GIF and WebP
  blocks, including unmasked pixels and metadata. Helm does not fetch remote URLs.
- **Sensitive thinking history** covers signed thinking with sensitive text and
  opaque `redacted_thinking`. **Omit from completed turns** removes whole
  blocks only before a later independent user prompt. Tool calls and results
  stay paired. An active tool round or an otherwise empty message still blocks
  the request. **Send originals to Claude** can transmit sensitive paths and
  credentials. Editing signed text would invalidate its signature.

Retained originals stay in request memory. Routing and request capture see
temporary references. Only native Claude subscription dispatch to the official
Messages or token-count endpoint can restore them. Redirects are disabled.
These exceptions do not apply to other providers or to the global minimum.
The **Test** tab previews text only.

The gateway masks text before routing and protects injected memory and the final
Anthropic body. The privacy log records a trace ID and distinct counts per
category. Ordinary response text and tool inputs are restored only at the
caller HTTP boundary. SSE processing tracks each text or tool channel across
fragments. Incomplete placeholders or malformed streams can interrupt the
response. Signed content and recognized remote image destinations keep aliases.

At ingress, aliases are scoped to the presented credential, installation ID
when supplied, and session. Missing credentials or session IDs give the
request a fresh scope. The admin preview always uses a fresh scope.

For Claude subscriptions, each Helm account and logical device has one
primary home username alias across sessions and token counts. Two requests
with different primary usernames share that alias but each restores its own
original name. Helm checks the system environment's `HOME` or `USERPROFILE`,
then the declared working directory. With neither hint, a single distinct
home in the request qualifies. If several homes remain ambiguous, each gets
a separate alias. Secondary usernames, hostnames, environment time zones and
project names keep per-value aliases on that device. Changing subscriptions
or platforms selects the corresponding device. This makes repeated environment
text linkable within that scope. Passwords, contact matches and custom terms
keep their ingress scope.

With **Project folder names** enabled, a declared working directory such as
`/Users/alice/Projects/Team A/Repo B` masks both `Team A` and `Repo B` while
preserving `src/index.ts` below it. Helm recognizes top-level `cwd` and system
text containing `Primary working directory:`, `Working directory:`, `cwd:` or
`<cwd>`. For other absolute working directories it masks the final folder.
Without a matching declared root, only the direct child of `Projects`,
`Workspace`, `workspace` or `repos` is inferred. Deeper names may remain visible.
The name `src` alone no longer marks a workspace. The admin preview shows
pattern matching and restoration with a fresh scope on each invocation.

Changing the server key changes aliases. Without a configured key they last
at most until process restart. Each request can restore only values it saw
itself. No reverse map is persisted. A prior alias without its original in
the current input stays masked.

If a follow-up returns `outbound_privacy_unsupported`, inspect `error.reason`.
For `image` or `signed_history` check earlier turns and tool results as well
as the latest message. `protected_field` indicates an identifier or schema
that cannot safely change. `opaque` indicates unsupported content or state.
A response restoration failure (502) can occur after a tool action has run.
Check its outcome before retrying.

Pattern matching can miss arbitrary home layouts, encoded data or unlabelled
values. It can also mask ordinary text resembling a label. No model is downloaded.
The feature does not sanitize arbitrary headers, previously stored history or
independent background jobs. Keep existing access and retention controls.

## A reversible local connection helper

From a source checkout with dependencies installed:

```sh
pnpm client:connect preview --client codex --url https://helm.example --model auto --plan /tmp/helm-connect-plan.json
pnpm client:connect apply --plan /tmp/helm-connect-plan.json
# Set HELM_API_KEY in your shell, then:
codex --profile helm
pnpm client:connect rollback --receipt ~/.config/helm-client/codex.receipt.json
```

Use `--client claude` for Claude Code, then run `claude`. Claude uses
`apiKeyHelper = "printenv HELM_API_KEY"`; Codex uses `env_key = "HELM_API_KEY"`.
The helper neither reads credential stores nor saves the API key. Existing Claude
authentication settings are a conflict, not silently replaced. It respects
`CODEX_HOME` and `CLAUDE_CONFIG_DIR`; the profile name is `helm` and the lane can
be any configured name. Remote endpoints require HTTPS; loopback HTTP is allowed.

Preview writes only a private plan, never the client config. Config, plan and
receipt paths must be distinct. Apply rechecks the original file hash, then
writes atomically with a private recovery receipt. Codex gets an appended owned
provider/profile block, leaving existing defaults and unrelated bytes intact.
Claude edits only its three owned fields, preserving JSON comments. Rollback
preserves later unrelated user changes and refuses to overwrite changed owned
fields/blocks. An existing unmanaged `helm` profile/provider is a conflict.

Interrupted apply keeps its prepared receipt: an unchanged original file can be
cleared through rollback, an exact applied file is recognized on retry, and any
other state is left for inspection. Do not delete recovery receipts until the
intended result is confirmed. Config symlinks are currently unsupported.

## Validation and release boundary

Focused checks cover connection success/failure, privacy isolation and wire
fragmentation, cancellation, native body masking, late-stream recovery, passive
speed selection, candidate visibility and configuration rollback. The browser
flow uses synthetic HTTP fixtures and no paid calls:

```sh
CI=true pnpm --filter @helm/gateway exec playwright test --config playwright.portal.config.ts e2e/portal-connect.spec.ts
```

Release assessment: a release is appropriate after the feature PR passes required
CI and is merged. Keep privacy off and the existing account strategy as defaults;
enable the optional modes only for their documented workloads. Prepare the next
available version with `pnpm release:prepare <version>`, commit its official client
snapshots, then verify that exact release through the normal pipeline. Feature
tests or a PR are not evidence of live provider compatibility or deployment.

Source reference: Magpie `c30d3b7b63e818d3b7d9c3eb6fcdada4c7d8c5e0`
inspired the behavior/checklist; no Go implementation was copied or translated.
