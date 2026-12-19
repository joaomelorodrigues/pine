import assert from "node:assert/strict";
import { test } from "node:test";
import { mediaSrcSet, mediaVariant } from "../src/lib/media-variant.ts";

test("mediaVariant and mediaSrcSet append width buckets only to resizable daemon raster image URLs", () => {
	const tool = "pine-media://daemon/media/tool/shot-1";
	assert.equal(mediaVariant(tool, 320), `${tool}?w=320`);
	assert.equal(mediaVariant(`${tool}?w=1280`, 960), `${tool}?w=960`);
	assert.equal(mediaVariant(tool, 1920), `${tool}?w=1920`);
	assert.equal(
		mediaSrcSet(tool),
		`${tool}?w=320 320w, ${tool}?w=640 640w, ${tool}?w=960 960w, ${tool}?w=1280 1280w, ${tool}?w=1920 1920w`,
	);

	const workspace = "pine-media://window-2/agents/main/image?path=screen%20shot.png&session=s1";
	assert.equal(mediaVariant(workspace, 640), `${workspace}&w=640`);
	assert.equal(
		mediaSrcSet(workspace),
		`${workspace}&w=320 320w, ${workspace}&w=640 640w, ${workspace}&w=960 960w, ${workspace}&w=1280 1280w, ${workspace}&w=1920 1920w`,
	);

	const task = "/__pine/media/tasks/42/images/0";
	assert.equal(mediaVariant(task, 320, "/__pine/media"), `${task}?w=320`);
	assert.equal(
		mediaSrcSet(task, "/__pine/media"),
		`${task}?w=320 320w, ${task}?w=640 640w, ${task}?w=960 960w, ${task}?w=1280 1280w, ${task}?w=1920 1920w`,
	);

	const android = "https://localhost/_pine_media/peers/proxy/mm/tasks/7/images/1";
	assert.equal(mediaVariant(android, 1920, "https://localhost/_pine_media"), `${android}?w=1920`);
	assert.equal(mediaVariant(android, 1280), `${android}?w=1280`);

	const design = "pine-media://daemon/agents/dev/design/asset?workspace=mock&file=frame.png&v=123";
	assert.equal(mediaVariant(design, 320), `${design}&w=320`);

	const home = "pine-media://daemon/home/media?path=trash%2Fmain%2Fpic.jpg";
	assert.equal(mediaVariant(home, 640), `${home}&w=640`);
});

test("mediaVariant and mediaSrcSet skip data:, blob:, external http(s):, browser frames, video, audio, and svg", () => {
	const skipped = [
		"",
		"data:image/png;base64,AAAA",
		"blob:null/1234",
		"https://example.com/photo.png",
		"http://127.0.0.1:8080/image.png",
		"pine-media://daemon/agents/main/browser/frame?session=s1&n=4",
		"pine-media://daemon/agents/main/image?path=clip.mp4",
		"pine-media://daemon/agents/main/image?path=demo.webm",
		"pine-media://daemon/agents/main/image?path=voice.wav",
		"pine-media://daemon/agents/main/image?path=song.mp3",
		"pine-media://daemon/agents/main/image?path=icon.svg",
		"pine-media://daemon/agents/main/design/asset?workspace=w&file=diagram.svg",
		"pine-media://daemon/home/media?path=video.mov",
		"pine-media://daemon/agents/main/open",
	];
	for (const url of skipped) {
		assert.equal(mediaVariant(url, 320), url, `mediaVariant keeps ${url}`);
		assert.equal(mediaSrcSet(url), undefined, `mediaSrcSet skips ${url}`);
	}
	// Unsupported width passed via cast is left unchanged.
	assert.equal(mediaVariant("pine-media://daemon/media/tool/a", 999 as 320), "pine-media://daemon/media/tool/a");
});
