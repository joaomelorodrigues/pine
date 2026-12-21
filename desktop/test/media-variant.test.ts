import assert from "node:assert/strict";
import { test } from "node:test";
import { mediaSrcSet, mediaVariant } from "../src/lib/media-variant.ts";

test("mediaVariant and mediaSrcSet append width buckets only to resizable daemon raster image URLs", () => {
	const daemon = "pine-media://daemon";
	const tool = `${daemon}/media/tool/shot-1`;
	assert.equal(mediaVariant(tool, 320, daemon), `${tool}?w=320`);
	assert.equal(mediaVariant(`${tool}?w=1280`, 960, daemon), `${tool}?w=960`);
	assert.equal(mediaVariant(tool, 1920, daemon), `${tool}?w=1920`);
	assert.equal(
		mediaSrcSet(tool, daemon),
		`${tool}?w=320 320w, ${tool}?w=640 640w, ${tool}?w=960 960w, ${tool}?w=1280 1280w, ${tool}?w=1920 1920w`,
	);

	const win = "pine-media://window-2";
	const workspace = `${win}/agents/main/image?path=screen%20shot.png&session=s1`;
	assert.equal(mediaVariant(workspace, 640, win), `${workspace}&w=640`);
	assert.equal(
		mediaSrcSet(workspace, win),
		`${workspace}&w=320 320w, ${workspace}&w=640 640w, ${workspace}&w=960 960w, ${workspace}&w=1280 1280w, ${workspace}&w=1920 1920w`,
	);

	const preview = "/__pine/media";
	const task = `${preview}/tasks/42/images/0`;
	assert.equal(mediaVariant(task, 320, preview), `${task}?w=320`);
	assert.equal(
		mediaSrcSet(task, preview),
		`${task}?w=320 320w, ${task}?w=640 640w, ${task}?w=960 960w, ${task}?w=1280 1280w, ${task}?w=1920 1920w`,
	);

	const androidBase = "https://localhost/_pine_media";
	const android = `${androidBase}/peers/proxy/mm/tasks/7/images/1`;
	assert.equal(mediaVariant(android, 1920, androidBase), `${android}?w=1920`);
	assert.equal(mediaVariant(android, 1280, androidBase), `${android}?w=1280`);

	// Mismatched mediaBase or empty base leaves the URL untouched.
	assert.equal(mediaVariant(android, 1280, daemon), android);
	assert.equal(mediaSrcSet(android, daemon), undefined);
	assert.equal(mediaVariant(task, 320, daemon), task);
	assert.equal(mediaSrcSet(task, daemon), undefined);
	assert.equal(mediaVariant(tool, 320, ""), tool);
	assert.equal(mediaSrcSet(tool, ""), undefined);

	const design = `${daemon}/agents/dev/design/asset?workspace=mock&file=frame.png&v=123`;
	assert.equal(mediaVariant(design, 320, daemon), `${design}&w=320`);

	const home = `${daemon}/home/media?path=trash%2Fmain%2Fpic.jpg`;
	assert.equal(mediaVariant(home, 640, daemon), `${home}&w=640`);
});

test("mediaVariant and mediaSrcSet skip data:, blob:, external http(s):, browser frames, video, audio, and svg", () => {
	const daemon = "pine-media://daemon";
	const skipped = [
		"",
		"data:image/png;base64,AAAA",
		"blob:null/1234",
		"https://example.com/photo.png",
		"http://127.0.0.1:8080/image.png",
		`${daemon}/agents/main/browser/frame?session=s1&n=4`,
		`${daemon}/agents/main/image?path=clip.mp4`,
		`${daemon}/agents/main/image?path=demo.webm`,
		`${daemon}/agents/main/image?path=voice.wav`,
		`${daemon}/agents/main/image?path=song.mp3`,
		`${daemon}/agents/main/image?path=icon.svg`,
		`${daemon}/agents/main/design/asset?workspace=w&file=diagram.svg`,
		`${daemon}/home/media?path=video.mov`,
		`${daemon}/agents/main/open`,
		`${daemon}//media/tool/shot-1`,
	];
	for (const url of skipped) {
		assert.equal(mediaVariant(url, 320, daemon), url, `mediaVariant keeps ${url}`);
		assert.equal(mediaSrcSet(url, daemon), undefined, `mediaSrcSet skips ${url}`);
	}
	// Unsupported width passed via cast is left unchanged.
	assert.equal(mediaVariant(`${daemon}/media/tool/a`, 999 as 320, daemon), `${daemon}/media/tool/a`);
});
