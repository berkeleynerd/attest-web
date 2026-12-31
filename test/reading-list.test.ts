import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileCheck } from "../src/extension/viewer/check";
import { ReadingList } from "../src/extension/viewer/reading-list";

const first = new File(["first"], "page.html");
const second = new File(["second"], "page.html");
const third = new File(["third"], "third.html");
const last = new File(["last"], "last.html");
const failed: FileCheck = { verdict: "INVALID", reason: "Signature failed." };
const verified: FileCheck = { verdict: "AUTHENTIC", signerFingerprint: "A".repeat(40), payload: Uint8Array.of(65) };

function session(check: (file: File) => Promise<FileCheck> = async () => failed) {
  const checked: File[] = [];
  const selected: (File | undefined)[] = [];
  const results: FileCheck[] = [];
  const list = new ReadingList(
    file => { checked.push(file); return check(file); },
    file => selected.push(file),
    result => results.push(result),
  );
  return { list, checked, selected, results };
}

test("adding a batch checks only its first file and preserves same-name entries across visits", async () => {
  const { list, checked, selected } = session();
  await list.add([first, second]);
  assert.equal(list.active, 0);
  assert.equal(checked.length, 1);
  assert.equal(checked[0], first);
  await list.add([third, last]);
  assert.equal(list.files.length, 4);
  assert.equal(list.active, 2);
  assert.equal(checked.length, 2);
  assert.equal(checked[1], third);
  await list.open(1);
  await list.open(0);
  await list.open(0);
  assert.equal(checked.length, 5);
  assert.equal(checked[2], second);
  assert.equal(checked[3], first);
  assert.equal(checked[4], first);
  assert.equal(selected.at(-1), first);
  assert.equal(session().list.files.length, 0);
});

test("removing a neighbor keeps the selection, removing the active file tries next then previous", async () => {
  const { list, checked, selected } = session();
  await list.add([first, second, third, last]);
  await list.open(1);
  await list.remove(3);
  assert.equal(list.active, 1);
  assert.equal(checked.length, 2);
  await list.remove(1);
  assert.equal(list.active, 1);
  assert.equal(checked.at(-1), third);
  await list.remove(0);
  assert.equal(list.active, 0);
  assert.equal(list.files[0], third);
  assert.equal(checked.length, 3);
  assert.equal(selected.length, 3);
  await list.add([last]);
  await list.remove(1);
  assert.equal(list.active, 0);
  assert.equal(checked.at(-1), third);
  assert.equal(checked.length, 5);
  await list.remove(0);
  assert.equal(list.active, -1);
  assert.equal(list.files.length, 0);
  assert.equal(selected.at(-1), undefined);
});

test("switching back to the same file ignores earlier checks even after the latest check fails", async () => {
  const pending = Promise.withResolvers<FileCheck>();
  let calls = 0;
  const { list, results } = session(async () => ++calls === 3 ? failed : pending.promise);
  const initial = list.add([first, second]);
  const other = list.open(1);
  await list.open(0);
  pending.resolve(verified);
  await Promise.all([initial, other]);
  assert.deepEqual(results, [failed]);
});

test("clearing during a check immediately empties the list and discards the pending result", async () => {
  const pending = Promise.withResolvers<FileCheck>();
  const { list, selected, results } = session(() => pending.promise);
  const opening = list.add([first, second]);
  assert.equal(selected.at(-1), first);
  list.clear();
  assert.equal(selected.at(-1), undefined);
  assert.equal(list.active, -1);
  assert.equal(list.files.length, 0);
  pending.resolve(verified);
  await opening;
  assert.deepEqual(results, []);
});

test("removing a pending file cannot overwrite the next entry when the old read rejects", async () => {
  const pending = Promise.withResolvers<FileCheck>();
  const { list, checked, results } = session(file => file === first ? pending.promise : Promise.resolve(verified));
  const opening = list.add([first, second]);
  await list.remove(0);
  assert.equal(list.files[0], second);
  assert.equal(list.active, 0);
  pending.reject(new Error("file disappeared"));
  await opening;
  assert.equal(checked.length, 2);
  assert.deepEqual(results, [verified]);
});
