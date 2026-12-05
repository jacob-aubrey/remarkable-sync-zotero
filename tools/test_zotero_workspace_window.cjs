const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function main() {
  const events = [];
  let focused = true;
  const workspace = {
    document: {hasFocus: () => focused},
    windowState: 1, STATE_MINIMIZED: 2,
    minimize() { this.windowState = 2; events.push('minimize'); },
    restore() { this.windowState = 1; events.push('restore'); },
    focus() { events.push('focus'); },
  };
  const library = {openDialog(_url, _name, features) { events.push(features); return workspace; }};
  const context = {Zotero: {isWin: true, getMainWindow: () => library}};
  vm.runInNewContext(fs.readFileSync('zotero-support/ui.js', 'utf8'), context);
  const ui = context.NotableUI;
  ui.attach = () => {};
  ui.open();
  assert.match(events.shift(), /,dependent\b/);
  await assert.rejects(ui.showInZotero(async () => { throw Error('Unavailable'); }), /Unavailable/);
  assert.deepEqual(events, []);
  assert.equal(await ui.showInZotero(async () => { events.push('navigate'); return 'result'; }), 'result');
  assert.deepEqual(events.splice(0), ['navigate', 'minimize']);
  ui.open();
  assert.deepEqual(events.splice(0), ['restore', 'focus']);
  focused = false;
  await ui.showInZotero(async () => 'background');
  assert.deepEqual(events, []);
  ui.view = null;
  context.Zotero.isWin = false;
  ui.open();
  assert.doesNotMatch(events.shift(), /,dependent\b/);
  console.log('PASS: Windows window ownership, intentional library navigation, and workspace restore');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
