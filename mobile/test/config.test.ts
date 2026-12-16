// Capacitor's configuration: the page comes from the app itself and goes nowhere else.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { OFFICIAL_SERVICE } from "../../desktop/src/machines.ts";
import { ORIGINS } from "../src/plugin.ts";

const config = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../capacitor.config.json"), "utf8"));

test("no remote content: the page is the built one, served by the app", () => {
	assert.equal(config.server.url, undefined);
	assert.equal(config.webDir, "dist");
	assert.equal(config.android?.allowMixedContent, false);
});

test("no navigation away from the page", () => {
	assert.deepEqual(config.server.allowNavigation, []);
});

test("the page's origin is the one its media base and policy name", () => {
	assert.equal(`${config.server.androidScheme}://${config.server.hostname}`, ORIGINS.android.app);
});

test("on iOS the page's origin is Capacitor's own scheme: WKWebView keeps https for itself", () => {
	assert.equal(`${config.server.iosScheme ?? "capacitor"}://${config.server.hostname}`, ORIGINS.ios.app);
});

test("the plugin intercepts the media base the bridge gives, on the origin it keeps the page to", () => {
	const links = fs.readFileSync(path.join(import.meta.dirname, "../core/src/main/kotlin/pine/mobile/core/Links.kt"), "utf8");
	const constant = (name: string) => links.match(new RegExp(`const val ${name} = "([^"]*)"`))?.[1];
	assert.equal(constant("APP_ORIGIN"), ORIGINS.android.app);
	assert.equal(`${constant("APP_ORIGIN")}${constant("MEDIA_PATH")}`, ORIGINS.android.media);
});

test("the iOS app: iOS 17 and later, and a sentence for the local network prompt", () => {
	const project = fs.readFileSync(path.join(import.meta.dirname, "../ios/App/App.xcodeproj/project.pbxproj"), "utf8");
	const targets = [...project.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([\d.]+);/g)].map((m) => m[1]);
	assert.ok(targets.length > 0);
	assert.deepEqual(new Set(targets), new Set(["17.0"]));
	const plist = fs.readFileSync(path.join(import.meta.dirname, "../ios/App/App/Info.plist"), "utf8");
	assert.match(plist, /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>[^<]{20,}<\/string>/);
	assert.match(project, /PINE_BUNDLE_ID = dev\.pmndre\.pine;/);
	assert.match(project, /PRODUCT_BUNDLE_IDENTIFIER = "\$\(PINE_BUNDLE_ID\)";/);
});

test("the iOS app asks for nothing beyond local network and on-device dictation (no camera: a pairing link comes by its pine: address), and takes that scheme", () => {
	const plist = fs.readFileSync(path.join(import.meta.dirname, "../ios/App/App/Info.plist"), "utf8");
	assert.deepEqual(
		[...plist.matchAll(/<key>(NS\w*UsageDescription)<\/key>/g)].map((m) => m[1]),
		["NSLocalNetworkUsageDescription", "NSMicrophoneUsageDescription", "NSSpeechRecognitionUsageDescription"],
	);
	assert.match(plist, /<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>pine<\/string>\s*<\/array>/);
});

test("on iOS the web view takes the whole screen (the page keeps itself inside the safe area), does not scroll, and shows no link previews", () => {
	assert.equal(config.ios?.contentInset, "never");
	assert.equal(config.ios?.scrollEnabled, false);
	assert.equal(config.ios?.allowsLinkPreview, false);
});

// What App Store Connect reads when a build is uploaded.
const iosApp = path.join(import.meta.dirname, "../ios/App/App");
const infoPlist = () => fs.readFileSync(path.join(iosApp, "Info.plist"), "utf8");

test("for App Store Connect the iOS app says it uses no encryption beyond the exempt kind, so no build waits on export compliance", () => {
	assert.match(infoPlist(), /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
});

test("the iOS app requires arm64, which every device of iOS 17 has, and not the 32-bit armv7 that App Store Connect refuses", () => {
	const capabilities = infoPlist().match(/<key>UIRequiredDeviceCapabilities<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1];
	assert.ok(capabilities !== undefined, "UIRequiredDeviceCapabilities is missing");
	assert.deepEqual([...capabilities.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]), ["arm64"]);
});

test("the iOS app's privacy manifest: no tracking, no data collected, and UserDefaults read only by the app itself (CA92.1)", () => {
	const manifest = fs.readFileSync(path.join(iosApp, "PrivacyInfo.xcprivacy"), "utf8");
	assert.match(manifest, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
	assert.match(manifest, /<key>NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
	assert.match(manifest, /<key>NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/);
	const apis = manifest.match(/<key>NSPrivacyAccessedAPITypes<\/key>\s*<array>([\s\S]*)<\/array>\s*<key>NSPrivacyCollectedDataTypes/)?.[1];
	assert.ok(apis !== undefined, "NSPrivacyAccessedAPITypes is missing");
	assert.match(
		apis,
		/<key>NSPrivacyAccessedAPIType<\/key>\s*<string>NSPrivacyAccessedAPICategoryUserDefaults<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>CA92\.1<\/string>\s*<\/array>/,
	);
});

test("the privacy manifest is a resource of the App target, so it lands in App.app", () => {
	const project = fs.readFileSync(path.join(import.meta.dirname, "../ios/App/App.xcodeproj/project.pbxproj"), "utf8");
	const file = project.match(/(\w{24}) \/\* PrivacyInfo\.xcprivacy \*\/ = \{isa = PBXFileReference;[^}]*path = PrivacyInfo\.xcprivacy;/)?.[1];
	assert.ok(file, "no file reference for PrivacyInfo.xcprivacy");
	const build = project.match(new RegExp(`(\\w{24}) /\\* PrivacyInfo\\.xcprivacy in Resources \\*/ = \\{isa = PBXBuildFile; fileRef = ${file} `))?.[1];
	assert.ok(build, "no build file for PrivacyInfo.xcprivacy");
	// The App target's resources phase is the one that copies Assets.xcassets.
	const phases = [...project.matchAll(/isa = PBXResourcesBuildPhase;[\s\S]*?files = \(([\s\S]*?)\);/g)].map((m) => m[1]);
	const app = phases.find((files) => files.includes("Assets.xcassets in Resources"));
	assert.ok(app?.includes(`${build} /* PrivacyInfo.xcprivacy in Resources */`), "the App target does not copy PrivacyInfo.xcprivacy");
	assert.ok(app?.includes("silero_vad_16k.safetensors in Resources"), "the App target does not copy silero_vad_16k.safetensors");
});

test("the bundled Silero VAD weights exist on disk and are wired into Android APK/AAB assets", () => {
	const vadPath = path.join(import.meta.dirname, "../models/silero_vad_16k.safetensors");
	assert.ok(fs.existsSync(vadPath), "mobile/models/silero_vad_16k.safetensors is missing");
	assert.ok(fs.statSync(vadPath).size > 1_000_000, "silero_vad_16k.safetensors looks truncated");
	const gradle = fs.readFileSync(path.join(import.meta.dirname, "../android/app/build.gradle"), "utf8");
	assert.match(gradle, /assets\.srcDirs\s*\+=\s*\['\.\.\/\.\.\/models'\]/, "Android build.gradle does not bundle ../../models into assets");
});

const manifest = fs.readFileSync(path.join(import.meta.dirname, "../android/app/src/main/AndroidManifest.xml"), "utf8");

test("the Android app asks for network, network state, notifications, microphone, and audio routing (for full-duplex AEC) and nothing else: no camera, a pairing link comes as an App Link", () => {
	assert.deepEqual([...manifest.matchAll(/<uses-permission\s+android:name="([^"]+)"/g)].map((m) => m[1]).sort(), [
		"android.permission.ACCESS_NETWORK_STATE",
		"android.permission.INTERNET",
		"android.permission.MODIFY_AUDIO_SETTINGS",
		"android.permission.POST_NOTIFICATIONS",
		"android.permission.POST_PROMOTED_NOTIFICATIONS",
		"android.permission.RECORD_AUDIO",
	]);
	assert.doesNotMatch(manifest, /<uses-feature|<permission\b|uses-permission-sdk/);
});

test("release.yml and smoke.mjs APK permission allowlists stay in sync with AndroidManifest.xml", () => {
	const manifestPerms = [...manifest.matchAll(/<uses-permission\s+android:name="([^"]+)"/g)].map((m) => m[1]);
	// Merged by Firebase Messaging at build time, not declared in our AndroidManifest.xml.
	const mergedPerms = [
		"android.permission.WAKE_LOCK",
		"com.google.android.c2dm.permission.RECEIVE",
	];
	const expected = [...new Set([...manifestPerms, ...mergedPerms])].sort();

	const releaseWorkflow = fs.readFileSync(path.join(import.meta.dirname, "../../.github/workflows/release.yml"), "utf8");
	const releaseBlock = releaseWorkflow.match(/name: What the APK asks of a phone[\s\S]*?diff -u/)?.[0];
	assert.ok(releaseBlock, "could not find APK permission check step in .github/workflows/release.yml");
	assert.match(releaseBlock, /uses-permission: name='\$app\.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'/);
	const releasePerms = [...releaseBlock.matchAll(/uses-permission: name='([^']+)'/g)]
		.map((m) => m[1])
		.filter((name) => name !== "$app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
		.sort();
	assert.deepEqual(releasePerms, expected, ".github/workflows/release.yml APK permission allowlist drifted from AndroidManifest.xml");

	const smoke = fs.readFileSync(path.join(import.meta.dirname, "../scripts/smoke.mjs"), "utf8");
	const smokeBlock = smoke.match(/const wanted = \[[\s\S]*?\];/)?.[0];
	assert.ok(smokeBlock, "could not find APK permission allowlist in mobile/scripts/smoke.mjs");
	assert.match(smokeBlock, /uses-permission: name='\$\{own\}'/);
	const smokePerms = [...smokeBlock.matchAll(/uses-permission: name='([^']+)'/g)]
		.map((m) => m[1])
		.filter((name) => name !== "${own}")
		.sort();
	assert.deepEqual(smokePerms, expected, "mobile/scripts/smoke.mjs APK permission allowlist drifted from AndroidManifest.xml");
});

test("only a debug build trusts an authority besides the system's (the smoke run's), and only as Android's debug-overrides, which a debuggable app alone applies", () => {
	assert.doesNotMatch(manifest, /networkSecurityConfig|usesCleartextTraffic/);
	const debug = fs.readFileSync(path.join(import.meta.dirname, "../android/app/src/debug/res/xml/smoke_network_security.xml"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
	const [base, overrides] = [debug.match(/<base-config[\s\S]*?<\/base-config>/)?.[0] ?? "", debug.match(/<debug-overrides>[\s\S]*?<\/debug-overrides>/)?.[0] ?? ""];
	assert.match(base, /cleartextTrafficPermitted="false"/);
	assert.deepEqual([...base.matchAll(/src="([^"]+)"/g)].map((m) => m[1]), ["system"]);
	assert.deepEqual([...overrides.matchAll(/src="([^"]+)"/g)].map((m) => m[1]), ["@raw/smoke_authority"]);
	assert.doesNotMatch(debug, /src="user"|domain-config/);
});

test("the Android app opens the official service's address, https only, verified by the statement the service serves (App Links)", () => {
	const filters = [...manifest.matchAll(/<intent-filter([^>]*)>([\s\S]*?)<\/intent-filter>/g)].filter((m) => m[2].includes("android.intent.action.VIEW"));
	assert.equal(filters.length, 1);
	const [, attrs, body] = filters[0];
	assert.match(attrs, /android:autoVerify="true"/);
	assert.match(body, /android\.intent\.category\.BROWSABLE/);
	assert.match(body, /android\.intent\.category\.DEFAULT/);
	const data = [...body.matchAll(/<data\s([^>]*?)\/>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/android:(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, v])));
	assert.deepEqual(data, [{ scheme: "https", host: new URL(OFFICIAL_SERVICE).host, path: "/" }]);
});
