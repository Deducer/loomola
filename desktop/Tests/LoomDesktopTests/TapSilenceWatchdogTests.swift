import XCTest
@testable import LoomDesktopApp

/// A tap stuck on a stale output device delivers exact zeros forever.
/// The watchdog asks for one rebuild per silent stretch.
final class TapSilenceWatchdogTests: XCTestCase {
    func testRebuildsOnceAfterThirtySecondsOfDigitalSilence() {
        var dog = TapSilenceWatchdog()
        XCTAssertEqual(dog.observe(level: 0, uptime: 100), .none)
        XCTAssertEqual(dog.observe(level: 0, uptime: 129.9), .none)
        XCTAssertEqual(dog.observe(level: 0, uptime: 130), .rebuild)
        XCTAssertEqual(dog.observe(level: 0, uptime: 200), .none)
        XCTAssertEqual(dog.observe(level: 0, uptime: 500), .none)
    }

    func testSoundReArmsTheWatchdog() {
        var dog = TapSilenceWatchdog()
        _ = dog.observe(level: 0, uptime: 0)
        XCTAssertEqual(dog.observe(level: 0, uptime: 30), .rebuild)
        XCTAssertEqual(dog.observe(level: 0.2, uptime: 31), .none)
        XCTAssertEqual(dog.observe(level: 0, uptime: 40), .none)
        XCTAssertEqual(dog.observe(level: 0, uptime: 70), .rebuild)
    }

    func testQuietButNonZeroAudioNeverTriggers() {
        var dog = TapSilenceWatchdog()
        for second in 0..<120 {
            XCTAssertEqual(dog.observe(level: 0.0001, uptime: Double(second)), .none)
        }
    }
}
