# VinoSense AI — Prediksi Kualitas Wine

API lokal untuk memperkirakan kategori skor panel pencicip red Vinho Verde dari 11 pengukuran laboratorium. Random Forest memilih kelas dan menghasilkan confidence. Gemini 3.5 Flash Lite menjelaskan hasil dalam bahasa Indonesia bila kunci tersedia. API menyimpan input dan hasil ke SQLite sebelum mengirim respons sukses.

## Jalankan

Dari folder yang berisi `app.py`, gunakan Python 3.11+ (diuji dengan 3.12).

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python train.py
python -m uvicorn app:app --reload
```

Di Windows PowerShell, aktifkan lingkungan dengan `.venv\Scripts\Activate.ps1`. Model hasil pelatihan juga disertakan sehingga langkah `python train.py` dapat dilewati saat demo. Untuk memakai Gemini, salin `.env.example` menjadi `.env`, isi `GEMINI_API_KEY` di komputer sendiri, lalu restart API. Tanpa kunci atau saat layanan gagal, penjelasan diawali **Ringkasan lokal**. Batas waktu total panggilan Gemini lima detik.

Buka [Swagger UI](http://127.0.0.1:8000/docs). Untuk dashboard, jalankan perintah berikut di terminal kedua dari folder proyek dan buka [dashboard lokal](http://127.0.0.1:5500).

```sh
python -m http.server 5500 --bind 127.0.0.1 --directory frontend
```

## Model dan evaluasi

Sumber data adalah **winequality-red.csv**, dari Cortez, Cerdeira, Almeida, Matos dan Reis (2009), CC BY 4.0. Target Low mencakup skor hingga 5, Medium skor 6, dan High skor 7 ke atas. Bila koneksi UCI gagal, skrip membuat data sintetis dengan seed 42 dan menandainya sebagai `synthetic` di terminal dan metadata model. Angka evaluasi di bawah berasal dari data UCI. [Dataset dan lisensi](https://archive.ics.uci.edu/dataset/186/wine+quality)

Dari 1.599 baris, 1.359 profil pengukuran unik dipakai agar salinan sampel tidak muncul di kedua bagian. Split 80/20 terstratifikasi (seed 42) menghasilkan 1.087 profil latih dan 272 profil uji. Pipeline mempelajari scaler hanya saat fit pada bagian latih. Random Forest dengan 200 pohon menangkap hubungan nonlinier antarparameter.

**Accuracy 62,50% · Macro F1 0,5842**. Baseline yang selalu memilih kelas terbanyak (Low) benar pada 128/272 sampel uji, atau 47,06%. Macro F1 memberi bobot sama pada ketiga kelas.

| Aktual ↓ / Prediksi → | Low | Medium | High |
|---|---:|---:|---:|
| Low | 91 | 34 | 3 |
| Medium | 37 | 65 | 5 |
| High | 2 | 21 | 14 |

Model paling sering mengira sampel High sebagai Medium (21 dari 37). Confidence adalah probabilitas kelas tertinggi menurut forest. Nilainya belum dikalibrasi terhadap frekuensi kebenaran pada sampel baru.

## Verifikasi prediksi dan log

Di Swagger, buka **POST /predict → Try it out → Execute**. Contoh bawaan berisi `citric_acid: 0`, nilai sah pada dataset ini. Simpan ID respons, lalu cari ID tersebut di riwayat.

```sh
curl -s http://127.0.0.1:8000/health
curl -s 'http://127.0.0.1:8000/history?limit=3'
curl -s http://127.0.0.1:8000/stats
sqlite3 -header -column predictions.sqlite3 'SELECT id, created_at, predicted_label, confidence FROM prediction_logs ORDER BY id DESC LIMIT 5;'
```

`GET /` juga mengembalikan status siap. Riwayat memakai urutan terbaru, timestamp UTC dan objek `input_payload`. Rentang limit adalah 1–100. Mengirim `pH: 6` atau SO₂ bebas di atas SO₂ total menghasilkan HTTP 422 dan tidak menambah log. Ulangi pembacaan riwayat setelah restart untuk memeriksa persistensi.

| Preset dashboard | Kelas teruji | Confidence |
|---|---|---:|
| Sampel High | High | 75,0% |
| Sampel Medium | Medium | 56,5% |
| Sampel Low | Low | 94,0% |

`train.py` menyiapkan data dan model. `app.py` memvalidasi request, menjalankan inferensi dan meminta penjelasan. `database.py` mengelola skema, transaksi dan agregasi. Kontrak mesin, termasuk batas setiap field, tersedia di [OpenAPI](http://127.0.0.1:8000/openapi.json).
