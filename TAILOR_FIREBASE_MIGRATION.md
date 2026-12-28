# Tailor Floor Firebase Migration

**Original Tailor Floor restored:** Existing imported history is preserved.
The historical write importer remains removed; do not run the old import
commands below on the current app.

## Current read-only comparison

The previously downloaded `firebase-adminsdk` JSON is a service-account
credential, not a data export. Keep it outside the repository and never attach
or share its contents. With that existing key, run from the project root:

```sh
GOOGLE_APPLICATION_CREDENTIALS="/absolute/path/to/your-local-service-account.json" node --env-file=.env.local scripts/preview-tailor-firebase.mjs
```

This authenticates locally to the `tailordaily` Firestore project and compares
`ledger`, `priority_tasks` and `config/setup` against preserved Supabase IDs.
It prints counts and differing field names only, not document data or secrets.
Settings/subcollections are not read; the scope matches the historical importer.
There are no Firebase/Supabase writes, stock movements or imported earnings.
Pause edits during a final preview; these reads are not a single snapshot.
Normal Firestore read charges may apply.

New Firebase IDs, identical records, conflicting existing IDs and Supabase-only
records are reported separately. Do not overwrite conflicts or delete
Supabase-only history automatically. A reviewed import requires a separate
implementation and approval. The current app's retirement/archive locks and
costed batch/receipt records must remain intact.

## Approved exact legacy sync

After explicit approval to replace conflicts and remove app-only legacy rows,
install only `20261031040000_tailor_firebase_sync_archive.sql` (do not push all
pending migrations), then run:

```sh
GOOGLE_APPLICATION_CREDENTIALS="/absolute/path/to/your-local-service-account.json" node --env-file=.env.local scripts/sync-tailor-firebase.mjs --apply-exact /private/backup/directory
```

This uses the existing Supabase CLI login (macOS Keychain) or a locally supplied
`SUPABASE_ACCESS_TOKEN`, never a token pasted into chat. Firebase is read-only.
Private local and database snapshots retain original records before replacement.
The active floor update is one locked transaction; concurrent edits, incomplete
snapshots or collisions with costed task identities abort it. Legacy action
guards are suspended only within that transaction and restored before commit;
cached-list generation and costed-record guards remain enabled. Inventory and
retired production archives are never modified. Older inventory-linked records
removed from the active floor remain in the private backup/archive.

The exact mirror covers top-level `ledger`, `priority_tasks` and `config/setup`,
except protected new costed work. Settings, subcollections and other config
documents remain outside this scope. This is a one-time snapshot, not ongoing
Firebase synchronization. Read-back verifies every imported field against the
captured Firebase snapshot. Do not delete the private backup/archive.

## Historical import procedure (not executable in the current app)

The dashboard reads and writes the Firebase-compatible document payloads from Supabase. The one-time importer copies every document from `ledger` and `priority_tasks`, plus `config/setup`, preserving each Firestore document ID and its fields.

## 1. Create the Supabase table and list view

Apply these files, in order, to the Supabase project used by this app:

- `supabase/migrations/20261004000000_create_tailor_floor_documents.sql`
- `supabase/migrations/20261006000000_tailor_floor_photo_lightweight_view.sql`

You can run both in the Supabase Dashboard under **SQL Editor**, or apply the project's migrations with the Supabase CLI. The second migration creates a list view that excludes bulky QC photo payloads; photos remain stored in the underlying table and load when opened.

The table has RLS enabled and is only accessible to the server-side service role used by the Tailor Floor API.

## 2. Create a local Firebase credential

The Firebase API key in the attached Vite source is invalid, so anonymous client access cannot retrieve the old data. Use a Firebase Admin SDK service-account key instead:

1. Open Firebase Console and select project `tailordaily`.
2. Open **Project settings** > **Service accounts**.
3. Choose **Generate new private key** and save the downloaded JSON outside the repository, for example `~/Downloads/tailordaily-service-account.json`.
4. Do not commit or attach this file. If Firebase reports a Firestore permission error, grant the service account read access to Firestore (Cloud Datastore Viewer) in Google Cloud IAM.

## 3. Preview the import

From the Next.js project root, run:

```sh
GOOGLE_APPLICATION_CREDENTIALS="$HOME/Downloads/tailordaily-service-account.json" npm run import:tailor-firebase -- --dry-run
```

The command reads the Supabase URL and service-role key from `.env.local`, connects to Firebase project `tailordaily`, and prints collection document counts only. It does not write rows in dry-run mode.

## 4. Import

After confirming the counts, run the same command without `--dry-run`:

```sh
GOOGLE_APPLICATION_CREDENTIALS="$HOME/Downloads/tailordaily-service-account.json" npm run import:tailor-firebase
```

The import is safe to repeat: it upserts by `(collection_name, document_id)`, so Firebase IDs remain stable and a retry does not duplicate records. Firestore Timestamp values are serialized as ISO strings for the dashboard.

Verify the imported totals in Supabase:

```sql
select collection_name, count(*)
from public.tailor_floor_documents
group by collection_name
order by collection_name;
```

After the table migration and data import, refresh **Tailor Floor** in the Poshakh app. Remove the downloaded service-account file when the import is complete.
