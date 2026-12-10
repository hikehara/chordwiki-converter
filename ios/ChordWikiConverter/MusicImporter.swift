import AVFoundation
import Foundation
import MediaPlayer

/// ミュージックで選ばれた曲（アプリに渡す前に、必要な情報だけを抜き出したもの）
struct PickedSong {
    let assetURL: URL?
    let isProtected: Bool
    let isCloudItem: Bool
    let title: String
    let artist: String
    /// 作曲（ミュージックの「作曲者」。作詞と作曲の区別はない）と、発売年。なければ空
    let composer: String
    let year: String

    init(_ item: MPMediaItem) {
        assetURL = item.assetURL
        isProtected = item.hasProtectedAsset
        isCloudItem = item.isCloudItem
        title = item.title ?? "曲"
        artist = item.artist ?? ""
        composer = item.composer ?? ""
        if let date = item.releaseDate { year = String(Calendar(identifier: .gregorian).component(.year, from: date)) } else { year = "" }
    }

    /// 画面に出す名前（ファイル名の形）
    func displayName(ext: String) -> String {
        let base = artist.isEmpty ? title : "\(title) - \(artist)"
        let safe = base.components(separatedBy: CharacterSet(charactersIn: "\\/:*?\"<>|\n\r")).joined(separator: "_")
        return safe + "." + ext
    }
}

enum MusicImportError: LocalizedError {
    case protected, notDownloaded, failed(String)

    var errorDescription: String? {
        switch self {
        case .protected:
            return "この曲は保護されているため取り込めません（Apple Music の曲は使えません。iTunes Store で購入した曲を選んでください）"
        case .notDownloaded:
            return "この曲は端末にダウンロードされていません。ミュージックアプリでダウンロードしてから、もう一度選んでください"
        case .failed(let why):
            return "曲を取り込めませんでした" + (why.isEmpty ? "" : "：" + why)
        }
    }
}

/// ミュージックの曲を、変換ツールが読める音声ファイル（一時ファイル）として取り出す。
/// 取り出せるのは、保護のない曲（iTunes Store で購入した曲・CD から取り込んだ曲）で、端末にダウンロード済みのものだけ。
final class MusicImporter {
    private var dir: URL { FileManager.default.temporaryDirectory.appendingPathComponent("music", isDirectory: true) }

    func export(_ song: PickedSong) async throws -> URL {
        if song.isProtected { throw MusicImportError.protected }
        guard let src = song.assetURL else {
            throw song.isCloudItem ? MusicImportError.notDownloaded : MusicImportError.protected
        }
        let fm = FileManager.default
        try? fm.removeItem(at: dir) // 前に取り込んだ曲の一時ファイルを片付ける
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let asset = AVURLAsset(url: src)
        // 1) そのまま取り出す（AAC の購入曲なら作り直さないので速い） 2) AAC に作り直す
        for preset in [AVAssetExportPresetPassthrough, AVAssetExportPresetAppleM4A] {
            if let url = await run(asset: asset, preset: preset) { return url }
        }
        // 3) 音の波形を読み出して WAV に書く
        return try await wav(asset: asset)
    }

    private func run(asset: AVAsset, preset: String) async -> URL? {
        guard let session = AVAssetExportSession(asset: asset, presetName: preset),
              session.supportedFileTypes.contains(.m4a) else { return nil }
        let out = dir.appendingPathComponent(UUID().uuidString + ".m4a")
        session.outputURL = out
        session.outputFileType = .m4a
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            session.exportAsynchronously { done.resume() }
        }
        guard session.status == .completed,
              let size = (try? FileManager.default.attributesOfItem(atPath: out.path)[.size]) as? NSNumber, size.intValue > 1024 else {
            try? FileManager.default.removeItem(at: out)
            return nil
        }
        return out
    }

    private func wav(asset: AVAsset) async throws -> URL {
        guard let track = try await asset.loadTracks(withMediaType: .audio).first else {
            throw MusicImportError.failed("音声が入っていません")
        }
        let reader: AVAssetReader
        do { reader = try AVAssetReader(asset: asset) } catch { throw MusicImportError.failed(error.localizedDescription) }
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
        ])
        guard reader.canAdd(output) else { throw MusicImportError.failed("") }
        reader.add(output)
        guard reader.startReading() else { throw MusicImportError.failed(reader.error?.localizedDescription ?? "") }
        var pcm = Data()
        var rate = 44100.0
        var channels = 2
        while let buffer = output.copyNextSampleBuffer() {
            if let desc = CMSampleBufferGetFormatDescription(buffer),
               let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(desc)?.pointee {
                rate = asbd.mSampleRate
                channels = Int(asbd.mChannelsPerFrame)
            }
            guard let block = CMSampleBufferGetDataBuffer(buffer) else { continue }
            let length = CMBlockBufferGetDataLength(block)
            guard length > 0 else { continue }
            var chunk = Data(count: length)
            let status = chunk.withUnsafeMutableBytes { raw -> OSStatus in
                guard let base = raw.baseAddress else { return -1 }
                return CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: base)
            }
            if status == kCMBlockBufferNoErr { pcm.append(chunk) }
        }
        guard reader.status == .completed, !pcm.isEmpty else {
            throw MusicImportError.failed(reader.error?.localizedDescription ?? "")
        }
        let out = dir.appendingPathComponent(UUID().uuidString + ".wav")
        do { try Self.wavFile(pcm: pcm, sampleRate: Int(rate), channels: channels).write(to: out) }
        catch { throw MusicImportError.failed(error.localizedDescription) }
        return out
    }

    /// 16 ビットの波形データに WAV のヘッダーを付ける
    static func wavFile(pcm: Data, sampleRate: Int, channels: Int) -> Data {
        var d = Data()
        func u32(_ v: Int) { var x = UInt32(truncatingIfNeeded: v).littleEndian; withUnsafeBytes(of: &x) { d.append(contentsOf: $0) } }
        func u16(_ v: Int) { var x = UInt16(truncatingIfNeeded: v).littleEndian; withUnsafeBytes(of: &x) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + pcm.count); d.append(contentsOf: Array("WAVEfmt ".utf8))
        u32(16); u16(1); u16(channels); u32(sampleRate); u32(sampleRate * channels * 2); u16(channels * 2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(pcm.count)
        d.append(pcm)
        return d
    }
}
