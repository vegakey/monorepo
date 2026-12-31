#!/usr/bin/env python3
"""Check the Xcode toolchain and local SDK binary before opening or building."""
import argparse
import plistlib
import re
import subprocess
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--xcode-only", action="store_true")
    args = parser.parse_args()
    try:
        result = subprocess.run(["xcodebuild", "-version"], capture_output=True, text=True)
    except FileNotFoundError:
        sys.exit("Install Xcode 16 or newer, then select it with sudo xcode-select -s /Applications/Xcode.app/Contents/Developer.")
    match = re.search(r"Xcode (\d+)", result.stdout)
    if result.returncode or not match or int(match.group(1)) < 16:
        sys.exit("Vegakey requires Xcode 16+ (iOS 18 SDK and Swift 6 toolchain, using Swift 5 language mode). Install/select Xcode 16+ with sudo xcode-select -s /Applications/Xcode.app/Contents/Developer; then retry just build.")
    if args.xcode_only:
        return
    framework = Path(__file__).resolve().parents[3] / "ios/native/VegakeyNative.xcframework"
    try:
        with (framework / "Info.plist").open("rb") as file:
            libraries = plistlib.load(file)["AvailableLibraries"]
        ios = [entry for entry in libraries if entry.get("SupportedPlatform") == "ios"]
        valid = ios and any(entry.get("SupportedPlatformVariant") == "simulator" for entry in ios)
        valid = valid and all((framework / entry["LibraryIdentifier"] / entry["LibraryPath"]).exists() for entry in ios)
    except (OSError, KeyError, ValueError, plistlib.InvalidFileException):
        valid = False
    if not valid:
        sys.exit("Missing or incomplete ios/native/VegakeyNative.xcframework. From examples/ios-app/ run just native (requires Rust/cargo), then retry just build. See ../../ios/native/README.md.")


if __name__ == "__main__":
    main()
