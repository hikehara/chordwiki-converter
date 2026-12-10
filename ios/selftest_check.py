"""シミュレータでの自動の動作確認（-cwSelfTest）の結果を判定する。GitHub Actions から呼ぶ。"""
import json
import sys

r = json.load(open(sys.argv[1], encoding="utf-8"))
checks = [
    ("ページが開く（版の表示）", r.get("version", "").startswith("版 ")),
    ("「ミュージックから選ぶ」が出る", r.get("musicButton") is True),
    ("YouTube の URL の欄と「動画を選ぶ」が出る", r.get("ytRow") is True and r.get("vidRow") is True),
    ("YouTube の動画を開く（マイクで聴き取る・中継のページ経由）", "mic" in r.get("ytModes", "") and "/ytframe.html?v=jNQXAC9IVRw" in r.get("ytSrc", "") and r.get("ytClosed") is True),
    ("音の出口と音量をアプリが答える（音量が小さいときの知らせに使う）", isinstance(r.get("outInfo"), dict) and isinstance(r["outInfo"].get("volume"), (int, float)) and 0 <= r["outInfo"]["volume"] <= 1),
    ("テキストの変換", r.get("textOut") == "[C]まだ見ぬ街の[G]地図をひらいて\n"),
    ("アプリから渡した音源を読み込む", "selftest.wav" in r.get("musicName", "")),
    ("音源で譜割り", r.get("audio", "").startswith("できました")),
    ("PDF の読み取り", "[C]Morning" in r.get("pdfOut", "") and "[F]Walking" in r.get("pdfOut", "")),
    ("画像の読み取り（OCR）", r.get("ocr", "").startswith("変換しました") and "Morning" in r.get("ocrOut", "")),
    ("音源だけからコードを聴き取る", r.get("heard", "").startswith("できました") and all(c in r.get("heardOut", "") for c in ("[C]", "[G]", "[Am]", "[F]"))),
    ("歌詞の書き起こしの設定が出る", r.get("sttSetting") is True),
    # 書き起こしそのものは、使える環境（iOS 26 以降の実機）なら文字が返り、使えない環境ならその旨の文言が返る
    ("歌詞の書き起こしに応える", isinstance(r.get("stt"), dict) and (r["stt"].get("tokens", 0) > 0 or bool(r["stt"].get("error")))),
    # ページ → アプリ → ページの受け渡し：使える環境なら歌詞の入った譜面になり、使えない環境ならコードだけになってその旨が出る
    ("音源だけから歌詞つきの譜面にする", r.get("sung", "").startswith("できました") and ("天気" in r.get("sungSheet", "") or "書き起こせませんでした" in r.get("sungNote", ""))),
    # 歌詞だけの材料＋音源：使える環境なら、歌詞は材料のまま・コードは音源から。使えない環境なら、その旨を出して歌詞をそのまま出力する
    ("歌詞の材料に、音源からコードを置く", (r.get("lyr", "").startswith("できました") and r.get("lyrKept") is True and r.get("lyrChords", 0) > 0)
        or (r.get("lyr", "").startswith("コードが見つからない") and "聴き取れず" in r.get("lyr", ""))),
]
failed = 0
for name, ok in checks:
    print(("::notice::PASS " if ok else "::error::FAIL ") + name)
    failed += 0 if ok else 1
print("::notice::ネットで調べる（参考・合否には入れない）：" + str(r.get("netFields", "")) + " ／ " + str(r.get("net", ""))[:80])
short = {k: (v if len(str(v)) < 160 else str(v)[:160] + "…") for k, v in r.items()}
print("::notice::" + json.dumps(short, ensure_ascii=False).replace("\n", "\\n")[:900])
if r.get("error"):
    print("::error::" + str(r["error"]).replace("\n", " | ")[:600])
sys.exit(1 if failed or r.get("error") else 0)
