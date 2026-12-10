import AVFoundation
import Foundation
import Speech

enum LyricsTranscribeError: LocalizedError {
    case unsupported, localeUnsupported(String), failed(String)

    var errorDescription: String? {
        switch self {
        case .unsupported:
            return "この端末では歌詞の書き起こしが使えません（iOS 26 以降の、対応する iPhone・iPad が必要です）"
        case .localeUnsupported(let id):
            return "この言語（\(id)）の書き起こしには対応していません"
        case .failed(let why):
            return "歌詞を書き起こせませんでした" + (why.isEmpty ? "" : "：" + why)
        }
    }
}

/// 音源（波形）から歌詞を書き起こす。端末の中だけで行い、文字（英語は単語）ごとに、歌われた時刻を付けて返す。
/// iOS 26 以降の SpeechAnalyzer を使う。初回だけ、その言語の書き起こしの部品を iOS が取り込む（通信が必要）。
final class LyricsTranscriber {
    /// - Parameters:
    ///   - wav: 書き起こす音源（WAV などのファイル）
    ///   - locale: 言語（"ja-JP"・"en-US" など）
    ///   - progress: 途中経過（画面に出す文言）
    /// - Returns: `[文字, 始まりの秒, 終わりの秒]` の並び
    func transcribe(wav: URL, locale: String, progress: @escaping (String) -> Void) async throws -> [[Any]] {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            return try await run(wav: wav, locale: Locale(identifier: locale), progress: progress)
        }
        #endif
        throw LyricsTranscribeError.unsupported
    }

    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    private func run(wav: URL, locale: Locale, progress: @escaping (String) -> Void) async throws -> [[Any]] {
        guard SpeechTranscriber.isAvailable else { throw LyricsTranscribeError.unsupported }
        guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
            throw LyricsTranscribeError.localeUnsupported(locale.identifier)
        }
        let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
        do {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                progress("歌詞の書き起こしの部品を取り込んでいます（初回だけ。通信が必要です）…")
                try await request.downloadAndInstall()
            }
        } catch {
            throw LyricsTranscribeError.failed("書き起こしの部品を取り込めませんでした（通信を確かめてください）。" + error.localizedDescription)
        }
        progress("歌詞を書き起こしています…")
        do {
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            let file = try AVAudioFile(forReading: wav)
            // 結果は、書き起こしが進むにつれて届く。文字（単語）ごとの時刻を集める
            let collector = Task { () -> [[Any]] in
                var tokens: [[Any]] = []
                for try await result in transcriber.results {
                    for run in result.text.runs {
                        guard let range = run.audioTimeRange else { continue }
                        let text = String(result.text[run.range].characters)
                        let start = range.start.seconds, end = range.end.seconds
                        guard !text.isEmpty, start.isFinite, end.isFinite else { continue }
                        tokens.append([text, (start * 1000).rounded() / 1000, (end * 1000).rounded() / 1000])
                    }
                }
                return tokens
            }
            if let last = try await analyzer.analyzeSequence(from: file) {
                try await analyzer.finalizeAndFinish(through: last)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            return try await collector.value
        } catch {
            throw LyricsTranscribeError.failed(error.localizedDescription)
        }
    }
    #endif
}
