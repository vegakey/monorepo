import SwiftUI

/// Copy and confirmation glyphs use rounded strokes on a 24-point grid.
struct ShapesActionIcon: Shape {
    enum Kind: Hashable { case copy, check }
    let kind: Kind

    func path(in rect: CGRect) -> Path {
        var path = Path()
        switch kind {
        case .copy:
            path.addRoundedRect(in: CGRect(x: 3, y: 7, width: 13, height: 15), cornerSize: CGSize(width: 2.5, height: 2.5))
            path.move(to: CGPoint(x: 8, y: 7))
            path.addLine(to: CGPoint(x: 8, y: 4.5))
            path.addQuadCurve(to: CGPoint(x: 10.5, y: 2), control: CGPoint(x: 8, y: 2))
            path.addLine(to: CGPoint(x: 18.5, y: 2))
            path.addQuadCurve(to: CGPoint(x: 21, y: 4.5), control: CGPoint(x: 21, y: 2))
            path.addLine(to: CGPoint(x: 21, y: 14.5))
            path.addQuadCurve(to: CGPoint(x: 18.5, y: 17), control: CGPoint(x: 21, y: 17))
            path.addLine(to: CGPoint(x: 16, y: 17))
        case .check:
            path.move(to: CGPoint(x: 4.5, y: 12))
            path.addLine(to: CGPoint(x: 9.5, y: 17))
            path.addLine(to: CGPoint(x: 19.5, y: 7))
        }
        let scale = min(rect.width, rect.height) / 24
        return path.applying(CGAffineTransform(scaleX: scale, y: scale)
            .concatenating(CGAffineTransform(translationX: rect.midX - 12 * scale, y: rect.midY - 12 * scale)))
    }
}
