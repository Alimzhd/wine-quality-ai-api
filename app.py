import asyncio
import json
import logging
import os
import pickle
import sqlite3
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Annotated, Literal, Self

import httpx
import joblib
import pandas as pd
from dotenv import load_dotenv
from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ConfigDict, Field, model_validator

from database import get_recent_logs, get_summary_stats, init_db, log_prediction
from train import FEATURES, LABELS, MODEL_PATH

logger = logging.getLogger("uvicorn.error")
Label = Literal["Low", "Medium", "High"]


class WineInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)

    fixed_acidity: float = Field(gt=0, le=20, examples=[7.4])
    volatile_acidity: float = Field(gt=0, le=3, examples=[0.7])
    citric_acid: float = Field(ge=0, le=2, examples=[0.0])
    residual_sugar: float = Field(gt=0, le=50, examples=[1.9])
    chlorides: float = Field(gt=0, le=1, examples=[0.076])
    free_sulfur_dioxide: float = Field(gt=0, le=150, examples=[11.0])
    total_sulfur_dioxide: float = Field(gt=0, le=400, examples=[34.0])
    density: float = Field(ge=0.98, le=1.05, examples=[0.9978])
    pH: float = Field(ge=2, le=5, examples=[3.51])
    sulphates: float = Field(gt=0, le=3, examples=[0.56])
    alcohol: float = Field(ge=5, le=20, examples=[9.4])

    @model_validator(mode="after")
    def check_sulfur(self) -> Self:
        if self.free_sulfur_dioxide > self.total_sulfur_dioxide:
            raise ValueError("SO₂ bebas harus kurang dari atau sama dengan SO₂ total.")
        return self


class Prediction(BaseModel):
    id: int
    created_at: datetime
    predicted_label: Label
    confidence: float = Field(ge=0, le=1)
    ai_explanation: str


class HistoryEntry(Prediction):
    input_payload: WineInput


class Stats(BaseModel):
    total: int
    by_label: dict[Label, int]


@asynccontextmanager
async def lifespan(app: FastAPI):
    load_dotenv(MODEL_PATH.parent.parent / ".env")
    try:
        artifact = joblib.load(MODEL_PATH)
        model = artifact["model"]
        if (artifact["features"] != FEATURES or list(model.feature_names_in_) != FEATURES
                or set(model.classes_) != set(LABELS)):
            raise ValueError("Skema model berbeda dari kontrak API.")
    except (OSError, EOFError, KeyError, TypeError, ValueError, AttributeError,
            ImportError, IndexError, pickle.UnpicklingError) as exc:
        raise RuntimeError("Model gagal dimuat. Jalankan python train.py lalu mulai ulang API.") from exc
    init_db()
    app.state.model = model
    key = os.getenv("GEMINI_API_KEY", "").strip()
    app.state.gemini = None
    if key and key != "your_api_key_here":
        options = types.HttpOptions(timeout=4000, retry_options=types.HttpRetryOptions(attempts=1))
        async with genai.Client(api_key=key, http_options=options).aio as client:
            app.state.gemini = client
            yield
    else:
        yield


app = FastAPI(title="VinoSense AI", version="1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(?:localhost|127\.0\.0\.1)(?::[0-9]+)?",
    allow_methods=["GET", "POST"], allow_headers=["Content-Type"],
)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, exc: RequestValidationError):
    details = [{key: error[key] for key in ("loc", "msg", "type")} for error in exc.errors()]
    return JSONResponse({"detail": details}, status_code=422)


@app.exception_handler(sqlite3.Error)
async def database_error(request: Request, exc: sqlite3.Error):
    logger.error("SQLite gagal pada %s", request.url.path, exc_info=exc)
    return JSONResponse({"detail": "Basis data tidak tersedia."}, status_code=503)


@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception):
    logger.error("Kesalahan internal pada %s", request.url.path, exc_info=exc)
    return JSONResponse({"detail": "Terjadi kesalahan pada server."}, status_code=500)


async def explain_wine(client, wine: WineInput, label: str, confidence: float) -> str:
    if client is not None:
        try:
            async with asyncio.timeout(5):
                response = await client.models.generate_content(
                    model="gemini-2.5-flash",
                    contents=json.dumps({"kelas": label, "confidence": confidence, **wine.model_dump()}),
                    config=types.GenerateContentConfig(
                        system_instruction=(
                            "Anda menjelaskan hasil model red Vinho Verde kepada peserta kelas. "
                            "Tulis 2–3 kalimat singkat dalam bahasa Indonesia, teks polos. "
                            "Sebutkan kelas persis seperti diberikan dan satu pengukuran beserta satuannya. "
                            "Alkohol dalam persen volume, pH tanpa satuan. Nyatakan ketidakpastian "
                            "sebagai keyakinan model. Hindari mengarang aroma, rasa, atau hubungan sebab-akibat."
                        ),
                        temperature=0.2, max_output_tokens=160,
                        thinking_config=types.ThinkingConfig(thinking_budget=0),
                    ),
                )
            summary = (response.text or "").strip()
            if summary:
                return summary
        except (errors.APIError, httpx.TransportError, TimeoutError) as exc:
            logger.info("Ringkasan lokal digunakan (%s)", type(exc).__name__)
    return (
        f"Ringkasan lokal — model memprediksi kelas {label} dengan keyakinan {confidence:.0%}. "
        f"Sampel memiliki alkohol {wine.alcohol:g}% vol dan pH {wine.pH:g}."
    )


@app.get("/")
@app.get("/health")
def health() -> dict[str, str | bool]:
    return {"status": "ok", "model_loaded": True}


@app.post("/predict", response_model=Prediction)
async def predict_wine(wine: WineInput, request: Request):
    payload = wine.model_dump()
    model = request.app.state.model
    frame = pd.DataFrame([payload], columns=FEATURES)
    probabilities = (await asyncio.to_thread(model.predict_proba, frame))[0]
    winner = probabilities.argmax()
    label = str(model.classes_[winner])
    confidence = float(probabilities[winner])
    summary = await explain_wine(request.app.state.gemini, wine, label, confidence)
    return await asyncio.to_thread(log_prediction, payload, label, confidence, summary)


@app.get("/history", response_model=list[HistoryEntry])
def history(limit: Annotated[int, Query(ge=1, le=100)] = 20):
    return get_recent_logs(limit)


@app.get("/stats", response_model=Stats)
def stats():
    return get_summary_stats()
