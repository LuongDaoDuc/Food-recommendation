"""Safely migrate and verify the application's SQLite data in PostgreSQL."""

import argparse
import hashlib
import json
import math
import sqlite3
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
ORIGINAL_DB = (PROJECT_ROOT / "recommendations.db").resolve()

TABLES = {
    "interactions": {
        "columns": (
            "interaction_id", "user_id", "recipe_id", "rating", "timestamp",
        ),
        "primary_key": ("interaction_id",),
    },
    "user_profiles": {
        "columns": (
            "profile_id", "username", "dietary_preferences",
            "preferred_cuisines", "favorite_ingredients", "max_cook_time",
            "created_at",
        ),
        "primary_key": ("profile_id",),
    },
    "user_health_plans": {
        "columns": (
            "user_id", "gender", "age", "height_cm", "weight_kg",
            "activity_level", "goal", "bmi", "bmi_category",
            "body_fat_percentage", "body_fat_category", "bmr_kcal",
            "tdee_kcal", "target_daily_calories", "updated_at",
        ),
        "primary_key": ("user_id",),
    },
    "user_weekly_meal_plans": {
        "columns": (
            "user_id", "target_daily_calories", "goal", "meals_per_day",
            "plan_json", "updated_at",
        ),
        "primary_key": ("user_id",),
    },
}

JSON_COLUMNS = {
    "user_profiles": (
        "dietary_preferences", "preferred_cuisines", "favorite_ingredients",
    ),
    "user_weekly_meal_plans": ("plan_json",),
}

FLOAT_COLUMNS = {
    "user_health_plans": {
        "age", "height_cm", "weight_kg", "bmi", "body_fat_percentage",
    },
}

IDENTITY_COLUMNS = {
    "interactions": ("interaction_id",),
    "user_profiles": ("profile_id",),
}

EXPECTED_PG_TYPES = {
    "interactions": {
        "interaction_id": "bigint", "user_id": "text", "recipe_id": "bigint",
        "rating": "integer", "timestamp": "text",
    },
    "user_profiles": {
        "profile_id": "bigint", "username": "text",
        "dietary_preferences": "text", "preferred_cuisines": "text",
        "favorite_ingredients": "text", "max_cook_time": "integer",
        "created_at": "text",
    },
    "user_health_plans": {
        "user_id": "text", "gender": "text", "age": "double precision",
        "height_cm": "double precision", "weight_kg": "double precision",
        "activity_level": "text", "goal": "text", "bmi": "double precision",
        "bmi_category": "text", "body_fat_percentage": "double precision",
        "body_fat_category": "text", "bmr_kcal": "integer",
        "tdee_kcal": "integer", "target_daily_calories": "integer",
        "updated_at": "text",
    },
    "user_weekly_meal_plans": {
        "user_id": "text", "target_daily_calories": "integer",
        "goal": "text", "meals_per_day": "integer", "plan_json": "text",
        "updated_at": "text",
    },
}

EXPECTED_NULLABLE = {
    "interactions": set(),
    "user_profiles": {
        "dietary_preferences", "preferred_cuisines",
        "favorite_ingredients", "max_cook_time",
    },
    "user_health_plans": set(),
    "user_weekly_meal_plans": set(),
}

EXPECTED_UNIQUE_KEYS = {
    "user_profiles": {("username",)},
}


class MigrationError(Exception):
    """Raised when source or target does not meet migration safety checks."""


def _sqlite_uri(path):
    return path.resolve().as_uri() + "?mode=ro"


def _quote_sqlite_identifier(identifier):
    return '"' + identifier.replace('"', '""') + '"'


def _connect_sqlite_readonly(path):
    connection = sqlite3.connect(_sqlite_uri(path), uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def _inspect_sqlite(path):
    if not path.is_file():
        raise FileNotFoundError("SQLite backup does not exist: {}".format(path))
    if path.resolve() == ORIGINAL_DB:
        raise MigrationError(
            "--sqlite-path must name a separate backup, not the original "
            "recommendations.db."
        )

    connection = _connect_sqlite_readonly(path)
    try:
        checks = [row[0] for row in connection.execute(
            "PRAGMA integrity_check"
        ).fetchall()]
        if checks != ["ok"]:
            raise MigrationError(
                "SQLite integrity_check failed: {}".format("; ".join(checks))
            )
        connection.execute("BEGIN")

        snapshot = {}
        for table, spec in TABLES.items():
            quoted_table = _quote_sqlite_identifier(table)
            info = connection.execute(
                "PRAGMA table_info({})".format(quoted_table)
            ).fetchall()
            column_names = tuple(row["name"] for row in info)
            if column_names != spec["columns"]:
                raise MigrationError(
                    "Unexpected SQLite columns in {}: {}".format(
                        table, column_names
                    )
                )

            primary_key = tuple(
                row["name"] for row in sorted(
                    (row for row in info if row["pk"]),
                    key=lambda row: row["pk"],
                )
            )
            if primary_key != spec["primary_key"]:
                raise MigrationError(
                    "Unexpected SQLite primary key in {}: {}".format(
                        table, primary_key
                    )
                )

            where_pk_null = " OR ".join(
                "{} IS NULL".format(_quote_sqlite_identifier(column))
                for column in spec["primary_key"]
            )
            null_pk_count = connection.execute(
                "SELECT COUNT(*) FROM {} WHERE {}".format(
                    quoted_table, where_pk_null
                )
            ).fetchone()[0]
            if null_pk_count:
                raise MigrationError(
                    "{} has {} NULL primary-key values.".format(
                        table, null_pk_count
                    )
                )

            rows = connection.execute(
                "SELECT {} FROM {}".format(
                    ", ".join(
                        _quote_sqlite_identifier(column)
                        for column in spec["columns"]
                    ),
                    quoted_table,
                )
            ).fetchall()
            data_rows = [
                tuple(row[column] for column in spec["columns"])
                for row in rows
            ]
            source_count = connection.execute(
                "SELECT COUNT(*) FROM {}".format(quoted_table)
            ).fetchone()[0]
            if source_count != len(data_rows):
                raise MigrationError(
                    "SQLite row-count changed while reading {}: "
                    "COUNT(*)={}, rows fetched={}.".format(
                        table, source_count, len(data_rows)
                    )
                )
            data_rows.sort(key=lambda row: _row_sort_key(table, row))
            snapshot[table] = data_rows

            for column in JSON_COLUMNS.get(table, ()):
                column_index = spec["columns"].index(column)
                for row_number, row in enumerate(data_rows, 1):
                    value = row[column_index]
                    if value is None:
                        continue
                    if not isinstance(value, str):
                        raise MigrationError(
                            "{}.{} row {} is not TEXT.".format(
                                table, column, row_number
                            )
                        )
                    try:
                        json.loads(value)
                    except (TypeError, ValueError) as error:
                        raise MigrationError(
                            "Invalid JSON in {}.{} at row {}: {}".format(
                                table, column, row_number, error
                            )
                        ) from error

        sequence_rows = connection.execute(
            "SELECT name, seq FROM sqlite_sequence "
            "WHERE name IN ('interactions', 'user_profiles')"
        ).fetchall()
        sequences = {
            row["name"]: int(row["seq"])
            for row in sequence_rows
            if row["seq"] is not None
        }
        for table in IDENTITY_COLUMNS:
            if table not in sequences:
                raise MigrationError(
                    "sqlite_sequence has no entry for {}.".format(table)
                )

        return snapshot, sequences
    finally:
        connection.close()


def _normalize_value(table, column, value):
    if value is None:
        return None
    if column in FLOAT_COLUMNS.get(table, set()):
        number = float(value)
        if math.isnan(number):
            return {"float64": "nan"}
        if math.isinf(number):
            return {"float64": "inf" if number > 0 else "-inf"}
        return {"float64": number.hex()}
    if isinstance(value, bytes):
        return {"bytes": value.hex()}
    if isinstance(value, bool):
        return {"bool": value}
    if isinstance(value, int):
        return {"integer": value}
    if isinstance(value, str):
        return {"text": value}
    raise MigrationError(
        "Unsupported value type in {}.{}: {}".format(
            table, column, type(value).__name__
        )
    )


def _row_sort_key(table, row):
    columns = TABLES[table]["columns"]
    key_values = [
        _normalize_value(table, column, row[columns.index(column)])
        for column in TABLES[table]["primary_key"]
    ]
    return json.dumps(key_values, ensure_ascii=False, separators=(",", ":"))


def _table_digest(table, rows):
    digest = hashlib.sha256()
    columns = TABLES[table]["columns"]
    for row in rows:
        normalized = [
            _normalize_value(table, column, value)
            for column, value in zip(columns, row)
        ]
        encoded = json.dumps(
            normalized, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
        digest.update(len(encoded).to_bytes(8, "big"))
        digest.update(encoded)
    return digest.hexdigest()


def _print_source_plan(snapshot, sequences):
    print("SQLite source preflight: integrity_check=ok; PK NULLs=0")
    for table, rows in snapshot.items():
        columns = TABLES[table]["columns"]
        null_counts = {
            column: sum(
                row[index] is None for row in rows
            )
            for index, column in enumerate(columns)
            if any(row[index] is None for row in rows)
        }
        print(
            "  table={}: rows={}, columns={}, null_counts={}, sha256={}"
            .format(
                table, len(rows), ",".join(columns), null_counts,
                _table_digest(table, rows),
            )
        )
    sequence_targets = {}
    for table, columns in IDENTITY_COLUMNS.items():
        column = columns[0]
        index = TABLES[table]["columns"].index(column)
        max_id = max(
            (int(row[index]) for row in snapshot[table]),
            default=0,
        )
        sequence_targets[table] = max(max_id, sequences[table])
    print("  SQLite identity sequence high-water marks={}".format(sequences))
    print("  PostgreSQL sequence setval targets={}".format(sequence_targets))


def _load_psycopg():
    try:
        import psycopg
        from psycopg import sql
    except ImportError as error:
        raise MigrationError(
            "Missing PostgreSQL driver. Install with: "
            'python -m pip install "psycopg[binary]>=3.2,<4"'
        ) from error
    return psycopg, sql


def _pg_schema_name(connection):
    return connection.execute("SELECT current_schema()").fetchone()[0]


def _check_pg_schema(connection, sql):
    schema_name = _pg_schema_name(connection)
    for table, columns in EXPECTED_PG_TYPES.items():
        rows = connection.execute(
            """
            SELECT column_name, data_type, is_nullable, is_identity
            FROM information_schema.columns
            WHERE table_schema = %s AND table_name = %s
            ORDER BY ordinal_position
            """,
            (schema_name, table),
        ).fetchall()
        expected_names = tuple(columns)
        actual_names = tuple(row[0] for row in rows)
        if actual_names != expected_names:
            raise MigrationError(
                "PostgreSQL table {} has columns {}, expected {}. "
                "Apply Migrate_Data/001_init_postgres_schema.sql to an empty "
                "staging database first.".format(
                    table, actual_names, expected_names
                )
            )
        for row in rows:
            column, data_type, is_nullable, is_identity = row
            expected_type = columns[column]
            expected_nullability = (
                "YES" if column in EXPECTED_NULLABLE[table] else "NO"
            )
            if data_type != expected_type or is_nullable != expected_nullability:
                raise MigrationError(
                    "PostgreSQL column {}.{} is {} nullable={}, expected "
                    "{} nullable={}.".format(
                        table, column, data_type, is_nullable,
                        expected_type, expected_nullability,
                    )
                )
            expected_identity = (
                "YES" if column in IDENTITY_COLUMNS.get(table, ()) else "NO"
            )
            if is_identity != expected_identity:
                raise MigrationError(
                    "PostgreSQL identity mismatch for {}.{}.".format(
                        table, column
                    )
                )
        _check_pg_constraints(connection, sql, schema_name, table)
    return schema_name


def _check_pg_constraints(connection, sql, schema_name, table):
    relation = sql.Identifier(schema_name, table).as_string(connection)
    constraints = connection.execute(
        """
        SELECT contype, pg_get_constraintdef(oid)
        FROM pg_constraint
        WHERE conrelid = %s::regclass AND contype IN ('p', 'u', 'c', 'f')
        """,
        (relation,),
    ).fetchall()
    normalized = {
        kind: [
            "".join(definition.lower().replace('"', "").split())
            .replace("(", "").replace(")", "")
            for constraint_type, definition in constraints
            if constraint_type == kind
        ]
        for kind in ("p", "u", "c", "f")
    }

    expected_pk = "".join(
        TABLES[table]["primary_key"]
    ).lower()
    if normalized["p"] != ["primarykey{}".format(expected_pk)]:
        raise MigrationError(
            "PostgreSQL primary-key constraint mismatch for {}.".format(table)
        )

    expected_unique = [
        "unique{}".format("".join(columns))
        for columns in EXPECTED_UNIQUE_KEYS.get(table, set())
    ]
    if sorted(normalized["u"]) != sorted(expected_unique):
        raise MigrationError(
            "PostgreSQL UNIQUE constraints mismatch for {}.".format(table)
        )

    if table == "interactions":
        if (
            len(normalized["c"]) != 1
            or "rating>=1" not in normalized["c"][0]
            or "rating<=5" not in normalized["c"][0]
        ):
            raise MigrationError(
                "PostgreSQL rating CHECK constraint is missing or incorrect."
            )
    elif normalized["c"]:
        raise MigrationError(
            "Unexpected PostgreSQL CHECK constraint in {}.".format(table)
        )
    if normalized["f"]:
        raise MigrationError(
            "Unexpected PostgreSQL foreign key in {}; first migration must "
            "not add new foreign keys.".format(table)
        )


def _pg_rows(connection, sql, schema_name, table):
    spec = TABLES[table]
    query = sql.SQL("SELECT {columns} FROM {table}").format(
        columns=sql.SQL(", ").join(
            sql.Identifier(column) for column in spec["columns"]
        ),
        table=sql.Identifier(schema_name, table),
    )
    rows = [
        tuple(row)
        for row in connection.execute(query).fetchall()
    ]
    rows.sort(key=lambda row: _row_sort_key(table, row))
    return rows


def _pg_counts(connection, sql, schema_name):
    counts = {}
    for table in TABLES:
        query = sql.SQL("SELECT COUNT(*) FROM {}").format(
            sql.Identifier(schema_name, table)
        )
        counts[table] = connection.execute(query).fetchone()[0]
    return counts


def _assert_empty_target(connection, sql, schema_name):
    counts = _pg_counts(connection, sql, schema_name)
    populated = {table: count for table, count in counts.items() if count}
    if populated:
        raise MigrationError(
            "Refusing to migrate into non-empty staging tables: {}. "
            "Use a fresh, isolated staging database.".format(populated)
        )
    return counts


def _compare_rows(connection, sql, schema_name, snapshot):
    results = {}
    target_counts = _pg_counts(connection, sql, schema_name)
    for table, source_rows in snapshot.items():
        target_rows = _pg_rows(connection, sql, schema_name, table)
        if target_counts[table] != len(source_rows):
            raise MigrationError(
                "Row-count mismatch for {}: SQLite={}, PostgreSQL={}.".format(
                    table, len(source_rows), target_counts[table]
                )
            )
        if len(target_rows) != target_counts[table]:
            raise MigrationError(
                "PostgreSQL COUNT(*) changed while reading {}: "
                "COUNT(*)={}, rows fetched={}.".format(
                    table, target_counts[table], len(target_rows)
                )
            )
        columns = TABLES[table]["columns"]
        for row_number, (source_row, target_row) in enumerate(
            zip(source_rows, target_rows), 1
        ):
            source_normalized = tuple(
                _normalize_value(table, column, value)
                for column, value in zip(columns, source_row)
            )
            target_normalized = tuple(
                _normalize_value(table, column, value)
                for column, value in zip(columns, target_row)
            )
            if source_normalized != target_normalized:
                differing_columns = [
                    column for column, source_value, target_value in zip(
                        columns, source_normalized, target_normalized
                    )
                    if source_value != target_value
                ]
                raise MigrationError(
                    "Content mismatch in {} at ordered row {}; columns={}. "
                    "Row values are omitted to avoid logging personal data."
                    .format(table, row_number, differing_columns)
                )
        results[table] = {
            "count": len(source_rows),
            "sha256": _table_digest(table, source_rows),
        }
    return results


def _sequence_state(connection, sql, schema_name, table, column):
    sequence_name = connection.execute(
        "SELECT pg_get_serial_sequence(%s, %s)",
        ("{}.{}".format(schema_name, table), column),
    ).fetchone()[0]
    if not sequence_name:
        raise MigrationError(
            "No PostgreSQL identity sequence found for {}.{}.".format(
                table, column
            )
        )
    sequence_relation = connection.execute(
        """
        SELECT namespace.nspname, relation.relname
        FROM pg_class AS relation
        JOIN pg_namespace AS namespace
          ON namespace.oid = relation.relnamespace
        WHERE relation.oid = %s::regclass
        """,
        (sequence_name,),
    ).fetchone()
    if not sequence_relation:
        raise MigrationError(
            "Unexpected PostgreSQL sequence name: {}".format(sequence_name)
        )
    sequence_schema, sequence_relation_name = sequence_relation
    query = sql.SQL("SELECT last_value, is_called FROM {}").format(
        sql.Identifier(sequence_schema, sequence_relation_name)
    )
    last_value, is_called = connection.execute(query).fetchone()
    return (
        "{}.{}".format(sequence_schema, sequence_relation_name),
        int(last_value),
        bool(is_called),
    )


def _set_sequences(connection, sql, schema_name, source_sequences):
    for table, columns in IDENTITY_COLUMNS.items():
        column = columns[0]
        sqlite_high_water = source_sequences[table]
        sequence_name, _, _ = _sequence_state(
            connection, sql, schema_name, table, column
        )
        max_query = sql.SQL(
            "SELECT COALESCE(MAX({}), 0) FROM {}"
        ).format(
            sql.Identifier(column),
            sql.Identifier(schema_name, table),
        )
        max_id = int(connection.execute(max_query).fetchone()[0])
        high_water = max(max_id, sqlite_high_water)
        if high_water:
            query = sql.SQL(
                "SELECT setval(%s::regclass, "
                "GREATEST(COALESCE((SELECT MAX({}) FROM {}), 0), "
                "%s::bigint), true)"
            ).format(
                sql.Identifier(column),
                sql.Identifier(schema_name, table),
            )
            connection.execute(
                query,
                (sequence_name, sqlite_high_water),
            )
        else:
            connection.execute(
                "SELECT setval(%s::regclass, 1, false)",
                (sequence_name,),
            )


def _verify_sequences(connection, sql, schema_name, snapshot, source_sequences):
    for table, columns in IDENTITY_COLUMNS.items():
        column = columns[0]
        index = TABLES[table]["columns"].index(column)
        max_id = max(
            (int(row[index]) for row in snapshot[table]),
            default=0,
        )
        expected = max(max_id, source_sequences[table])
        sequence_name, last_value, is_called = _sequence_state(
            connection, sql, schema_name, table, column
        )
        if expected and (last_value != expected or not is_called):
            raise MigrationError(
                "Sequence mismatch for {}.{}: last_value={}, is_called={}, "
                "expected last_value={} and is_called=true.".format(
                    table, column, last_value, is_called, expected
                )
            )
        if not expected and (last_value != 1 or is_called):
            raise MigrationError(
                "Empty identity sequence mismatch for {}.{}: "
                "last_value={}, is_called={}.".format(
                    table, column, last_value, is_called
                )
            )
        print(
            "  sequence {} last_value={} is_called={}".format(
                sequence_name, last_value, is_called
            )
        )


def _verify_null_count(connection, sql, schema_name, snapshot):
    table = "user_profiles"
    column = "max_cook_time"
    source_nulls = sum(
        row[TABLES[table]["columns"].index(column)] is None
        for row in snapshot[table]
    )
    query = sql.SQL("SELECT COUNT(*) FROM {} WHERE {} IS NULL").format(
        sql.Identifier(schema_name, table), sql.Identifier(column)
    )
    target_nulls = connection.execute(query).fetchone()[0]
    if source_nulls != target_nulls:
        raise MigrationError(
            "max_cook_time NULL count mismatch: SQLite={}, PostgreSQL={}."
            .format(source_nulls, target_nulls)
        )
    print(
        "  user_profiles.max_cook_time NULL rows={}".format(target_nulls)
    )


def _report_verification(results):
    print("Verification passed: row counts and all column values match.")
    for table, result in results.items():
        print(
            "  table={}: rows={}, sha256={}".format(
                table, result["count"], result["sha256"]
            )
        )


def run_dry_run(pg_dsn, snapshot, sequences):
    psycopg, sql = _load_psycopg()
    _print_source_plan(snapshot, sequences)
    connection = psycopg.connect(pg_dsn, autocommit=False)
    try:
        database, schema_name = connection.execute(
            "SELECT current_database(), current_schema()"
        ).fetchone()
        _check_pg_schema(connection, sql)
        target_counts = _assert_empty_target(connection, sql, schema_name)
        print("DRY RUN: PostgreSQL connection={} schema={}".format(
            database, schema_name
        ))
        print("DRY RUN: current PostgreSQL row counts={}".format(target_counts))
        print("DRY RUN: no rows or sequences were changed.")
        connection.rollback()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def migrate(pg_dsn, snapshot, sequences):
    psycopg, sql = _load_psycopg()
    connection = psycopg.connect(pg_dsn, autocommit=False)
    try:
        schema_name = _check_pg_schema(connection, sql)
        _assert_empty_target(connection, sql, schema_name)

        for table, rows in snapshot.items():
            columns = TABLES[table]["columns"]
            statement = sql.SQL(
                "INSERT INTO {} ({}) VALUES ({})"
            ).format(
                sql.Identifier(schema_name, table),
                sql.SQL(", ").join(
                    sql.Identifier(column) for column in columns
                ),
                sql.SQL(", ").join(
                    sql.Placeholder() for _ in columns
                ),
            )
            with connection.cursor() as cursor:
                cursor.executemany(statement, rows)

        _compare_rows(connection, sql, schema_name, snapshot)
        _verify_null_count(connection, sql, schema_name, snapshot)
        _set_sequences(connection, sql, schema_name, sequences)
        _verify_sequences(connection, sql, schema_name, snapshot, sequences)
        results = _compare_rows(connection, sql, schema_name, snapshot)
        connection.commit()
        _report_verification(results)
        print("Migration committed successfully.")
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def verify_only(pg_dsn, snapshot, sequences):
    psycopg, sql = _load_psycopg()
    connection = psycopg.connect(pg_dsn, autocommit=False)
    try:
        connection.execute("SET TRANSACTION READ ONLY")
        schema_name = _check_pg_schema(connection, sql)
        results = _compare_rows(connection, sql, schema_name, snapshot)
        _verify_null_count(connection, sql, schema_name, snapshot)
        _verify_sequences(connection, sql, schema_name, snapshot, sequences)
        _report_verification(results)
        connection.rollback()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--sqlite-path", required=True,
        help="Path to the separate, validated SQLite backup (never the source DB)",
    )
    parser.add_argument("--pg-dsn", required=True, help="PostgreSQL staging DSN")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--dry-run", action="store_true")
    modes.add_argument("--verify-only", action="store_true")
    args = parser.parse_args(argv)

    try:
        sqlite_path = Path(args.sqlite_path).resolve()
        snapshot, sequences = _inspect_sqlite(sqlite_path)
        if args.dry_run:
            run_dry_run(args.pg_dsn, snapshot, sequences)
        elif args.verify_only:
            verify_only(args.pg_dsn, snapshot, sequences)
        else:
            _print_source_plan(snapshot, sequences)
            migrate(args.pg_dsn, snapshot, sequences)
    except (MigrationError, OSError, sqlite3.Error, ValueError) as error:
        print("Migration check failed: {}".format(error), file=sys.stderr)
        return 1
    except Exception as error:
        print(
            "Unexpected migration failure (transaction rolled back where "
            "applicable): {}".format(error),
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
