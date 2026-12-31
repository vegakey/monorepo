import XCTest
@testable import VegakeyUI

final class VegaTrayLifetimeTests: XCTestCase {
    func testRepeatedCloseAndCompletionHaveOneOwner() {
        var lifetime = VegaTrayLifetime()
        lifetime.present()
        let ticket = lifetime.beginDismissal()!
        XCTAssertNil(lifetime.beginDismissal())
        XCTAssertTrue(lifetime.finishDismissal(ticket))
        XCTAssertFalse(lifetime.finishDismissal(ticket))
        XCTAssertEqual(lifetime.phase, .hidden)
    }
    func testOldCompletionCannotDismissSuccessor() {
        var lifetime = VegaTrayLifetime()
        lifetime.present()
        let old = lifetime.beginDismissal()!
        XCTAssertTrue(lifetime.finishDismissal(old))
        lifetime.present()
        let successor = lifetime.beginDismissal()!
        XCTAssertFalse(lifetime.finishDismissal(old))
        XCTAssertEqual(lifetime.phase, .dismissing)
        XCTAssertTrue(lifetime.finishDismissal(successor))
    }
    func testRemovalInvalidatesPendingExit() {
        var lifetime = VegaTrayLifetime()
        lifetime.present()
        let ticket = lifetime.beginDismissal()!
        lifetime.invalidate()
        XCTAssertFalse(lifetime.finishDismissal(ticket))
        lifetime.present()
        XCTAssertFalse(lifetime.finishDismissal(ticket))
        XCTAssertEqual(lifetime.phase, .visible)
    }
    func testReopenDuringExitDoesNotStealExitTicket() {
        var lifetime = VegaTrayLifetime()
        lifetime.present()
        let ticket = lifetime.beginDismissal()!
        lifetime.present()
        XCTAssertEqual(lifetime.phase, .dismissing)
        XCTAssertTrue(lifetime.finishDismissal(ticket))
        lifetime.present()
        XCTAssertEqual(lifetime.phase, .visible)
        XCTAssertNotEqual(lifetime.generation, ticket)
    }
    func testHiddenPresentationCannotStartExit() {
        var lifetime = VegaTrayLifetime()
        XCTAssertNil(lifetime.beginDismissal())
        XCTAssertFalse(lifetime.finishDismissal(lifetime.generation))
    }
}
