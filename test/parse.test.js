'use strict';
// Tolkning av inklistrade veckolistor (Admin → Importera).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseRoutines } = require('../public/parse-routines.js');

test('veckolistan från köket tolkas rätt', () => {
  const { tasks, ignored } = parseRoutines(fs.readFileSync(path.join(__dirname, 'fixtures', 'veckorutiner.txt'), 'utf8'));
  assert.deepEqual(ignored, [], 'inledningen "… Måndag :" räknas som rubrik för måndag');
  assert.equal(tasks.length, 20);
  const get = (title, zone) => tasks.find((t) => t.title === title && t.zone === zone);
  assert.deepEqual(get('Tempa leverans', 'Veckorutiner').days, [1, 3, 5], 'samma rutin flera dagar blir en');
  assert.deepEqual(get('Byt ut brödtorn', 'Specialstäd').days, [1, 4, 5]);
  assert.deepEqual(get('Gång mellan disk och kök', 'Specialstäd').days, [3, 0], 'söndag sist');
  assert.deepEqual(get('Städa fritöser', 'Veckorutiner').days, [4, 0]);
  assert.equal(get('Kylar under stekbord och fritöser', 'Specialstäd').how, 'Lämna tomma och avstängda över natten', 'parentes blir instruktion');
  assert.deepEqual(get('Töm fritöser', 'Veckorutiner').days, [3]);
  assert.deepEqual(get('Töm fritöser', 'Specialstäd').days, [6]);
  assert.deepEqual(get('Hyllorna bredvid kylen', 'Specialstäd').days, [2], '"Tisdag." med punkt är en rubrik');
  assert.deepEqual(get('Städa personaltoa', 'Specialstäd').days, [0], '"Specialstäd." med punkt är en rubrik');
  assert.ok(get('Service?', 'Specialstäd'));
  assert.ok(tasks.every((t) => t.freq === 'weekly' && !/[.]$/.test(t.title)));
});

test('andra skrivsätt: förkortningar, punktlistor, varje dag och text före första dagen', () => {
  const { tasks, ignored } = parseRoutines('Rutiner för köket\n\nVarje dag:\n- Torka bänkar.\n\nmån:\n• Diska fläkt (Använd avfettning) (Handskar)\nKyl & frys:\nAvfrosta frys\n\nTors\n- Diska fläkt.');
  assert.deepEqual(ignored, ['Rutiner för köket']);
  const by = Object.fromEntries(tasks.map((t) => [t.title + '|' + t.zone, t]));
  assert.equal(by['Torka bänkar|Veckorutiner'].freq, 'daily');
  assert.deepEqual(by['Diska fläkt|Veckorutiner'].days, [1, 4]);
  assert.equal(by['Diska fläkt|Veckorutiner'].how, 'Använd avfettning\nHandskar');
  assert.deepEqual(by['Avfrosta frys|Kyl & frys'].days, [1]);
});
