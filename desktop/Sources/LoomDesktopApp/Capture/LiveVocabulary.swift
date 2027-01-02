import Foundation

struct LiveVocabulary: Decodable, Sendable {
    let hints: [String]
    let corrections: [String: String]

    // Keep the socket URL small, even if the owner's list grows.
    var queryItems: [URLQueryItem] {
        var items: [URLQueryItem] = []
        var remaining = 1500
        for term in hints.prefix(100) {
            guard !term.isEmpty, !term.contains(","), !term.contains(":") else { continue }
            let encoded = term.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
            guard let encoded else { continue }
            let cost = 9 + encoded.utf8.count
            guard cost <= remaining else { continue }
            remaining -= cost
            items.append(URLQueryItem(name: "keyterm", value: term))
        }
        return items
    }

    func correct(_ input: [LiveTranscriptWord]) -> [LiveTranscriptWord] {
        guard !corrections.isEmpty else { return input }
        var out: [LiveTranscriptWord] = []
        var index = 0
        let limit = min(8, corrections.keys.map { $0.split(separator: " ").count }.max() ?? 1)
        while index < input.count {
            let first = input[index]
            var phrase = ""
            var match: (Int, String)?
            for end in index..<min(index + max(1, limit), input.count) {
                let word = input[end]
                if end > index {
                    guard first.source == word.source, first.speaker == word.speaker,
                          word.start - input[end - 1].end <= 0.9 else { break }
                    phrase += " "
                }
                phrase += word.word
                let core = phrase.trimmingCharacters(in: .punctuationCharacters)
                if !core.isEmpty, let replacement = corrections[core.lowercased()],
                   let range = phrase.range(of: core) {
                    match = (end, phrase.replacingCharacters(in: range, with: replacement))
                }
            }
            if let (end, text) = match {
                out.append(LiveTranscriptWord(word: text, start: first.start, end: input[end].end,
                    confidence: first.confidence, source: first.source, speaker: first.speaker))
                index = end + 1
            } else {
                out.append(first)
                index += 1
            }
        }
        return out
    }

    func correctText(_ text: String) -> String {
        guard !corrections.isEmpty else { return text }
        let words = text.split(separator: " ").map {
            LiveTranscriptWord(word: String($0), start: 0, end: 0, confidence: nil, source: .microphone)
        }
        return correct(words).map(\.word).joined(separator: " ")
    }
}
