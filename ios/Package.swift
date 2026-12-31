// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "Vegakey",
    platforms: [.iOS("18.0"), .macOS("15.0")],
    products: [
        .library(name: "Vegakey", targets: ["Vegakey"]),
        .library(name: "VegakeyUI", targets: ["VegakeyUI"]),
        .library(name: "VegakeyAccountCore", targets: ["VegakeyAccountCore"]),
    ],
    targets: [
        .binaryTarget(name: "VegakeyNative", path: "native/VegakeyNative.xcframework"),
        .target(name: "VegakeyAccountCore"),
        .target(name: "Vegakey", dependencies: ["VegakeyNative", "VegakeyAccountCore"], resources: [.process("Resources")]),
        .target(name: "VegakeyUI", dependencies: ["Vegakey", "VegakeyAccountCore"]),
        .testTarget(name: "VegakeyTests", dependencies: ["Vegakey"]),
        .testTarget(name: "VegakeyUITests", dependencies: ["VegakeyUI"]),
        .testTarget(name: "VegakeyAccountCoreTests", dependencies: ["VegakeyAccountCore"]),
    ]
)
