# Experimental Worker message routing

The client tries the Cloudflare `/messages` endpoint for supported message
operations. It is enabled by default in development, preview, and production.
Set `VITE_WORKER_MESSAGES=false` to disable it in any environment. This is a
build-time Vite variable, so redeploy after changing it.
`VITE_PRESENCE_WORKER_URL` must also be configured.

Admin-command messages and purge continue through the existing Firebase client
path. Other unsupported payloads also bypass the Worker. For supported
operations, only network failures, timeouts, HTTP 408/429 and 5xx responses
allow fallback; 401/403 and other non-transient errors are shown to the user.
Client-side fallback remains subject to Firestore rules.

New messages use the same client-generated Firestore ID for the Worker and
fallback. On an uncertain Worker result, the client first checks the server
for that ID. If the check itself fails, the client reports an error rather than
blindly writing. If the Worker commits after the check and the fallback fails,
the client checks the ID again.
