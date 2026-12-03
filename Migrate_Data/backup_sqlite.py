"""Create a validated, read-only SQLite backup without modifying the source."""

import argparse
import sqlite3
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
ORIGINAL_DB = (PROJECT_ROOT / "recommendations.db").resolve()


def _readonly_uri(path):
    return path.resolve().as_uri() + "?mode=ro"


def _integrity_check(path):
    connection = sqlite3.connect(_readonly_uri(path), uri=True)
    try:
        rows = connection.execute("PRAGMA integrity_check").fetchall()
        messages = [row[0] for row in rows]
        if messages != ["ok"]:
            raise RuntimeError(
                "SQLite integrity_check failed for {}: {}".format(
                    path, "; ".join(messages)
                )
            )
    finally:
        connection.close()


def create_backup(source_path, backup_path):
    source = Path(source_path).resolve()
    destination = Path(backup_path).resolve()
    if source == destination:
        raise ValueError("Source and backup paths must be different.")
    if destination == ORIGINAL_DB:
        raise ValueError(
            "The original recommendations.db cannot be used as a backup target."
        )
    if not source.is_file():
        raise FileNotFoundError("SQLite source does not exist: {}".format(source))
    if destination.exists():
        raise FileExistsError(
            "Refusing to overwrite an existing backup: {}".format(destination)
        )

    destination.parent.mkdir(parents=True, exist_ok=True)
    _integrity_check(source)

    source_connection = sqlite3.connect(_readonly_uri(source), uri=True)
    backup_connection = None
    try:
        backup_connection = sqlite3.connect(str(destination))
        source_connection.backup(backup_connection)
        backup_connection.close()
        backup_connection = None
    except Exception:
        if backup_connection is not None:
            backup_connection.close()
        raise
    finally:
        source_connection.close()

    _integrity_check(destination)
    destination.chmod(destination.stat().st_mode & ~0o222)
    print("Backup created and verified: {}".format(destination))
    print("Backup bytes: {}".format(destination.stat().st_size))
    print("Source opened read-only; existing backup files are never overwritten.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-path", required=True, help="Original SQLite DB")
    parser.add_argument("--backup-path", required=True, help="New backup path")
    args = parser.parse_args(argv)
    try:
        create_backup(args.source_path, args.backup_path)
    except (OSError, sqlite3.Error, RuntimeError, ValueError) as error:
        print("Backup failed: {}".format(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
