import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createAutoPreviewSession, loadSkin, md5, Mod } from '../dist/index.js';

const standard = strToU8(`osu file format v14
[General]
Mode:0
[Difficulty]
CircleSize:4
OverallDifficulty:5
ApproachRate:5
SliderMultiplier:1
SliderTickRate:1
[TimingPoints]
0,500,4,2,1,100,1,0
[HitObjects]
64,64,500,1,0
64,64,750,1,0
192,192,1200,2,0,L|292:192,2,100
256,192,2600,8,0,4600
`);
const other = strToU8('osu file format v14\n[General]\nMode:3\n[HitObjects]\n64,64,1000,1,0');
const skin = await loadSkin(zipSync({ 'skin.ini': strToU8('[Colours]\nCombo1:255,0,0') }).buffer);
const preview = (beatmapHash, map = standard, mods) => createAutoPreviewSession({
  beatmapHash, mods, beatmapSet: zipSync({ 'other.osu': other, 'map.osu': map }).buffer,
  skin, canvas: { getContext: () => ({ scale() {} }) },
  audioContext: { createGain: () => ({ connect() {}, disconnect() {} }) },
});

test('Auto selects the exact difficulty and judges early stacked circles, a repeat slider and spinner', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  const session = await preview(md5(standard).toUpperCase());
  t.after(() => session.destroy());
  assert.equal(session.replay.beatmapHash, md5(standard));
  assert.equal(session.replay.mods, 0);
  assert.equal(session.beatmap.hitObjects[0].stackHeight, 1);
  const hits = session.renderer.hitResults.filter(hit => !hit.isSliderSub);
  assert.equal(hits[0].time, 500);
  assert.deepEqual(hits.map(hit => hit.judgement), [300, 300, 300, 300]);
  assert.ok(session.player.durationMs >= 5600);
  session.player.seek(1750);
  assert.equal(session.timeMapper.toMapTime(session.player.currentTimeMs), 1750);
});

test('Auto applies Hidden, Hard Rock and Double Time to the generated play and the renderer', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  for (const mods of [Mod.Hidden, Mod.HardRock, Mod.DoubleTime]) {
    const session = await preview(md5(standard), standard, mods);
    t.after(() => session.destroy());
    assert.equal(session.replay.mods, mods);
    assert.equal(session.renderer.options.modHidden, mods === Mod.Hidden);
    assert.equal(session.modDiff.flipY, mods === Mod.HardRock);
    const press = session.replay.frames.find(frame => frame.keys);
    assert.equal(press.y, (mods === Mod.HardRock ? 320 : 64) - session.modDiff.circleRadiusPx / 10);
    assert.equal(session.speed, mods === Mod.DoubleTime ? 1.5 : 1);
    assert.equal(session.timeMapper.toMapTime(1000), mods === Mod.DoubleTime ? 1500 : 1000);
    const hits = session.renderer.hitResults.filter(hit => !hit.isSliderSub);
    assert.deepEqual(hits.map(hit => hit.judgement), [300, 300, 300, 300]);
  }
});

test('Auto never substitutes the first difficulty or expands an invalid timeline', async () => {
  await assert.rejects(preview(''), /MD5/);
  await assert.rejects(preview('0'.repeat(32)), /matches/);
  await assert.rejects(preview(md5(other)), /osu!standard/);
  const repeats = strToU8('osu file format v14\n[HitObjects]\n64,64,1000,2,0,L|164:64,999999999,100');
  await assert.rejects(preview(md5(repeats), repeats), /repeat count/);
  const invalid = strToU8('osu file format v14\n[HitObjects]\n256,192,1000,8,0,999999999');
  await assert.rejects(preview(md5(invalid), invalid), /timeline/);
});
