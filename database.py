import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

DB_PATH = Path(__file__).resolve().with_name("predictions.sqlite3")


def init_db() -> None:
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS prediction_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                input_payload TEXT NOT NULL,
                predicted_label TEXT NOT NULL,
                confidence REAL NOT NULL,
                ai_explanation TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE INDEX IF NOT EXISTS idx_prediction_logs_created
            ON prediction_logs (created_at DESC, id DESC)
        """)


def log_prediction(payload: dict[str, float], label: str, confidence: float, explanation: str) -> dict:
    created_at = datetime.now(UTC).isoformat(timespec="microseconds")
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        cursor = conn.execute("""
            INSERT INTO prediction_logs
                (created_at, input_payload, predicted_label, confidence, ai_explanation)
            VALUES (?, ?, ?, ?, ?)
        """, (created_at, json.dumps(payload), label, confidence, explanation))
        prediction_id = cursor.lastrowid
    return {
        "id": prediction_id, "created_at": created_at, "predicted_label": label,
        "confidence": confidence, "ai_explanation": explanation,
    }


def get_recent_logs(limit: int) -> list[dict]:
    with closing(sqlite3.connect(DB_PATH)) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("""
            SELECT id, created_at, input_payload, predicted_label, confidence, ai_explanation
            FROM prediction_logs ORDER BY created_at DESC, id DESC LIMIT ?
        """, (limit,)).fetchall()
    return [dict(row) | {"input_payload": json.loads(row["input_payload"])} for row in rows]


def get_summary_stats() -> dict:
    with closing(sqlite3.connect(DB_PATH)) as conn:
        counts = conn.execute("""
            SELECT predicted_label, COUNT(id) FROM prediction_logs GROUP BY predicted_label
        """).fetchall()
    by_label = {"Low": 0, "Medium": 0, "High": 0} | dict(counts)
    return {"total": sum(by_label.values()), "by_label": by_label}
