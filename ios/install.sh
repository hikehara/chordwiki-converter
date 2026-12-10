#!/bin/bash
# ChordWiki 変換ツールのアプリを、Mac につないだ iPhone・iPad に入れる。
#
#   使い方（Mac のターミナルで）：
#     bash ios/install.sh
#
# 必要なもの：Xcode、Xcode に追加した Apple ID、ケーブル（または同じ Wi-Fi）でつないだ iPhone・iPad。
# 足りないものがあれば、何をすればよいかを表示して止まる。何度実行してもよい。
set -uo pipefail
cd "$(dirname "$0")"
BUNDLE_ID="io.github.hikehara.chordwikiconverter"
say()  { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }
stop() { printf '\n\033[1;31m✖ %s\033[0m\n' "$1" >&2; shift; for l in "$@"; do printf '   %s\n' "$l" >&2; done; exit 1; }

# ---- 1. Xcode
say "Xcode を確かめています"
if ! xcodebuild -version >/dev/null 2>&1; then
  stop "Xcode が使えません。" \
       "1) App Store で「Xcode」を入れる（無料。時間がかかります）" \
       "2) Xcode を一度開き、追加の部品のインストールと利用規約への同意を済ませる" \
       "3) もう一度このコマンドを実行する"
fi
xcodebuild -version | head -1

# ---- 2. 署名に使うチーム（Xcode に追加した Apple ID）
say "Apple ID（署名用のチーム）を探しています"
TEAM="${DEVELOPMENT_TEAM:-}"
if [ -z "$TEAM" ]; then
  # Xcode の設定に入っているチームを読む（入っている場所の名前は Xcode の版で違うので、両方を見る）
  for KEY in IDEProvisioningTeamByIdentifier IDEProvisioningTeams; do
    TEAM=$(/usr/libexec/PlistBuddy -c "Print :$KEY" "$HOME/Library/Preferences/com.apple.dt.Xcode.plist" 2>/dev/null \
           | awk '/teamID = /{print $3}' | head -1)
    [ -n "$TEAM" ] && break
  done
fi
if [ -z "$TEAM" ]; then
  open -a Xcode 2>/dev/null || true
  stop "Xcode に Apple ID が追加されていません。" \
       "1) Xcode のメニュー「Xcode」→「Settings…」→「Accounts」を開く" \
       "2) 左下の「＋」→「Apple ID」で、ご自分の Apple ID でサインインする" \
       "3) もう一度このコマンドを実行する"
fi
echo "チーム ID を見つけました"

# ---- 3. つないである iPhone・iPad
say "iPhone・iPad を探しています"
JSON=$(mktemp)
xcrun devicectl list devices --json-output "$JSON" >/dev/null 2>&1
DEVICE=$(python3 - "$JSON" <<'PY'
import json, sys
try:
    devices = json.load(open(sys.argv[1]))["result"]["devices"]
except Exception:
    devices = []
ok = []
for d in devices:
    hw, conn = d.get("hardwareProperties", {}), d.get("connectionProperties", {})
    if hw.get("platform") != "iOS" or hw.get("reality") == "virtual":
        continue
    if conn.get("pairingState") != "paired" or conn.get("tunnelState") == "unavailable":
        continue
    ok.append((0 if conn.get("transportType") == "wired" else 1, d.get("identifier", ""), d.get("deviceProperties", {}).get("name", "")))
ok.sort()
if ok:
    print(ok[0][1] + "\t" + ok[0][2])
PY
)
rm -f "$JSON"
if [ -z "$DEVICE" ]; then
  stop "つないである iPhone・iPad が見つかりません。" \
       "1) iPhone をケーブルで Mac につなぎ、ロックを解除する" \
       "2) iPhone に「このコンピュータを信頼しますか？」と出たら「信頼」を選ぶ" \
       "3) iPhone の「設定」→「プライバシーとセキュリティ」→「デベロッパモード」をオンにする（初回だけ。再起動が入ります）" \
       "4) もう一度このコマンドを実行する"
fi
DEVICE_ID=$(printf '%s' "$DEVICE" | cut -f1)
echo "入れる先：$(printf '%s' "$DEVICE" | cut -f2)"

# ---- 4. ビルド（署名つき）
say "アプリを作っています（初回は数分かかります）"
LOG=$(mktemp)
if ! xcodebuild -project ChordWikiConverter.xcodeproj -scheme ChordWikiConverter -configuration Release \
      -destination "id=$DEVICE_ID" -derivedDataPath build \
      -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
      DEVELOPMENT_TEAM="$TEAM" build >"$LOG" 2>&1; then
  grep -E "error:" "$LOG" | sort -u | head -12 >&2
  if grep -q -E "errSecInternalComponent|User interaction is not allowed" "$LOG"; then
    stop "署名に使う鍵（キーチェーン）がロックされています。SSH（Termius など）経由で実行すると起きます。" \
         "1) 次のコマンドを実行し、Mac のログインパスワードを入力する：" \
         "     security unlock-keychain ~/Library/Keychains/login.keychain-db" \
         "2) もう一度このコマンドを実行する（または、Mac の画面で「ターミナル」を開いて実行する）"
  fi
  stop "アプリを作れませんでした（くわしい記録：$LOG）。" \
       "「No Account for Team」「No profiles」などと出ているときは、Xcode の「Settings…」→「Accounts」で Apple ID にサインインし直してください。" \
       "「bundle identifier … not available」と出ているときは、ios/README.md の「署名を設定する」を見てください。"
fi
rm -f "$LOG"
APP="build/Build/Products/Release-iphoneos/ChordWikiConverter.app"
[ -d "$APP" ] || stop "作ったアプリが見つかりません：$APP"

# ---- 5. 入れて、開く
say "iPhone・iPad に入れています"
xcrun devicectl device install app --device "$DEVICE_ID" "$APP" || stop "入れられませんでした。" "iPhone のロックを解除して、もう一度実行してください。"
if xcrun devicectl device process launch --device "$DEVICE_ID" "$BUNDLE_ID" >/dev/null 2>&1; then
  say "入りました。iPhone でアプリが開いています。"
else
  say "入りました。"
  printf '   初回は、iPhone の「設定」→「一般」→「VPN とデバイス管理」で、ご自分の Apple ID の App を「信頼」してから、ホーム画面の「ChordWiki変換」を開いてください。\n'
fi
printf '\n   無料の Apple ID の場合、アプリの有効期限は 7 日です。開けなくなったら、もう一度このコマンドを実行してください。\n'
