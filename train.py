from io import BytesIO
from pathlib import Path
from random import Random
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.request import urlopen
from zipfile import ZipFile

import joblib
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

MODEL_PATH = Path(__file__).resolve().parent / "model" / "wine_model.pkl"
UCI_URL = "https://archive.ics.uci.edu/static/public/186/wine+quality.zip"
FEATURES = [
    "fixed_acidity", "volatile_acidity", "citric_acid", "residual_sugar",
    "chlorides", "free_sulfur_dioxide", "total_sulfur_dioxide", "density",
    "pH", "sulphates", "alcohol",
]
LABELS = ["Low", "Medium", "High"]


def synthetic_wine() -> pd.DataFrame:
    rng = Random(42)
    rows = []
    for _ in range(600):
        free = rng.randint(2, 50)
        alcohol = rng.uniform(8.5, 14)
        volatile = rng.uniform(0.12, 1.2)
        score = alcohol - 2.5 * volatile + rng.gauss(0, 0.6)
        rows.append([
            rng.uniform(5, 14), volatile, rng.uniform(0, 0.8), rng.uniform(1, 12),
            rng.uniform(0.02, 0.2), free, free + rng.randint(4, 100),
            rng.uniform(0.991, 1.003), rng.uniform(2.9, 3.9),
            rng.uniform(0.3, 1.4), alcohol, 5 if score < 9.2 else 6 if score < 11.2 else 7,
        ])
    return pd.DataFrame(rows, columns=[*FEATURES, "quality"])


def load_wine() -> tuple[pd.DataFrame, str]:
    try:
        with urlopen(UCI_URL, timeout=12) as response:
            archive = response.read()
    except HTTPError:
        raise
    except (URLError, TimeoutError, ConnectionError) as exc:
        print(f"UCI tidak terjangkau ({exc}). Memakai data sintetis untuk demo.")
        return synthetic_wine(), "synthetic"

    with ZipFile(BytesIO(archive)) as source, source.open("winequality-red.csv") as csv:
        frame = pd.read_csv(csv, sep=";")
    frame.columns = frame.columns.str.replace(" ", "_")
    return frame, "UCI winequality-red.csv"


def main() -> None:
    data, source = load_wine()
    # Pengukuran identik dapat muncul berulang pada data UCI dan bocor ke set uji.
    data = data.drop_duplicates(subset=FEATURES)
    labels = pd.cut(data["quality"], [-1, 5, 6, 10], labels=LABELS)
    train_x, test_x, train_y, test_y = train_test_split(
        data[FEATURES], labels, test_size=0.2, random_state=42, stratify=labels,
    )
    model = make_pipeline(StandardScaler(), RandomForestClassifier(n_estimators=200, random_state=42))
    model.fit(train_x, train_y)
    predicted = model.predict(test_x)
    print(f"{source} | train={len(train_y)} | test={len(test_y)}")
    print(f"Accuracy: {accuracy_score(test_y, predicted):.4f}")
    print(f"Macro F1: {f1_score(test_y, predicted, average='macro'):.4f}")
    print("Confusion matrix (aktual × prediksi; Low, Medium, High)")
    print(confusion_matrix(test_y, predicted, labels=LABELS))
    MODEL_PATH.parent.mkdir(exist_ok=True)
    with NamedTemporaryFile(dir=MODEL_PATH.parent, delete=False) as temp:
        joblib.dump({"model": model, "features": FEATURES, "source": source}, temp, compress=3)
    Path(temp.name).replace(MODEL_PATH)


if __name__ == "__main__":
    main()
