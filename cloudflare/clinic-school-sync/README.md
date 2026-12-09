# School clinic visit sync

This Worker copies new clinical notes from the Clinic HMS Mission Students area into the Mara Christian School Firestore `clinic` collection. It matches students by the admission number in `missionPatients.missionRef` to school `students.admNo`. It accepts only consultation, triage, laboratory, imaging, and prescription notes from a staff role allowed to write that section. It does not copy Mission employee notes, appointments, or billing notes.

The Worker verifies the Clinic HMS Firebase ID token, checks the signed-in staff profile and source note in Clinic Firestore, and uses an idempotent school record ID so retries do not create duplicate visits.

## Cloudflare secret

Set `SCHOOL_FIREBASE_SERVICE_ACCOUNT` as a Cloudflare Worker secret containing the complete service-account JSON for the `mara-christian-school` project. The service account needs Firestore read/write access to find the student and write clinic visits. Keep the JSON out of GitHub, the browser, and chat. The Worker code writes only to the `clinic` collection, but a Firestore service account can have wider project access; grant and protect it accordingly.

## Deploy

From this directory, deploy with Wrangler after the school-project credential is configured:

```sh
npx wrangler secret put SCHOOL_FIREBASE_SERVICE_ACCOUNT --config wrangler.toml
npx wrangler deploy --config wrangler.toml
```

The endpoint is `https://clinic-school-sync.<your-workers-subdomain>.workers.dev/sync`. Configure the same URL in the Clinic HMS integration before publishing it.
