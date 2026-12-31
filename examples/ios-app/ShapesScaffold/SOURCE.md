# Shapes native scaffold provenance

Copied and adapted from `/Users/spinlost/code/shapes-monorepo/apps/ios/Shapes` at clean snapshot `b3637a8d8093c5eeb2ecdaac41031ad2a9bc5a75`. The source repository was read only. This directory is a presentation-only extraction for the grant example, targeting iOS 18+ and Xcode 16.

| Local file | Original path relative to `apps/ios/Shapes` | Adaptation |
| --- | --- | --- |
| `ShapesTheme.swift` | `DesignSystem/Foundations/Theme.swift` | Extracted palette, glass helpers, tray motion/sizing/spacing, and native haptics. Uses the original material fallback on every OS; no iOS 26 symbols. Glass group preserves content without an OS-specific container. |
| `Typography.swift` | `DesignSystem/Foundations/Typography.swift` | Copied unchanged; SF Pro system fonts, no font files. |
| `AddressDisplay.swift` | `DesignSystem/Controls/AddressDisplay.swift` | Replaced traced ShapesButton with SwiftUI Button and retained native confirmation haptic. Original full-value copy, presentation-only abbreviation, accessible 44-point copy target, and two-second feedback reset retained. |
| `ShapesCopyFeedback.swift` | `DesignSystem/Controls/ShapesCopyFeedback.swift` | Copied unchanged. |
| `ShapesActionIcon.swift` | `DesignSystem/Icons/ShapesActionIcon.swift` | Copied unchanged; copy/check paths require no assets. |
| `ShapesDynamicTray.swift` | `DesignSystem/Foundations/Theme.swift` | Extracted tray, drag state/offset, and surface. Removed performance intervals and finance-page viewport environment dependency; dismissal distance uses measured tray height or explicit fullscreen height. Close uses SwiftUI Button. Retained header, spring expansion, escape dismissal, drag threshold/velocity, Reduce Motion/Transparency support, and nested-header controls. Uses original material fallback on every OS. |
| `ShapesTrayContent.swift` | `DesignSystem/Foundations/Theme.swift` | Extracted content measurement, bounded scrolling and resize motion. Removed profiling, custom refresh triggers, progressive scroll blur, UIKit scroll-axis locking and app-specific offset anchoring. Native scroll bounce and keyboard dismissal retained. |
| `OnboardingStyle.swift` | `Features/Onboarding/OnboardingStyle.swift` | Replaced traced back button with SwiftUI Button; retained original pill styles, press feedback, field style and page motion. |
| `WelcomeCloseUpHero.swift` | `Features/Onboarding/Welcome/WelcomeCloseUpHero.swift` | Copied unchanged, including accessible headline fallback and brand mark. |
| `ThreadShapes.swift` | `Features/Chat/ThreadShapes.swift` | Copied unchanged; self-contained vector silhouettes used by welcome brand mark. |
| `Assets.xcassets/WelcomeGlassFinished.imageset` | `Assets.xcassets/WelcomeGlassFinished.imageset` | Original catalog entry and PNG copied byte-for-byte. The only named image reference in this scaffold is `WelcomeGlassFinished`. |
| `Assets.xcassets/AppIcon.appiconset` | `Assets.xcassets/AppIcon.appiconset` | Original `Contents.json` and `AppIcon.png` copied byte-for-byte. Universal iOS app icon; original PNG is 1024 × 1024 pixels. |

No authentication, Privy, backend, Rust, financial models, profiling/tracing, external packages, custom shaders, or custom fonts are required. Imports are SwiftUI, UIKit and Observation only. The root application target must compile these Swift files and include this asset catalog as a resource. The catalog contains the `WelcomeGlassFinished` hero image and the `AppIcon` app icon set; select `AppIcon` as the target app icon asset name. All types intentionally have internal visibility for use from the same app target; this is not a separate Swift package.

## App-facing types and usage

- `ShapesTheme`: static `background`, `elevated`, `text`, `secondary`, `accent`, `success` colors.
- `ShapesTypography`: `font(_:weight:)`, `font(size:weight:)`, UIKit font helpers and `configureNavigation()`.
- `OnboardingStyle`, `OnboardingMotion`, `OnboardingBackButton`.
- Pill styles: `OnboardingActionButtonStyle(prominent:)`, `OnboardingGlassButtonStyle(prominent:cornerRadius:)`, `OnboardingSignInButtonStyle(prominent:)`, `OnboardingPressStyle`. Styles decorate the label; callers supply padding, minimum height and foreground color. White prominent pills need a dark foreground.
- `OnboardingGlassTextFieldStyle`.
- `AddressDisplay(address:title:valueIdentifier:copyIdentifier:format:)`, with `AddressDisplay.Format.abbreviated` (default) or `.full`. Only `address` is required. `AddressFormatting` and `AddressClipboard` are also available.
- `WelcomeCloseUpHero()` with static `background`, and `WelcomeBrandMark()`.
- `ShapesCopyFeedback(copied:activation:size:)`, `ShapesActionIcon(kind:)`, `ThreadShape`.
- `ShapesDynamicTray(title:isExpanded:dismiss:content:)`, with optional memberwise customization such as `fullScreenHeight`, `safeAreaInsets`, `opaqueBackground`, `onExpand`, `headerIsCovered`, `headerIsInteractive`, `leadingContent` and `trailingAction`. Place compact trays in a bottom-aligned overlay. Presenters own visibility, backdrop and covered-content interaction; use `dismiss` to remove the overlay. `fullScreenHeight` selects fullscreen surface treatment. No native sheet is needed.
- `ShapesTrayContent(maxHeight:sizing:animatesInitialHeight:defaultScrollAnchor:content:)`, `ShapesTraySizing` (`content`, `viewport`, `fullscreen`), `ShapesTrayMotion`, `ShapesTraySpacing`, `ShapesControlSizing`, `ShapesHaptics`.
- `View.shapesGlassControl()` and `View.shapesGlassSurface(in:tint:interactive:)`, plus `ShapesGlassGroup`. `interactive` is retained for call compatibility but has no additional effect with the material fallback.

Supporting internal implementation types: `ShapesGlassSurface`, `ShapesTrayDragState`, `ShapesTrayDragOffset`, `ShapesTrayGlass`. `WelcomeBrandGlyph` and `OnboardingPressFeedback` remain private.

```swift
Button("Continue", action: continueAction)
    .font(ShapesTypography.font(.headline))
    .foregroundStyle(.black)
    .frame(maxWidth: .infinity, minHeight: 56)
    .buttonStyle(OnboardingActionButtonStyle())

AddressDisplay(address: walletAddress, title: "Wallet address")

ShapesDynamicTray(title: "Account", isExpanded: true, dismiss: closeAccount) {
    ShapesTrayContent(maxHeight: 420) {
        accountDetails
    }
}
```

## Verification

All extracted Swift files pass `xcrun swiftc -frontend -parse`. Catalog JSON parses, every catalog filename exists, and both the hero PNG and app icon set are byte-identical to the originals. The original `AppIcon.appiconset` contains exactly `Contents.json` and `AppIcon.png`; the PNG header confirms 1024 × 1024 pixels, matching the universal iOS catalog entry. Dependency scan found no remaining profiling, authentication/backend, traced-button, custom scroll, or iOS 26 API references. The available local toolchain reports Swift 5.10 and iOS SDK 17.4, so a full iOS 18 typecheck/build must be performed with Xcode 16 or newer. No simulator was run and no generated project was changed.
