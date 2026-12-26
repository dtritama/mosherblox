import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "@/i18n/dictionaries/en";
import { id } from "@/i18n/dictionaries/id";
import { applyContent, CONTENT_LIMITS, defaultContent, parseTexts, readText, TEXT_GROUPS } from "@/lib/site-content";

const paths = TEXT_GROUPS.flatMap((group) => group.fields.map((field) => field.path));

test("every editable text exists in both languages and can be saved as it is", () => {
  assert.equal(new Set(paths).size, paths.length, "no path twice");
  for (const path of paths) {
    for (const dict of [id, en]) {
      const text = readText(dict, path);
      assert.ok(text, `${path} has a text`);
      assert.ok(text.length <= CONTENT_LIMITS.text, `${path} fits the limit`);
      assert.doesNotMatch(text, /\{\w+\}/, `${path} has no placeholder`);
    }
  }
  // Saving the untouched form stores nothing.
  const same = Object.fromEntries(paths.map((path) => [path, { id: readText(id, path), en: readText(en, path) }]));
  assert.deepEqual(parseTexts(same, { id, en }), { ok: true, value: {} });
});

test("an edit on another page is laid over that page only", () => {
  const texts = {
    "robux.methods.send-username.name": { id: "Kirim ke username" },
    "limited.terms.settings.steps.2": { id: "Langkah baru" },
  };
  const dict = applyContent(id, { ...defaultContent, texts }, "id");
  assert.equal(dict.robux.methods["send-username"].name, "Kirim ke username");
  assert.equal(dict.limited.terms.settings.steps[2], "Langkah baru");
  assert.equal(dict.limited.terms.settings.steps[1], id.limited.terms.settings.steps[1]);
  assert.equal(applyContent(en, { ...defaultContent, texts }, "en").robux.titleStart, en.robux.titleStart);
});
