#if DEBUG
import AVFoundation
import Foundation
import WebKit

/// 自動の動作確認（シミュレータ用）。`-cwSelfTest` を付けて起動すると、アプリの中のページで
/// YouTube の欄の表示・テキスト・音源（アプリ → ページの受け渡し）・PDF・画像の読み取り・音源だけからの聴き取りを順に動かし、
/// 最後に歌詞の書き起こし（合成した声で）を試して、結果を 1 行で出力して終了する（同じ内容を、一時フォルダの selftest-result.json にも残す）。
/// ミュージックの曲を選ぶ画面そのものは、実機でしか確かめられない。歌詞の書き起こしは、シミュレータでは使えないことがある
extension WebViewController {
    private static var selfTestStarted = false

    /// 結果の置き場所。確かめる側（GitHub Actions）は、まずこのファイルを読む
    nonisolated private static var selfTestResultURL: URL { FileManager.default.temporaryDirectory.appendingPathComponent("selftest-result.json") }

    /// 結果の 1 行を出して終わる。出力（疑似端末）は、読み手に届く前にアプリが終わると途中で切れることがある
    /// （遅いシミュレータで、結果の行が途中までしか届かなかった）ので、同じ内容をファイルにも残してから終わる
    nonisolated private static func selfTestFinish(_ line: String, code: Int32) -> Never {
        try? line.write(to: selfTestResultURL, atomically: true, encoding: .utf8)
        print("CWSELFTEST " + line); fflush(stdout)
        exit(code)
    }

    /// ページの読み込みが 90 秒たっても終わらなければ、そのことを出して終わる
    func selfTestWatchPageLoad() {
        try? FileManager.default.removeItem(at: Self.selfTestResultURL)
        print("CWSELFTEST-PROGRESS launched"); fflush(stdout)
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
            guard !Self.selfTestStarted else { return }
            WebViewController.selfTestFinish("{\"error\":\"page did not finish loading in 90 s\"}", code: 1)
        }
    }

    func selfTestLoadFailed(_ error: Error) {
        guard ProcessInfo.processInfo.arguments.contains("-cwSelfTest") else { return }
        WebViewController.selfTestFinish("{\"error\":\"page load failed: \(String(describing: error).replacingOccurrences(of: "\"", with: "'"))\"}", code: 1)
    }

    /// 開発用：`-cwProbe <JavaScript（またはそのファイルのパス）>` を付けて起動すると、ページの中でそれを動かし、
    /// 返した文字列を 1 行で出力して終了する（途中経過は、ページから selftest の知らせで出せる）
    func runProbe() {
        guard !Self.selfTestStarted else { return }
        Self.selfTestStarted = true
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-cwProbe"), i + 1 < args.count else { print("CWPROBE {\"error\":\"no script\"}"); exit(1) }
        let script = (try? String(contentsOfFile: args[i + 1], encoding: .utf8)) ?? args[i + 1]
        if args.contains("-cwProbeAudio") { // 音の出口と音量を 2 秒ごとに書き出す（マイクで聴き取るときの確認用）
            Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
                let s = AVAudioSession.sharedInstance()
                let outs = s.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ",")
                let ins = s.currentRoute.inputs.map { $0.portType.rawValue }.joined(separator: ",")
                print("CWSELFTEST-PROGRESS audio cat=\(s.category.rawValue) mode=\(s.mode.rawValue) out=\(outs) in=\(ins) vol=\(s.outputVolume) other=\(s.isOtherAudioPlaying)"); fflush(stdout)
            }
        }
        webView_callAsync(script, arguments: [:]) { result in
            switch result {
            case .success(let value): print("CWPROBE " + ((value as? String) ?? String(describing: value)))
            case .failure(let error): print("CWPROBE {\"error\":\"\(String(describing: error).replacingOccurrences(of: "\"", with: "'"))\"}")
            }
            fflush(stdout)
            exit(0)
        }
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
                if case .success(let value) = result, let text = value as? String { WebViewController.selfTestFinish(text, code: 1) }
                WebViewController.selfTestFinish("{\"timeout\":true}", code: 1)
            }
        }

        webView_callAsync(Self.selfTestScript, arguments: ["musicURL": path]) { [weak self] result in
            var line: String
            switch result {
            case .success(let value): line = (value as? String) ?? "{\"error\":\"no result\"}"
            case .failure(let error): line = "{\"error\":\"\(String(describing: error).replacingOccurrences(of: "\"", with: "'"))\"}"
            }
            print("CWSELFTEST-PROGRESS page steps done"); fflush(stdout)
            // 歌詞の書き起こしを試し、その結果を足して出力する
            let finish: ([String: Any]) -> Void = { more in
                if var all = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] {
                    for (k, v) in more { all[k] = v }
                    if let data = try? JSONSerialization.data(withJSONObject: all), let text = String(data: data, encoding: .utf8) { line = text }
                }
                WebViewController.selfTestFinish(line, code: 0)
            }
            if let self { self.selfTestTranscribe(completion: finish) } else { finish(["stt": ["error": "no view"]]) }
        }
    }

    /// 書き起こしの確認：合成した声（日本語）を音声ファイルにして、
    ///  1) アプリ側だけで書き起こし、文字と時刻が返るかを見る
    ///  2) その声を「音源だけ」としてページに渡し、ページ → アプリ → ページの受け渡しを通して、歌詞の入った譜面になるかを見る
    /// 書き起こしが使えない環境（シミュレータなど）では、その旨（エラーの文言）が返る
    private func selfTestTranscribe(completion: @escaping ([String: Any]) -> Void) {
        let synth = AVSpeechSynthesizer()
        let utterance = AVSpeechUtterance(string: "今日はとてもいい天気です。明日も晴れるといいですね。週末は、みんなで海へ出かけましょう。")
        utterance.voice = AVSpeechSynthesisVoice(language: "ja-JP")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("selftest-voice.wav")
        try? FileManager.default.removeItem(at: url)
        var pcm = Data()
        var rate = 22050
        var finished = false
        var synthDone = false
        let finish: ([String: Any]) -> Void = { result in
            DispatchQueue.main.async {
                guard !finished else { return }
                finished = true
                synth.stopSpeaking(at: .immediate)
                completion(result)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 240) { finish(["stt": ["error": "timeout", "bytes": pcm.count]]) }
        synth.write(utterance) { [weak self] buffer in
            guard let buf = buffer as? AVAudioPCMBuffer else { return }
            let n = Int(buf.frameLength)
            if n > 0 { // 合成された声を、16 ビットの波形として集める
                rate = Int(buf.format.sampleRate)
                var samples = [Int16](repeating: 0, count: n)
                if let p = buf.int16ChannelData { for i in 0..<n { samples[i] = p[0][i] } }
                else if let p = buf.floatChannelData { for i in 0..<n { samples[i] = Int16(max(-1, min(1, p[0][i])) * 32767) } }
                else if let p = buf.int32ChannelData { for i in 0..<n { samples[i] = Int16(truncatingIfNeeded: p[0][i] >> 16) } }
                samples.withUnsafeBufferPointer { pcm.append(Data(buffer: $0)) }
                return
            }
            // 合成が終わった（終わりの知らせが 2 回届くことがあるので、1 回だけ進める）
            guard !synthDone else { return }
            synthDone = true
            guard !pcm.isEmpty, (try? MusicImporter.wavFile(pcm: pcm, sampleRate: rate, channels: 1).write(to: url)) != nil else {
                finish(["stt": ["error": "no speech synthesized"]]); return
            }
            Task {
                var stt: [String: Any]
                do {
                    let tokens = try await LyricsTranscriber().transcribe(wav: url, locale: "ja-JP") { _ in }
                    stt = ["tokens": tokens.count, "text": tokens.map { $0[0] as? String ?? "" }.joined(), "lastEnd": (tokens.last?[2] as? Double) ?? -1]
                } catch {
                    stt = ["error": error.localizedDescription]
                }
                stt["bytes"] = pcm.count
                print("CWSELFTEST-PROGRESS stt " + ((stt["error"] as? String) ?? "tokens \(stt["tokens"] ?? 0)")); fflush(stdout)
                await MainActor.run {
                    guard let self else { finish(["stt": stt]); return }
                    let path = self.selfTestRegister(url)
                    self.webView_callAsync(Self.selfTestScript2, arguments: ["voiceURL": path]) { result in
                        var more: [String: Any] = ["stt": stt]
                        if case .success(let value) = result, let text = value as? String,
                           let obj = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] {
                            for (k, v) in obj { more[k] = v }
                        } else if case .failure(let error) = result {
                            more["sungError"] = String(describing: error)
                        }
                        finish(more)
                    }
                }
            }
        }
    }

    /// 2 つ目の確認：声の音源だけを渡して変換する（歌詞の書き起こしを、ページからアプリに頼む経路）
    static let selfTestScript2 = #"""
    const out = {};
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const $ = id => document.getElementById(id);
    try {
      $('clr').click();
      $('lg').value = 'ja-JP';
      window.cwNativeEvent({ type: 'music', ok: true, url: voiceURL, name: 'selftest-voice.wav' });
      for (let i = 0; i < 100 && !/selftest-voice\.wav/.test($('faudn').textContent); i++) await sleep(100);
      $('st').textContent = ''; $('go').click();
      const t0 = Date.now();
      while (Date.now() - t0 < 200000 && !/^(できました|うまくいきません|この音源|コードが見つからない)/.test($('st').textContent)) await sleep(200);
      out.sung = $('st').textContent; out.sungSheet = $('sheet').value; out.sungNote = $('rst').textContent; out.sungOut = $('out').value;
      // 歌詞だけの材料＋音源：歌詞の文字は材料のまま（漢字の使い方が書き起こしと違っていても）、コードは音源から置く
      const lyrics = ['今日はとても良い天気です', '明日も晴れると良いですね', '', '週末は、皆で海へ出掛けましょう'];
      $('sheet').value = lyrics.join('\n'); $('st').textContent = ''; $('go').click();
      const t1 = Date.now();
      while (Date.now() - t1 < 200000 && !/^(できました|うまくいきません|この音源|コードが見つからない)/.test($('st').textContent)) await sleep(200);
      out.lyr = $('st').textContent; out.lyrSheet = $('sheet').value; out.lyrNote = $('rst').textContent;
      out.lyrKept = lyrics.filter(l => l).every(l => $('sheet').value.split('\n').some(x => x.replace(/\[[^\]]*\]/g, '') === l));
      out.lyrChords = ($('sheet').value.match(/\[[A-G][^\]]*\]/g) || []).length;
      // 「ネットで調べる」（知らせるだけ。通信できない環境もあるので、合否には入れない）
      $('clr').click(); $('ti').value = '果てない空'; $('ar').value = '嵐'; $('st3').textContent = ''; $('net').click();
      const t2 = Date.now();
      while (Date.now() - t2 < 30000 && !/^(ネットで調べました|見つかりません|調べられません)/.test($('st3').textContent)) await sleep(200);
      out.net = $('st3').textContent; out.netFields = [$('ly').value, $('cm').value, $('yr').value].join('|');
      $('clr').click();
    } catch (e) { out.sungError = String(e && e.stack || e); }
    return JSON.stringify(out);
    """#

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
      // YouTube の URL の欄と「動画を選ぶ」：出ていること、動画を開くと「マイクで聴き取る」が選べて、プレーヤーが中継のページ経由になること
      // （実際の再生と聴き取りは、通信とマイクが要るので、ここでは確かめない）
      out.ytRow = !$('fytrow').hidden; out.vidRow = !$('fvidrow').hidden;
      $('yturl').value = 'https://youtu.be/jNQXAC9IVRw'; $('fyt').click();
      for (let i = 0; i < 80 && $('ytbox').hidden; i++) await sleep(100);
      out.ytModes = [...$('ytm').options].map(o => o.value).join(','); out.ytSrc = $('ytf').getAttribute('src') || '';
      $('ytx').click(); out.ytClosed = $('ytbox').hidden; $('yturl').value = '';
      // 音の出口と音量を、アプリ側が答えること（音量が小さいときの知らせに使う）
      // （ページの中の関数は外から呼べないので、アプリからの知らせを横から見る）
      { const orig = window.cwNativeEvent;
        const o = await new Promise(res => { const t = setTimeout(() => res(null), 3000); window.cwNativeEvent = ev => { if (ev && ev.type === 'audioOut') { clearTimeout(t); res(ev); } return orig(ev); }; window.webkit.messageHandlers.cwNative.postMessage({ type: 'audioOut' }); });
        window.cwNativeEvent = orig; out.outInfo = o ? { volume: o.volume, ports: (o.ports || []).join(',') } : null; }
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
      window.webkit.messageHandlers.cwNative.postMessage({ type: 'selftest', step: 'ocr ' + out.ocr });
      // 5) 音源だけ：譜面なしで、音源からコードを聴き取る（歌詞の書き起こしは別に確かめるので、ここでは切っておく）
      $('clr').click();
      out.sttSetting = !$('lgrow').hidden;
      $('lg').value = 'off';
      window.cwNativeEvent({ type: 'music', ok: true, url: musicURL, name: 'selftest.wav' });
      for (let i = 0; i < 100 && !/selftest\.wav/.test($('faudn').textContent); i++) await sleep(100);
      out.heard = await convert(240000); out.heardOut = $('out').value; out.heardSheet = $('sheet').value; out.heardNote = $('rst').textContent;
    } catch (e) { out.error = String(e && e.stack || e); }
    return JSON.stringify(out);
    """#
}
#endif
