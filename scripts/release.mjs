// Publishes pine to npm with the next version. Run by the Release workflow on every push to main
// and to next, or by hand with "npm run release". "--dry-run" shows what would happen and
// publishes nothing.
//
// The version follows from the commits since the last release; the rules are in version.mjs.
// From the branch `next` (or with "--next") it is a preview of that release, "0.4.0-next.3":
// published under npm's tag "next", so that "npm install -g @pmndre/pine" still gets the last
// release and "@pmndre/pine@next" the newest preview, and marked as a pre-release on GitHub.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetchPrsMedia, formatReleaseNotesPrefix, prNumbersOf, repoSlugOf } from "./changelog.mjs";
import { buildTimeline } from "./timeline.mjs";
import { bumpOf, nextVersion, previewOf } from "./version.mjs";

const root = path.resolve(import.meta.dirname, "..");
const dry = process.argv.includes("--dry-run");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 }).trim();
const attempt = (cmd, args) => {
	try {
		return run(cmd, args);
	} catch {
		return undefined;
	}
};
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
// npm run gives us the CLI directly, including on Windows where npm.cmd needs a shell.
const cli = process.env.npm_execpath;
const npm = (args, opts) => cli && path.basename(cli).toLowerCase() === "npm-cli.js" ? execFileSync(process.execPath, [cli, ...args], opts) : execFileSync("npm", args, opts);

/** Read the stable version and all preview numbers together. Only a missing package means a first release. */
function registryVersions() {
	let raw;
	try {
		raw = npm(["view", pkg.name, "version", "versions", "--tag=latest", "--json"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	} catch (e) {
		if (/^npm (?:error|ERR!) code E404$/im.test(e.stderr)) return { versions: [] };
		throw e;
	}
	const { version, versions } = JSON.parse(raw);
	const all = [versions].flat();
	if (!version || !all.includes(version)) throw new Error(`npm did not return the latest version of ${pkg.name}.`);
	return { version, versions: all };
}

if (/\[skip release\]/i.test(run("git", ["log", "-1", "--format=%B"]))) {
	console.log("The last commit says [skip release]; nothing is published.");
	process.exit(0);
}
const preview = process.argv.includes("--next") || (process.env.GITHUB_REF_NAME ?? run("git", ["rev-parse", "--abbrev-ref", "HEAD"])) === "next";
const { version: published, versions } = registryVersions();
const stableTag = published && run("git", ["tag", "--list", `v${published}`]);
// Without a local tag, count all commits. A failed git log must not turn a feature release into a patch.
const messages = published ? run("git", ["log", "--format=%B%n--", ...(stableTag ? [`${stableTag}..HEAD`] : [])]) : "";
const release = nextVersion(published, pkg.version, bumpOf(messages));
const version = preview ? previewOf(release.version, versions) : release.version;
console.log(`${pkg.name}: ${published ?? "not published yet"} -> ${version} (${preview ? `a preview of ${release.version}: ${release.why}` : release.why})`);

execFileSync(process.execPath, [path.join(root, "scripts", "build.mjs")], { cwd: root, stdio: "inherit", env: { ...process.env, PINE_VERSION: version } });

// With NPM_TOKEN the token is used. Without it, npm's trusted publishing applies when this runs
// in the GitHub workflow the package is set up for; on your own machine it is your npm login.
const env = { ...process.env };
if (process.env.NPM_TOKEN) env.NODE_AUTH_TOKEN = process.env.NPM_TOKEN;
npm(["publish", "./build", "--access", "public", ...(preview ? ["--tag", "next"] : []), ...(dry ? ["--dry-run"] : [])], { cwd: root, stdio: "inherit", env });
if (dry) {
	console.log(`Dry run: ${pkg.name}@${version} was built and checked, not published.`);
	process.exit(0);
}

// The release is marked in the repository, which is also where the next run counts its commits from.
const tag = `v${version}`;
if (process.env.GITHUB_ACTIONS) {
	// A release's notes say what changed since the release before it, not since the last preview.
	const since = !preview && stableTag ? ["--notes-start-tag", stableTag] : [];
	// Collect PR media for the commits entering this release (or this preview since the previous tag).
	const mediaSince = !preview ? stableTag : (attempt("git", ["describe", "--tags", "--abbrev=0", "HEAD~1"]) ?? stableTag);
	const subjects = attempt("git", ["log", "--first-parent", "--format=%s", ...(mediaSince ? [`${mediaSince}..HEAD`] : ["-n", "20"])]) ?? "";
	const prs = fetchPrsMedia(repoSlugOf(root), prNumbersOf(subjects), { cwd: root });
	// A release's notes begin with where iPhone and iPad owners install it, when the repository
	// variable TESTFLIGHT_LINK names TestFlight's public link. A preview reaches the internal group only.
	// That the Windows app is signed, with the link to the code signing policy, is added to the notes by
	// the job app-windows-sign of the workflow, once it has signed the installers: this runs before it.
	const link = process.env.TESTFLIGHT_LINK?.trim();
	const validTestflight = !preview && link && /^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9]+$/.test(link) ? link : undefined;
	if (!preview && link && !validTestflight) console.log(`TESTFLIGHT_LINK is not a TestFlight public link (https://testflight.apple.com/join/<code>); the notes leave it out.`);
	const notesPrefix = formatReleaseNotesPrefix({ version: tag, testflightLink: validTestflight, prs });
	const notes = notesPrefix ? ["--notes", notesPrefix] : [];
	let timelineDir;
	const releaseAssets = [];
	if (!preview) {
		try {
			const timeline = buildTimeline(root);
			if (timeline) {
				timelineDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-timeline-"));
				const timelineFile = path.join(timelineDir, "timeline.json");
				fs.writeFileSync(timelineFile, `${JSON.stringify(timeline)}\n`, "utf8");
				releaseAssets.push(timelineFile);
			}
		} catch (e) {
			console.log(`Could not generate timeline.json for ${tag}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	try {
		execFileSync("gh", ["release", "create", tag, ...releaseAssets, "--target", process.env.GITHUB_SHA, "--title", tag, ...notes, "--generate-notes", ...since, ...(preview ? ["--prerelease"] : [])], { cwd: root, stdio: "inherit" });
	} finally {
		if (timelineDir) fs.rmSync(timelineDir, { recursive: true, force: true });
	}
	// For the jobs that follow in the workflow: the app is built for a release, with its version.
	if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nchannel=${preview ? "next" : "latest"}\n`);
} else {
	run("git", ["tag", tag]);
	console.log(`Tagged ${tag}. Push it with: git push origin ${tag}`);
}
console.log(`Published ${pkg.name}@${version}`);
