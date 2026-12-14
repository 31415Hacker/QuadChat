import test from "node:test";
import assert from "node:assert/strict";
import { deliveryUrl, findAsset, walk } from "../scripts/migrate-cloudinary-authenticated.js";

test("finds old URLs even after an interrupted asset rename", () => {
  const asset = { public_id: "folder/photo", resource_type: "image", format: "jpg", version: 123, type: "authenticated" };
  const assets = new Map([["image:folder/photo", asset]]);
  assert.equal(findAsset("https://res.cloudinary.com/cloud/image/upload/v42/folder/photo.jpg", "cloud", assets).asset, asset);
  assert.equal(findAsset("https://res.cloudinary.com/cloud/image/upload/c_scale,w_10/v42/folder/photo.jpg", "cloud", assets).unsupported, true);
  assert.match(deliveryUrl(asset, "cloud", "secret"), /^https:\/\/res\.cloudinary\.com\/cloud\/image\/authenticated\/s--[A-Za-z0-9_-]{8}--\/v123\/folder\/photo\.jpg$/);
});

test("walk preserves non-plain Firestore values", () => {
  const date = new Date();
  const value = walk({ nested: ["old", { date }] }, (s) => s === "old" ? "new" : s);
  assert.deepEqual(value, { nested: ["new", { date }] });
  assert.equal(value.nested[1].date, date);
});
