import assert from "node:assert/strict";
import { test } from "node:test";
import { ntfyAddress } from "../src/ntfy-address.ts";

test("ntfy: what the agents do goes over plain http only inside the owner's own network", () => {
	for (const own of ["http://10.8.0.1:8093/pine-alerts", "http://192.168.1.5/a", "http://100.64.1.2/a", "http://nas:8093/a", "http://nas.local/a", "https://ntfy.example.com/pine_1"]) assert.ok(ntfyAddress(own), own);
	for (const refused of ["http://ntfy.example.com/a", "http://8.8.8.8/a", "http://169.254.169.254/a", "http://me:pw@nas/a", "ftp://nas/a", "http://nas/", "http://nas/a/b", "https://x.com/a?auth=1"]) assert.throws(() => ntfyAddress(refused), refused);
});
