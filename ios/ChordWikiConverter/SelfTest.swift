#if DEBUG
import Foundation
import WebKit

/// 自動の動作確認（シミュレータ用）。`-cwSelfTest` を付けて起動すると、アプリの中のページで
/// テキスト・音源（アプリ → ページの受け渡し）・PDF・画像の読み取りを順に動かし、結果を 1 行で出力して終了する。
/// ミュージックの曲を選ぶ画面そのものは、実機でしか確かめられない
extension WebViewController {
    private static var selfTestStarted = false

    /// ページの読み込みが 90 秒たっても終わらなければ、そのことを出して終わる
    func selfTestWatchPageLoad() {
        print("CWSELFTEST-PROGRESS launched"); fflush(stdout)
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
            guard !Self.selfTestStarted else { return }
            print("CWSELFTEST {\"error\":\"page did not finish loading in 90 s\"}"); fflush(stdout)
            exit(1)
        }
    }

    func selfTestLoadFailed(_ error: Error) {
        guard ProcessInfo.processInfo.arguments.contains("-cwSelfTest") else { return }
        print("CWSELFTEST {\"error\":\"page load failed: \(String(describing: error).replacingOccurrences(of: "\"", with: "'"))\"}"); fflush(stdout)
        exit(1)
    }

    func runSelfTest() {
        guard !Self.selfTestStarted else { return }
        Self.selfTestStarted = true
        print("CWSELFTEST-PROGRESS page loaded"); fflush(stdout)
        // 確認用の音源：C G Am F を 2 小節ずつ（100 BPM、約 19 秒）
        let rate = 22050, beat = 0.6
        let chords: [[Double]] = [[130.81, 261.63, 329.63, 392.0], [98.0, 246.94, 293.66, 392.0], [110.0, 261.63, 329.63, 440.0], [87.31, 261.63, 349.23, 440.0]]
        var samples = [Int16](repeating: 0, count: Int(Double(rate) * beat * 32))
        var seed: UInt32 = 12345
        for b in 0..<32 {
            let notes = chords[(b / 4) % 4], start = Int(Double(b) * beat * Double(rate)), len = Int(beat * Double(rate))
            for i in 0..<len {
                let t = Double(i) / Double(rate)
                var v = 0.0
                for (k, f) in notes.enumerated() { v += (k == 0 ? 0.9 : 0.45) * (sin(2 * .pi * f * t) + 0.5 * sin(4 * .pi * f * t) + 0.25 * sin(6 * .pi * f * t)) }
                v *= min(1, t / 0.005) * exp(-t / 0.35)
                if i < 260 { seed = seed &* 1103515245 &+ 12345; v += (b % 4 == 0 ? 1.6 : 0.9) * (Double(seed >> 16 & 0x7fff) / 16384 - 1) * exp(-Double(i) / 66) }
                samples[start + i] = Int16(max(-1, min(1, v / 4.5)) * 30000)
            }
        }
        let pcm = samples.withUnsafeBufferPointer { Data(buffer: $0) }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("selftest.wav")
        try? MusicImporter.wavFile(pcm: pcm, sampleRate: rate, channels: 1).write(to: url)
        let path = selfTestRegister(url)

        // 見張り：9 分たっても終わらなければ、その時点の画面の状態を出して終わる
        DispatchQueue.main.asyncAfter(deadline: .now() + 540) { [weak self] in
            self?.webView_callAsync("return JSON.stringify({timeout:true,status:document.getElementById('st').textContent,note:document.getElementById('rst').textContent,audio:document.getElementById('faudn').textContent,out:document.getElementById('out').value.slice(0,200)});", arguments: [:]) { result in
                if case .success(let value) = result { print("CWSELFTEST " + ((value as? String) ?? "{\"timeout\":true}")) } else { print("CWSELFTEST {\"timeout\":true}") }
                fflush(stdout)
                exit(1)
            }
        }

        webView_callAsync(Self.selfTestScript, arguments: ["musicURL": path]) { result in
            let line: String
            switch result {
            case .success(let value): line = (value as? String) ?? "{\"error\":\"no result\"}"
            case .failure(let error): line = "{\"error\":\"\(String(describing: error).replacingOccurrences(of: "\"", with: "'"))\"}"
            }
            print("CWSELFTEST " + line)
            fflush(stdout)
            exit(0)
        }
    }

    static let selfTestScript = #"""
    const out = {};
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const $ = id => document.getElementById(id);
    const done = /^(変換しました|できました|コードが見つからない|うまくいきません|この音源|材料を選ぶ|譜面が読み取れません|読み取りの部品|PDF を読む部品|パスワード|この PDF|テキストとして|画像を開け)/;
    async function convert(timeout) {
      $('st').textContent = ''; $('go').click();
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) { if (done.test($('st').textContent)) return $('st').textContent; await sleep(200); }
      return 'TIMEOUT: ' + $('st').textContent;
    }
    const setFiles = (id, list) => { const dt = new DataTransfer(); list.forEach(f => dt.items.add(f)); $(id).files = dt.files; $(id).dispatchEvent(new Event('change', { bubbles: true })); };
    try {
      out.version = $('ver').textContent;
      out.secureContext = window.isSecureContext;
      out.musicButton = !$('fmusrow').hidden;
      // 1) テキスト
      $('sheet').value = 'C           G\nまだ見ぬ街の地図をひらいて';
      out.text = await convert(20000); out.textOut = $('out').value;
      window.webkit.messageHandlers.cwNative.postMessage({ type: 'selftest', step: 'text ' + out.text });
      // 2) 音源：アプリが用意した一時ファイルを、ミュージックから取り込んだときと同じ経路でページに渡す
      window.cwNativeEvent({ type: 'music', ok: true, url: musicURL, name: 'selftest.wav' });
      for (let i = 0; i < 100 && !/selftest\.wav/.test($('faudn').textContent); i++) await sleep(100);
      out.musicName = $('faudn').textContent;
      $('sheet').value = '[C] [G] [Am] [F]\n[C]あさの[G]ひかりが[Am]さして[F]くる';
      out.audio = await convert(180000); out.audioOut = $('out').value;
      window.webkit.messageHandlers.cwNative.postMessage({ type: 'selftest', step: 'audio ' + out.audio });
      // 3) PDF（文字入り）：その場で小さな PDF を作って読ませる
      $('clr').click();
      const T = (x, y, size, s) => `BT /F1 ${size} Tf ${x} ${y} Td (${s}) Tj ET\n`;
      const content = T(50, 750, 12, 'C') + T(170, 750, 12, 'G') + T(290, 750, 12, 'Am') + T(50, 732, 14, 'Morning light is here again today')
        + T(50, 700, 12, 'F') + T(170, 700, 12, 'G') + T(290, 700, 12, 'C') + T(50, 682, 14, 'Walking down the quiet empty road');
      const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}endstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
      let pdf = '%PDF-1.4\n'; const offs = [];
      objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      const xref = pdf.length;
      pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      setFiles('fdoc', [new File([pdf], 'selftest.pdf', { type: 'application/pdf' })]);
      out.pdf = await convert(90000); out.pdfOut = $('out').value; out.pdfNote = $('rst').textContent;
      window.webkit.messageHandlers.cwNative.postMessage({ type: 'selftest', step: 'pdf ' + out.pdf });
      // 4) 画像（文字の読み取り）：その場で描いた画像を読ませる
      $('clr').click();
      const cv = document.createElement('canvas'); cv.width = 1200; cv.height = 520;
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.fillStyle = '#000';
      cx.font = '44px Helvetica'; cx.fillText('C', 60, 90); cx.fillText('G', 420, 90); cx.fillText('Am', 780, 90);
      cx.font = '52px Helvetica'; cx.fillText('Morning light is here again today', 60, 160);
      cx.font = '44px Helvetica'; cx.fillText('F', 60, 290); cx.fillText('G', 420, 290); cx.fillText('C', 780, 290);
      cx.font = '52px Helvetica'; cx.fillText('Walking down the quiet empty road', 60, 360);
      const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
      setFiles('fimg', [new File([blob], 'selftest.png', { type: 'image/png' })]);
      out.ocr = await convert(240000); out.ocrOut = $('out').value; out.ocrNote = $('rst').textContent;
    } catch (e) { out.error = String(e && e.stack || e); }
    return JSON.stringify(out);
    """#
}
#endif
