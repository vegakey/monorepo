#!/usr/bin/env python3
"""Generate Vega.xcodeproj deterministically using only Python's stdlib.

Run from any directory. Swift sources and asset catalogs are discovered recursively
under Sources/ and ShapesScaffold/; rerun after adding or removing files.
"""
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
PROJECT = ROOT / "Vega.xcodeproj"
OBJECTS = {}


def identifier(name):
    return hashlib.sha256(name.encode("utf-8")).hexdigest()[:24].upper()


def add(object_name, isa, **fields):
    key = identifier(object_name)
    if key in OBJECTS:
        raise ValueError("Duplicate project object: " + object_name)
    OBJECTS[key] = dict(isa=isa, **fields)
    return key


def encode(value, depth=0):
    indent = "\t" * depth
    if isinstance(value, dict):
        return "{\n" + "".join("\t" * (depth + 1) + json.dumps(k) + " = " + encode(v, depth + 1) + ";\n" for k, v in value.items()) + indent + "}"
    if isinstance(value, list):
        return "(\n" + "".join("\t" * (depth + 1) + encode(v, depth + 1) + ",\n" for v in value) + indent + ")"
    return json.dumps(str(value))


def discover(directory):
    sources, assets = [], []
    for path in sorted(directory.rglob("*")):
        if any(part.startswith(".") for part in path.relative_to(directory).parts):
            continue
        if path.is_dir() and path.suffix == ".xcassets":
            assets.append(path)
        elif path.is_file() and path.suffix == ".swift":
            sources.append(path)
    return sources, assets


def main():
    sources, resources, groups = [], [], []
    for folder in ("Sources", "ShapesScaffold"):
        children = []
        swift_files, catalogs = discover(ROOT / folder)
        for path in swift_files + catalogs:
            relative = path.relative_to(ROOT).as_posix()
            is_swift = path.suffix == ".swift"
            ref = add("file:" + relative, "PBXFileReference", lastKnownFileType="sourcecode.swift" if is_swift else "folder.assetcatalog", name=path.name, path=relative, sourceTree="SOURCE_ROOT")
            children.append(ref)
            build = add("build:" + relative, "PBXBuildFile", fileRef=ref)
            (sources if is_swift else resources).append(build)
        groups.append(add("group:" + folder, "PBXGroup", children=children, name=folder, sourceTree="<group>"))
    config_refs = []
    for name, kind in (("Example.xcconfig", "text.xcconfig"), ("Info.plist", "text.plist.xml"), ("Vega.entitlements", "text.plist.entitlements")):
        config_refs.append(add("config:" + name, "PBXFileReference", lastKnownFileType=kind, path="Config/" + name, sourceTree="SOURCE_ROOT"))
    groups.append(add("group:config", "PBXGroup", children=config_refs, name="Config", sourceTree="<group>"))
    product = add("product", "PBXFileReference", explicitFileType="wrapper.application", includeInIndex=0, path="Vega.app", sourceTree="BUILT_PRODUCTS_DIR")
    products = add("group:products", "PBXGroup", children=[product], name="Products", sourceTree="<group>")
    main_group = add("group:main", "PBXGroup", children=groups + [products], sourceTree="<group>")
    package = add("package:ios", "XCLocalSwiftPackageReference", relativePath="../../ios")
    dependencies, frameworks = [], []
    for name in ("Vegakey", "VegakeyUI"):
        dependency = add("dependency:" + name, "XCSwiftPackageProductDependency", package=package, productName=name)
        dependencies.append(dependency)
        frameworks.append(add("framework:" + name, "PBXBuildFile", productRef=dependency))
    phases = [
        add("phase:sources", "PBXSourcesBuildPhase", buildActionMask=2147483647, files=sources, runOnlyForDeploymentPostprocessing=0),
        add("phase:frameworks", "PBXFrameworksBuildPhase", buildActionMask=2147483647, files=frameworks, runOnlyForDeploymentPostprocessing=0),
        add("phase:resources", "PBXResourcesBuildPhase", buildActionMask=2147483647, files=resources, runOnlyForDeploymentPostprocessing=0),
    ]
    project_configs, target_configs = [], []
    for config in ("Debug", "Release"):
        project_settings = dict(CLANG_ENABLE_MODULES="YES", CLANG_ENABLE_OBJC_ARC="YES", IPHONEOS_DEPLOYMENT_TARGET="18.0", SDKROOT="iphoneos", SWIFT_VERSION="5.0", DEVELOPMENT_LANGUAGE="en", DEBUG_INFORMATION_FORMAT="dwarf" if config == "Debug" else "dwarf-with-dsym", ENABLE_TESTABILITY="YES" if config == "Debug" else "NO", SWIFT_OPTIMIZATION_LEVEL="-Onone" if config == "Debug" else "-O", SWIFT_COMPILATION_MODE="singlefile" if config == "Debug" else "wholemodule")
        if config == "Debug":
            project_settings.update(SWIFT_ACTIVE_COMPILATION_CONDITIONS="$(inherited) DEBUG", ONLY_ACTIVE_ARCH="YES")
        project_configs.append(add("project-config:" + config, "XCBuildConfiguration", buildSettings=project_settings, name=config))
        target_settings = dict(ASSETCATALOG_COMPILER_APPICON_NAME="AppIcon", PRODUCT_NAME="$(TARGET_NAME)", PRODUCT_BUNDLE_IDENTIFIER="com.vegakey.vega", INFOPLIST_FILE="Config/Info.plist", GENERATE_INFOPLIST_FILE="NO", CODE_SIGN_ENTITLEMENTS="Config/Vega.entitlements", CODE_SIGN_STYLE="Automatic", CURRENT_PROJECT_VERSION="1", MARKETING_VERSION="1.0", TARGETED_DEVICE_FAMILY="1,2", SUPPORTED_PLATFORMS="iphoneos iphonesimulator", SUPPORTS_MACCATALYST="NO", LD_RUNPATH_SEARCH_PATHS=["$(inherited)", "@executable_path/Frameworks"], ENABLE_PREVIEWS="YES")
        target_configs.append(add("target-config:" + config, "XCBuildConfiguration", baseConfigurationReference=config_refs[0], buildSettings=target_settings, name=config))
    project_config_list = add("project-config-list", "XCConfigurationList", buildConfigurations=project_configs, defaultConfigurationIsVisible=0, defaultConfigurationName="Release")
    target_config_list = add("target-config-list", "XCConfigurationList", buildConfigurations=target_configs, defaultConfigurationIsVisible=0, defaultConfigurationName="Release")
    target = add("target", "PBXNativeTarget", buildConfigurationList=target_config_list, buildPhases=phases, buildRules=[], dependencies=[], name="Vega", packageProductDependencies=dependencies, productName="Vega", productReference=product, productType="com.apple.product-type.application")
    project = add("project", "PBXProject", attributes=dict(BuildIndependentTargetsInParallel="YES", LastUpgradeCheck="1600", LastSwiftUpdateCheck="1600", TargetAttributes={target: dict(CreatedOnToolsVersion="16.0")}), buildConfigurationList=project_config_list, compatibilityVersion="Xcode 14.0", developmentRegion="en", hasScannedForEncodings=0, knownRegions=["en", "Base"], mainGroup=main_group, packageReferences=[package], productRefGroup=products, projectDirPath="", projectRoot="", targets=[target])
    PROJECT.mkdir(parents=True, exist_ok=True)
    document = dict(archiveVersion=1, classes={}, objectVersion=56, objects=dict(sorted(OBJECTS.items())), rootObject=project)
    (PROJECT / "project.pbxproj").write_text("// !$*UTF8*$!\n" + encode(document) + "\n", encoding="utf-8")
    scheme = ET.Element("Scheme", LastUpgradeVersion="1600", version="1.3")
    def reference(parent):
        ET.SubElement(parent, "BuildableReference", BuildableIdentifier="primary", BlueprintIdentifier=target, BuildableName="Vega.app", BlueprintName="Vega", ReferencedContainer="container:Vega.xcodeproj")
    build = ET.SubElement(scheme, "BuildAction", parallelizeBuildables="YES", buildImplicitDependencies="YES")
    entries = ET.SubElement(build, "BuildActionEntries")
    entry = ET.SubElement(entries, "BuildActionEntry", buildForTesting="YES", buildForRunning="YES", buildForProfiling="YES", buildForArchiving="YES", buildForAnalyzing="YES")
    reference(entry)
    ET.SubElement(scheme, "TestAction", buildConfiguration="Debug", selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB", selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB", shouldUseLaunchSchemeArgsEnv="YES")
    launch = ET.SubElement(scheme, "LaunchAction", buildConfiguration="Debug", selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB", selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB", launchStyle="0", useCustomWorkingDirectory="NO", ignoresPersistentStateOnLaunch="NO", debugDocumentVersioning="YES", debugServiceExtension="internal", allowLocationSimulation="YES")
    reference(ET.SubElement(launch, "BuildableProductRunnable", runnableDebuggingMode="0"))
    profile = ET.SubElement(scheme, "ProfileAction", buildConfiguration="Release", shouldUseLaunchSchemeArgsEnv="YES", savedToolIdentifier="", useCustomWorkingDirectory="NO", debugDocumentVersioning="YES")
    reference(ET.SubElement(profile, "BuildableProductRunnable", runnableDebuggingMode="0"))
    ET.SubElement(scheme, "AnalyzeAction", buildConfiguration="Debug")
    ET.SubElement(scheme, "ArchiveAction", buildConfiguration="Release", revealArchiveInOrganizer="YES")
    ET.indent(scheme, space="  ")
    scheme_path = PROJECT / "xcshareddata/xcschemes/Vega.xcscheme"
    scheme_path.parent.mkdir(parents=True, exist_ok=True)
    ET.ElementTree(scheme).write(scheme_path, encoding="UTF-8", xml_declaration=True)
    print("Generated Vega.xcodeproj ({} Swift files, {} asset catalogs).".format(len(sources), len(resources)))


if __name__ == "__main__":
    main()
