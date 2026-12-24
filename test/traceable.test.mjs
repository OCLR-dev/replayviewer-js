import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import {
  computeModDifficulty, generateStdAutoReplay, loadSkin, parseBeatmap,
  Player, Renderer, synthesizeAutoReplay, TimeMapper,
} from '../dist/index.js';

class RecordingCanvas {
  strokes = [];
  fills = [];
  bitmaps = [];
  text = [];

  getContext() {
    const ctx = {
      globalCompositeOperation: 'source-over',
      save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, closePath() {},
      fillRect() {}, strokeText() {},
      fill: () => this.fills.push(ctx.fillStyle),
      stroke: () => this.strokes.push([ctx.globalCompositeOperation, ctx.strokeStyle, ctx.lineWidth]),
      drawImage: bitmap => this.bitmaps.push(bitmap),
      fillText: text => this.text.push(text),
    };
    return ctx;
  }
}

test('Traceable renders approach circles and combo-coloured slider outlines', async t => {
  globalThis.OffscreenCanvas = RecordingCanvas;
  t.after(() => { delete globalThis.OffscreenCanvas; });

  const beatmap = parseBeatmap(`osu file format v14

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
64,64,1000,1,0
192,192,1400,2,0,L|292:192,2,100
`);
  // Both modes use the same colours so toggling TC must also invalidate the slider bitmap.
  const skin = await loadSkin(zipSync({ 'skin.ini': strToU8('[Colours]\nCombo1:255,0,0\nSliderBorder:255,0,0') }).buffer);
  const stable = synthesizeAutoReplay(beatmap, '', []);
  const noMod = { ...stable, scoreInfo: { mods: [] } };
  const traceable = { ...stable, scoreInfo: { mods: [{ acronym: 'TC' }] } };
  assert.equal(computeModDifficulty(beatmap, stable).isTC, false);
  assert.equal(computeModDifficulty(beatmap, { ...traceable, mode: 1 }).isTC, false);
  assert.equal(computeModDifficulty(beatmap, traceable).isTC, true);

  const makeRenderer = replay => {
    const canvas = new RecordingCanvas();
    const mods = computeModDifficulty(beatmap, replay);
    const frames = generateStdAutoReplay(beatmap, mods).filter(frame => frame.time >= 1000);
    replay = { ...replay, frames: synthesizeAutoReplay(beatmap, '', frames).frames };
    const time = new TimeMapper(replay.frames);
    const renderer = new Renderer(canvas, new Player(time.presentationDurationMs), replay, beatmap, skin, time, null, mods);
    Object.assign(renderer.options, {
      showFollowpoints: false, showJudgement: false, showKeyOverlay: false, showModIcons: false, showURBar: false,
    });
    return { renderer, canvas };
  };

  const regular = makeRenderer(noMod);
  regular.renderer.renderFrameAt(800);
  assert.deepEqual(regular.canvas.text, ['2', '1']);
  assert.ok(regular.canvas.fills.length > 0);
  const [body] = regular.canvas.bitmaps;
  const checkTrack = bitmap => {
    const bands = bitmap.strokes.filter(([, colour]) => colour.startsWith('rgb('));
    assert.ok(bands.length > 1);
    const channels = band => band[1].match(/\d+/g).map(Number);
    const rim = channels(bands[0]);
    const centre = channels(bands.at(-1));
    assert.ok(bands[0][2] > bands.at(-1)[2]);
    assert.ok(centre.every((value, i) => value < rim[i]), 'Both sides are brighter than the centre');
    assert.deepEqual(bitmap.strokes.filter(([op]) => op === 'destination-out'), [
      ['destination-out', 'rgba(0,0,0,0.3)', bands[0][2]],
    ], 'Track opacity is applied once after compositing');
    return centre;
  };
  assert.deepEqual(checkTrack(body), [153, 0, 0], 'Uses the combo colour by default');
  const strokeCount = body.strokes.length;
  regular.renderer.renderFrameAt(2150); // During the final, reversed slider span.
  assert.deepEqual(regular.canvas.bitmaps, [body, body]);
  assert.equal(regular.canvas.bitmaps[1], body);
  assert.equal(body.strokes.length, strokeCount, 'Reusing a body must not paint it again');

  const tc = makeRenderer(traceable);
  tc.renderer.renderFrameAt(800);
  assert.deepEqual(tc.canvas.text, []);
  assert.deepEqual(tc.canvas.fills, ['#ffffff'], 'Only the repeat arrow is filled');
  assert.deepEqual(tc.canvas.strokes.map(([, , width]) => width), [2, 2, 2]);
  const [outline] = tc.canvas.bitmaps;
  assert.notEqual(outline, body);
  assert.deepEqual(outline.strokes.map(([operation, colour]) => [operation, colour]), [
    ['source-over', '#ff0000'],
    ['destination-out', '#ff0000'],
  ]);
  assert.ok(outline.strokes[1][2] < outline.strokes[0][2]);
  tc.renderer.renderFrameAt(2150);
  assert.equal(tc.canvas.bitmaps.at(-1), outline);
  assert.ok(tc.canvas.fills.includes('rgba(255,255,255,0.9)'), 'Slider ball stays visible');

  for (const time of [1010, 1410]) {
    const regularStart = regular.canvas.fills.length;
    const tcStart = tc.canvas.fills.length;
    regular.renderer.renderFrameAt(time);
    tc.renderer.renderFrameAt(time);
    const headFill = 'rgba(255,0,0,0.25)';
    assert.ok(regular.canvas.fills.slice(regularStart).includes(headFill));
    assert.ok(!tc.canvas.fills.slice(tcStart).includes(headFill));
  }

  // Even black and white overrides need visible contrast.
  for (const override of ['#000000', '#ffffff']) {
    skin.config.sliderTrackOverride = override;
    regular.renderer.renderFrameAt(800);
    const tinted = regular.canvas.bitmaps.at(-1);
    assert.notEqual(tinted, body);
    const centre = checkTrack(tinted);
    assert.equal(centre[0], centre[1]);
    assert.equal(centre[0], override === '#000000' ? 0 : 153);
  }
});
