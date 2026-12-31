import SwiftUI

/// The five brand silhouettes, plus five explicit additions. Color varies;
/// geometry, orientation and the weight of the cross never do.
enum ThreadShape: Int, CaseIterable, Shape {
    case square, cross, triangle, circle, plus
    case diamond, hexagon, arch, capsule, flower

    /// Normalize the visible outline, preserving proportions, for brand marks
    /// and loading indicators that need equal silhouette heights.
    func path(fittingHeight height: CGFloat) -> Path {
        let path = path(in: CGRect(x: 0, y: 0, width: 24, height: 24))
        let bounds = path.boundingRect
        let scale = height / bounds.height
        return path.applying(CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                                              tx: -bounds.minX * scale, ty: -bounds.minY * scale))
    }

    func path(in rect: CGRect) -> Path {
        let path: Path
        switch self {
        case .square:
            path = Path(roundedRect: CGRect(x: 0, y: 0, width: 24, height: 24), cornerRadius: 6)
        case .cross:
            var strokes = Path()
            strokes.move(to: CGPoint(x: 5, y: 5)); strokes.addLine(to: CGPoint(x: 19, y: 19))
            strokes.move(to: CGPoint(x: 19, y: 5)); strokes.addLine(to: CGPoint(x: 5, y: 19))
            path = strokes.strokedPath(StrokeStyle(lineWidth: 7, lineCap: .round, lineJoin: .round))
        case .triangle:
            // Front silhouette of WelcomeGlass.metal: vertices (±0.92, -0.64)
            // and (0, 1), softened by a circular bevel. Fit and center
            // that profile in the same 24-point box as the other brand shapes.
            let bevel: CGFloat = 0.20
            let scale: CGFloat = 24 / (1.84 + 2 * bevel)
            let radius = bevel * scale
            let halfHeight = 0.82 * scale
            let edgeAngle = atan2(CGFloat(0.92), CGFloat(1.64))
            var triangle = Path()
            triangle.addArc(center: CGPoint(x: 12, y: 12 - halfHeight), radius: radius,
                            startAngle: .radians(.pi + edgeAngle), endAngle: .radians(2 * .pi - edgeAngle), clockwise: false)
            triangle.addArc(center: CGPoint(x: 12 + 0.92 * scale, y: 12 + halfHeight), radius: radius,
                            startAngle: .radians(-edgeAngle), endAngle: .radians(.pi / 2), clockwise: false)
            triangle.addArc(center: CGPoint(x: 12 - 0.92 * scale, y: 12 + halfHeight), radius: radius,
                            startAngle: .radians(.pi / 2), endAngle: .radians(.pi + edgeAngle), clockwise: false)
            triangle.closeSubpath()
            path = triangle
        case .circle:
            path = Path(ellipseIn: CGRect(x: 0, y: 0, width: 24, height: 24))
        case .plus:
            var strokes = Path()
            strokes.move(to: CGPoint(x: 12, y: 3.5)); strokes.addLine(to: CGPoint(x: 12, y: 20.5))
            strokes.move(to: CGPoint(x: 3.5, y: 12)); strokes.addLine(to: CGPoint(x: 20.5, y: 12))
            path = strokes.strokedPath(StrokeStyle(lineWidth: 7, lineCap: .round, lineJoin: .round))
        case .diamond:
            path = Self.roundedPolygon([CGPoint(x: 12, y: 0), CGPoint(x: 24, y: 12),
                                        CGPoint(x: 12, y: 24), CGPoint(x: 0, y: 12)], radius: 3)
        case .hexagon:
            path = Self.roundedPolygon([CGPoint(x: 12, y: 0), CGPoint(x: 22.4, y: 6),
                                        CGPoint(x: 22.4, y: 18), CGPoint(x: 12, y: 24),
                                        CGPoint(x: 1.6, y: 18), CGPoint(x: 1.6, y: 6)], radius: 2)
        case .arch:
            var arch = Path()
            arch.move(to: CGPoint(x: 0, y: 24))
            arch.addLine(to: CGPoint(x: 0, y: 12))
            arch.addCurve(to: CGPoint(x: 12, y: 0), control1: CGPoint(x: 0, y: 5.37), control2: CGPoint(x: 5.37, y: 0))
            arch.addCurve(to: CGPoint(x: 24, y: 12), control1: CGPoint(x: 18.63, y: 0), control2: CGPoint(x: 24, y: 5.37))
            arch.addLine(to: CGPoint(x: 24, y: 24))
            arch.closeSubpath()
            path = arch
        case .capsule:
            path = Path(roundedRect: CGRect(x: 0, y: 5, width: 24, height: 14), cornerRadius: 7)
        case .flower:
            var flower = Path(ellipseIn: CGRect(x: 6, y: 6, width: 12, height: 12))
            for petal in 0..<6 {
                let angle = Double(petal) * .pi / 3 - .pi / 2
                flower.addEllipse(in: CGRect(x: 7 + cos(angle) * 7, y: 7 + sin(angle) * 7, width: 10, height: 10))
            }
            path = flower
        }
        let side = min(rect.width, rect.height)
        return path.applying(CGAffineTransform(scaleX: side / 24, y: side / 24))
            .applying(CGAffineTransform(translationX: rect.midX - side / 2, y: rect.midY - side / 2))
    }

    private static func roundedPolygon(_ points: [CGPoint], radius: CGFloat) -> Path {
        func towards(_ point: CGPoint, _ other: CGPoint) -> CGPoint {
            let distance = hypot(other.x - point.x, other.y - point.y)
            let fraction = min(0.5, radius / distance)
            return CGPoint(x: point.x + (other.x - point.x) * fraction,
                           y: point.y + (other.y - point.y) * fraction)
        }
        var path = Path()
        for index in points.indices {
            let vertex = points[index]
            let entry = towards(vertex, points[(index + points.count - 1) % points.count])
            let exit = towards(vertex, points[(index + 1) % points.count])
            if index == 0 { path.move(to: entry) } else { path.addLine(to: entry) }
            path.addQuadCurve(to: exit, control: vertex)
        }
        path.closeSubpath()
        return path
    }
}
