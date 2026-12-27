import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalJson,
  canonicalSha256,
  compareUtf16CodeUnits,
  sortedUniqueStrings,
} from "../src/canonical-json.js";

const UNICODE_ORDER_FIXTURE = {
  中: "cjk",
  é: "precomposed-lower",
  z: "ascii-lower-z",
  É: "precomposed-upper",
  _: "underscore",
  a: "ascii-lower-a",
  "e\u0301": "combining-lower",
  A: "ascii-upper-a",
  "0": "ascii-digit",
};

const EXPECTED_CANONICAL_JSON =
  '{"0":"ascii-digit","A":"ascii-upper-a","_":"underscore","a":"ascii-lower-a","é":"combining-lower","z":"ascii-lower-z","É":"precomposed-upper","é":"precomposed-lower","中":"cjk"}';

test("canonical JSON uses explicit locale-independent UTF-16 key order", () => {
  assert.equal(canonicalJson(UNICODE_ORDER_FIXTURE), EXPECTED_CANONICAL_JSON);
});

test("the shared comparator fixes one Unicode order for every machine projection", () => {
  assert.deepEqual(
    ["ö", "A", "é", "e\u0301", "ä", "日本", "a", "å"].sort(
      compareUtf16CodeUnits,
    ),
    ["A", "a", "e\u0301", "ä", "å", "é", "ö", "日本"],
  );
});

test("canonical JSON preserves recursive object ordering and array order", () => {
  assert.equal(
    canonicalJson({
      z: [
        { é: 1, A: 2 },
        { 中: 3, "e\u0301": 4 },
      ],
      a: true,
    }),
    '{"a":true,"z":[{"A":2,"é":1},{"é":4,"中":3}]}',
  );
});

test("canonical SHA-256 identity locks the Unicode ordering contract", () => {
  assert.equal(
    canonicalSha256(UNICODE_ORDER_FIXTURE),
    "sha256:3c8017cd3841bd2b992d763bab267813982fd97fc8ed1936bfbba631acf50da2",
  );
});

test("sorted unique strings preserve exact spelling and leave inputs untouched", () => {
  const values = Object.freeze(["é", "a", "e\u0301", "a", " a", "", "é"]);
  assert.deepEqual(sortedUniqueStrings(values), [
    "",
    " a",
    "a",
    "e\u0301",
    "é",
  ]);
});
