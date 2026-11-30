// node test/places.test.mjs — Phase 17 district/village checks against the real forms.json data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateDistrict, looksLikeObviouslyWrongPlace } from "../web/src/js/validators.js";
const geo = JSON.parse(readFileSync(new URL("../web/src/rules/forms.json", import.meta.url), "utf8")).geo;
const D = geo.maharashtra_districts;
const c = (v) => validateDistrict(v, D).canonical ?? null;
assert.equal(D.length, 36);
assert.equal(c("Dhule"), "Dhule");
assert.equal(c("dhule district"), "Dhule");
assert.equal(c("धुळे"), "Dhule");
assert.equal(c("धुले"), "Dhule");
assert.equal(c("Aurangabad"), "Chhatrapati Sambhajinagar");
assert.equal(c("Ahmednagar"), "Ahilyanagar");
assert.equal(c("Osmanabad"), "Dharashiv");
assert.equal(c("Kolhapure"), "Kolhapur"); // STT slip
assert.equal(c("Yavatmall"), "Yavatmal");
assert.equal(c("Pune"), "Pune");
assert.equal(c("Indore"), null); // not Maharashtra
assert.equal(c("Delhi"), null);
assert.equal(c("xyz"), null);
assert.equal(validateDistrict("", D).reason_key, "required");
assert.ok(looksLikeObviouslyWrongPlace("China", geo.not_a_village_blocklist));
assert.ok(looksLikeObviouslyWrongPlace("N/A.", geo.not_a_village_blocklist));
assert.ok(looksLikeObviouslyWrongPlace("पता नहीं", geo.not_a_village_blocklist));
assert.ok(!looksLikeObviouslyWrongPlace("Shirpur", geo.not_a_village_blocklist));
assert.ok(!looksLikeObviouslyWrongPlace("Chinawal", geo.not_a_village_blocklist)); // real village, not "China"
console.log("places tests passed");
