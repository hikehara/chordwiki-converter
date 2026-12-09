"""シミュレータでの自動の動作確認（-cwSelfTest）の結果を判定する。GitHub Actions から呼ぶ。"""
import json
import sys

r = json.load(open(sys.argv[1], encoding="utf-8"))
checks = [
    ("ページが開く（版の表示）", r.get("version", "").startswith("版 ")),
    ("「ミュージックから選ぶ」が出る", r.get("musicButton") is True),
    ("テキストの変換", r.get("textOut") == "[C]まだ見ぬ街の[G]地図をひらいて\n"),
    ("アプリから渡した音源を読み込む", "selftest.wav" in r.get("musicName", "")),
    ("音源で譜割り", r.get("audio", "").startswith("できました")),
    ("PDF の読み取り", "[C]Morning" in r.get("pdfOut", "") and "[F]Walking" in r.get("pdfOut", "")),
    ("画像の読み取り（OCR）", r.get("ocr", "").startswith("変換しました") and "Morning" in r.get("ocrOut", "")),
]
failed = 0
for name, ok in checks:
    print(("::notice::PASS " if ok else "::error::FAIL ") + name)
    failed += 0 if ok else 1
short = {k: (v if len(str(v)) < 160 else str(v)[:160] + "…") for k, v in r.items()}
print("::notice::" + json.dumps(short, ensure_ascii=False).replace("\n", "\\n")[:900])
if r.get("error"):
    print("::error::" + str(r["error"]).replace("\n", " | ")[:600])
sys.exit(1 if failed or r.get("error") else 0)
