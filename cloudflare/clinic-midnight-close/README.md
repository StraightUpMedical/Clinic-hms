# Midnight financial close

The Cloudflare Worker runs daily at 21:00 UTC (midnight in Nairobi). It creates a report for the preceding Nairobi calendar day and locks that day in `dayLocks`. It runs independently of browser sessions. Reports use a distinct ID to preserve earlier 5 p.m. reports.

Configure the Worker secret `CLINIC_FIREBASE_SERVICE_ACCOUNT` with the complete JSON for a service account in the `clinic-hms-5f0fc` project that has Firestore read/write access. Never commit the key. Deploy with `npx wrangler deploy` from this directory and set the secret using `npx wrangler secret put CLINIC_FIREBASE_SERVICE_ACCOUNT`. Confirm the cron trigger in Cloudflare and inspect scheduled invocation logs. Firestore rules do not authorize the service account; IAM must allow its access.

The worker endpoint only reports whether the secret is present. The scheduled handler is the only entry point that writes data.
