// swift-tools-version: 5.9
// iOS-only Swift package wrapper for sherpa-onnx v2.0.4 + onnxruntime-libs v1.28.2.
//
// Upstream k2-fsa/sherpa-onnx v2.0.4 pins csukuangfj/onnxruntime-libs 1.28.2 whose macOS
// XCFramework archives contain broken Resources symlinks (csukuangfj/onnxruntime-libs#78).
// SwiftPM extracts every binaryTarget declared in a package graph regardless of target platform,
// which breaks iOS builds on Xcode 27. Referencing the official iOS static xcframeworks directly
// avoids the broken macOS archives and skips downloading unused macOS/visionOS/shared binaries.
import PackageDescription

let package = Package(
	name: "PineSherpaOnnx",
	platforms: [
		.iOS(.v15),
	],
	products: [
		.library(name: "sherpa-onnx", targets: ["SherpaOnnx"]),
	],
	targets: [
		.binaryTarget(
			name: "SherpaOnnxIOS",
			url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/sherpa-onnx-v2.0.4-ios-static.xcframework.zip",
			checksum: "4a4e58ea56acfb240003cb2fcf15c88117b3afbc75e779ab7fa12c7a005c8979"
		),
		.binaryTarget(
			name: "OnnxruntimeIOS",
			url: "https://github.com/csukuangfj/onnxruntime-libs/releases/download/v1.28.2/onnxruntime-ios-static-xcframework-1.28.2.xcframework.zip",
			checksum: "2c2299acbb461d26d4bac4bc85985d40e7c7177ed6072703ae0846d88b0b4599"
		),
		.target(
			name: "SherpaOnnx",
			dependencies: [
				"OnnxruntimeIOS",
				"SherpaOnnxIOS",
			],
			linkerSettings: [
				.linkedLibrary("c++"),
			]
		),
	]
)
