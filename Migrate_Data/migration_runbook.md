# SQLite to PostgreSQL staging migration

These files implement the data-migration phase only. They do not change the
application database configuration and must not be pointed at a production
PostgreSQL database yet.

## Acceptance gate and current status

**Status: not accepted on a real PostgreSQL staging environment.** No staging
server/DSN is available in the current environment, so the migration, live
PostgreSQL verification, and application smoke test remain pending.

Keep the original root `recommendations.db` unchanged as the comparison
baseline throughout staging acceptance. Back up the source and pass only that
separate backup as `--sqlite-path`.

The gate order is mandatory:

1. Back up and preflight the SQLite source.
2. Apply the schema to an empty, isolated PostgreSQL staging database.
3. Run `--dry-run`, perform the migration, then require a successful
   `--verify-only` and manual count/sequence checks.
4. Only after those checks pass, set the application's `DB_ENGINE=postgresql`
   and its staging connection settings, then run application tests and smoke
   checks.

`PG_DSN` and `--pg-dsn` are used only by the migration/verification CLI. They
do **not** configure the application. The application reads `DB_ENGINE` and
`DATABASE_URL` or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`,
and `DB_SSLMODE` through `recipe_app.config`.

## Prerequisites

- Stop application writers while taking the backup.
- Install the Psycopg 3 PostgreSQL driver in the project environment:

  ```powershell
  python -m pip install "psycopg[binary]>=3.2,<4"
  ```

- Create an empty, isolated PostgreSQL **staging** database. Set `PG_DSN` to a
  staging-only DSN using your secret manager or local environment; do not put a
  real password in this file or commit it.
- The PostgreSQL role needs permission to create/read the staging schema, insert
  rows, and set/read the two identity sequences.

For example, after provisioning PostgreSQL locally or in a test environment:

```powershell
createdb -h <staging-host> -p 5432 -U <staging-user> food_recommendations_staging
$env:PGPASSFILE = 'D:\SecureSecrets\staging.pgpass'
$env:PG_DSN = 'host=<staging-host> port=5432 dbname=food_recommendations_staging user=<staging-user> sslmode=require'
```

Replace placeholders with staging-only values. Keep the password in the
protected passfile or a secret manager, not in the DSN, shell history, or
project files.

## 1. Create an immutable SQLite backup

The helper opens the original SQLite file with `mode=ro`, creates a new backup
with SQLite's online backup API, verifies the backup, refuses to overwrite an
existing backup, and marks the result read-only.

```powershell
python Migrate_Data\backup_sqlite.py `
  --source-path recommendations.db `
  --backup-path E:\SecureBackup\recommendations.pre-migration.db
```

Keep the backup outside the project tree where practical. Do not use the
original `recommendations.db` as `--sqlite-path`.

## 2. Preflight the SQLite backup

Run this against the newly created backup, not the original. It opens SQLite
with `mode=ro`, checks integrity, all four row counts, the nullable cook-time
count, and both SQLite sequence high-water marks. Stop if any assertion fails;
do not proceed with an unexpected source snapshot.

```powershell
@'
import sqlite3
from pathlib import Path

backup = Path(r"E:\SecureBackup\recommendations.pre-migration.db").resolve()
connection = sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True)
try:
    integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
    counts = {
        table: connection.execute(
            'SELECT COUNT(*) FROM "{}"'.format(table)
        ).fetchone()[0]
        for table in (
            "interactions", "user_profiles",
            "user_health_plans", "user_weekly_meal_plans",
        )
    }
    null_cook_times = connection.execute(
        "SELECT COUNT(*) FROM user_profiles WHERE max_cook_time IS NULL"
    ).fetchone()[0]
    sequences = dict(connection.execute(
        "SELECT name, seq FROM sqlite_sequence "
        "WHERE name IN ('interactions', 'user_profiles')"
    ).fetchall())
    print("integrity_check={}".format(integrity))
    print("row_counts={}".format(counts))
    print("max_cook_time_nulls={}".format(null_cook_times))
    print("sqlite_sequence={}".format(sequences))
    assert integrity == "ok"
    assert counts == {
        "interactions": 7, "user_profiles": 5,
        "user_health_plans": 2, "user_weekly_meal_plans": 3,
    }
    assert null_cook_times == 4
    assert sequences == {"interactions": 7, "user_profiles": 8}
finally:
    connection.close()
'@ | python -
```

These are the audited snapshot's expected values. If the source has legitimately
changed, stop and re-audit the backup and update the expected values before
proceeding; do not silently waive a mismatch.

## 3. Create the staging schema

Apply the DDL exactly once to the empty staging database:

```powershell
psql "$env:PG_DSN" -v ON_ERROR_STOP=1 `
  -f Migrate_Data\001_init_postgres_schema.sql
```

The data-migration script intentionally does not create or alter target tables.
It validates the schema and refuses to write into populated tables.

## 4. Dry-run, migrate, and verify

```powershell
python Migrate_Data\migrate_sqlite_to_postgres.py `
  --sqlite-path E:\SecureBackup\recommendations.pre-migration.db `
  --pg-dsn "$env:PG_DSN" `
  --dry-run

python Migrate_Data\migrate_sqlite_to_postgres.py `
  --sqlite-path E:\SecureBackup\recommendations.pre-migration.db `
  --pg-dsn "$env:PG_DSN"

python Migrate_Data\migrate_sqlite_to_postgres.py `
  --sqlite-path E:\SecureBackup\recommendations.pre-migration.db `
  --pg-dsn "$env:PG_DSN" `
  --verify-only
```

`--dry-run` reads and validates the backup, checks that the staging schema
exists and is empty, connects to PostgreSQL, prints table counts/checksums and
SQLite sequence high-water marks, then rolls back without inserting rows or
changing sequences. `--verify-only` sets the PostgreSQL transaction read-only.

## Verification performed by the script

- SQLite `PRAGMA integrity_check`, exact expected columns and primary keys,
  JSON parsing, and non-NULL primary keys.
- Row counts and complete ordered row contents for each table. Float values are
  normalized using their exact IEEE-754 hexadecimal representation before
  comparison. SHA-256 digests are printed without exposing row contents.
- SQLite `sqlite_sequence` high-water marks and PostgreSQL identity sequence
  state. The profile sequence must be at least `8`, even though the current
  profile row count is `5`.
- Count of `user_profiles.max_cook_time IS NULL`.
- The real migration uses one PostgreSQL transaction for inserts and
  verification, and explicitly calls `rollback()` on exceptions. PostgreSQL
  sequence operations are not transactional; if a failure occurs after
  `setval`, rows roll back but the sequence can remain advanced. That creates
  an ID gap, not loss or overwrite of data; rerun only against an empty staging
  database after reviewing the failure.

Expected source counts from the audited database: `interactions=7`,
`user_profiles=5`, `user_health_plans=2`, `user_weekly_meal_plans=3`.
Expected identity high-water marks: `interactions=7`,
`user_profiles=8`. Never switch the application to PostgreSQL based solely on
the successful insert; require `--verify-only` to pass first.

## 5. Staging and application acceptance

After the source preflight, apply the schema and run the CLI sequence in
sections 3 and 4. Require `--verify-only` to report matching row counts and
content digests, `max_cook_time IS NULL = 4`, and the identity sequences at
`interactions=7` and `user_profiles=8` (`is_called=true`). The following SQL
provides a direct staging-side check:

```sql
SELECT 'interactions' AS table_name, COUNT(*) FROM public.interactions
UNION ALL
SELECT 'user_profiles', COUNT(*) FROM public.user_profiles
UNION ALL
SELECT 'user_health_plans', COUNT(*) FROM public.user_health_plans
UNION ALL
SELECT 'user_weekly_meal_plans', COUNT(*) FROM public.user_weekly_meal_plans;

SELECT COUNT(*) AS null_max_cook_time
FROM public.user_profiles
WHERE max_cook_time IS NULL;

SELECT last_value, is_called FROM public.interactions_interaction_id_seq;
SELECT last_value, is_called FROM public.user_profiles_profile_id_seq;

SELECT COALESCE(MAX(interaction_id), 0) AS max_interaction_id
FROM public.interactions;
SELECT COALESCE(MAX(profile_id), 0) AS max_profile_id
FROM public.user_profiles;
```

Only after the migration's `--verify-only` succeeds, configure the application
for this staging database. For example, set `DB_ENGINE=postgresql` and either
`DATABASE_URL` or the individual `DB_*` settings in the process environment or
local `.env`; do not reuse `PG_DSN` as if it were an application setting.
Then run:

```powershell
python -m unittest test_health_meal_planning
python ML\src\models\retrain_models.py
python data\Scripts\recommender_app.py
```

The health/meal-planning unit tests intentionally use a temporary SQLite
database, so they check application logic but are not a PostgreSQL integration
test. `retrain_models.py` reads interactions using the configured database.
The interactive app command is a manual staging check; use a test account.

For a bounded PostgreSQL read/write smoke test, run the following from the
project root after configuring the application for staging. It reads the
migrated rows, inserts and reads one test interaction and profile through the
application database helpers, deletes only its marker rows, and restores the
two sequences to the audited source high-water marks. Keep staging writers
stopped for this test. If the source preflight values differ, replace `7` and
`8` below with the verified SQLite sequence values.

```powershell
$env:PYTHONPATH = 'data\Scripts'
@'
from recipe_app.database import db_execute, load_user_profile_db, save_user_profile_db

marker = "__migration_acceptance_probe__"
interaction_id = None
try:
    assert db_execute(
        "SELECT COUNT(*) FROM interactions", fetchone=True
    )[0] == 7
    interaction_id = db_execute(
        "INSERT INTO interactions (user_id, recipe_id, rating, timestamp) "
        "VALUES (%s, %s, %s, %s) RETURNING interaction_id",
        (marker, 1, 5, "2026-11-24 00:00:00"),
    )
    assert interaction_id is not None
    assert db_execute(
        "SELECT user_id, rating FROM interactions "
        "WHERE interaction_id = %s",
        (interaction_id,), fetchone=True
    ) == (marker, 5)

    save_user_profile_db({
        "username": marker,
        "dietary_preferences": {"vegetarian": True},
        "preferred_cuisines": [],
        "favorite_ingredients": [],
        "max_cook_time": None,
    })
    assert load_user_profile_db(marker)["max_cook_time"] is None
    print("application PostgreSQL read/write smoke test: passed")
finally:
    db_execute("DELETE FROM interactions WHERE user_id = %s", (marker,))
    db_execute("DELETE FROM user_profiles WHERE username = %s", (marker,))
    db_execute(
        "SELECT setval("
        "'public.interactions_interaction_id_seq'::regclass, "
        "GREATEST(COALESCE((SELECT MAX(interaction_id) "
        "FROM public.interactions), 0), 7), true)"
    )
    db_execute(
        "SELECT setval("
        "'public.user_profiles_profile_id_seq'::regclass, "
        "GREATEST(COALESCE((SELECT MAX(profile_id) "
        "FROM public.user_profiles), 0), 8), true)"
    )
'@ | python -
```

After cleanup and sequence restoration, run `--verify-only` once more. This
final verification should again match the source snapshot. Do not run the
application smoke test on production.

## 6. Recovery after a failure around `setval`

The migration script uses one PostgreSQL transaction (`autocommit=False`) and
calls `rollback()` on an exception. PostgreSQL sequence changes made by
`setval(...)` are **not transactional**: if a statement or transaction fails
after `setval`, inserted rows may roll back while the sequence remains
advanced. This can leave an ID gap; it does not by itself mean row data was
lost.

Before retrying:

1. Stop all staging writers. Confirm the script returned after rollback.
2. Inspect all four table counts and compare table contents with the SQLite
   backup. If any target rows remain, do not rerun into that target; run
   `--verify-only` and investigate first. The migration refuses populated
   tables.
3. Inspect `last_value, is_called` and `MAX(id)` for both identity sequences
   using the SQL in section 5. Re-read `sqlite_sequence` from the backup using
   `mode=ro` and use its `seq` values as the source high-water marks.
4. With staging writers still stopped and after confirming the row state,
   synchronize each sequence to `GREATEST(MAX(id), sqlite_sequence.seq)`.
   For the audited snapshot this is:

   ```sql
   SELECT setval(
       'public.interactions_interaction_id_seq'::regclass,
       GREATEST(
           COALESCE((SELECT MAX(interaction_id) FROM public.interactions), 0),
           7
       ),
       true
   );
   SELECT setval(
       'public.user_profiles_profile_id_seq'::regclass,
       GREATEST(
           COALESCE((SELECT MAX(profile_id) FROM public.user_profiles), 0),
           8
       ),
       true
   );
   ```

   Replace `7` and `8` with the sequence values printed from the current
   read-only backup if they differ. `setval` itself commits sequence state
   independently of a surrounding transaction.
5. Re-run `--verify-only`. Retry the migration only if the target tables are
   confirmed empty and the failure cause is understood. Do not drop or truncate
   staging data as an automatic recovery step.
