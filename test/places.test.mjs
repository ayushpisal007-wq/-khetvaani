// node test/places.test.mjs — Phase 17 village checks (district is free text since Phase 20) against the real forms.json data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { looksLikeObviouslyWrongPlace } from "../web/src/js/validators.js";
const geo = JSON.parse(readFileSync(new URL("../web/src/rules/forms.json", import.meta.url), "utf8")).geo;
assert.ok(looksLikeObviouslyWrongPlace("China", geo.not_a_village_blocklist));
assert.ok(looksLikeObviouslyWrongPlace("N/A.", geo.not_a_village_blocklist));
assert.ok(looksLikeObviouslyWrongPlace("पता नहीं", geo.not_a_village_blocklist));
assert.ok(!looksLikeObviouslyWrongPlace("Shirpur", geo.not_a_village_blocklist));
assert.ok(!looksLikeObviouslyWrongPlace("Chinawal", geo.not_a_village_blocklist)); // real village, not "China"
console.log("places tests passed");
