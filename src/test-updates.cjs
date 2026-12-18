const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'payload/ui/assets/updates.js'), 'utf8');
const repo = 'chackl1990/syno-simple-usb-mirror';
const releases = `https://github.com/${repo}/releases`;
const asset = (version) => ({ state: 'uploaded', name: `synosimpleusbmirror-${version}-noarch.spk` });
const stable = {
  tag_name: '1.3.5', draft: false, prerelease: false,
  assets: [asset('1.3.5-0014'), { state: 'uploaded', name: 'SHA256SUMS' }],
};
let response;
const calls = [];
const app = vm.createContext({
  AbortSignal,
  fetch: async (url, options) => {
    calls.push({ url, options });
    if (response instanceof Error) throw response;
    return response;
  },
});
vm.runInContext(source, app);

async function test() {
  response = { ok: true, json: async () => stable };
  const update = await app.findUpdate('1.3.5-0009');
  assert.equal(calls.length, 1);
  const { url, options } = calls[0];
  assert.equal(url, `https://api.github.com/repos/${repo}/releases/latest`);
  assert.equal(options.credentials, 'omit');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.equal(options.headers, undefined);
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(update.version, '1.3.5-0014');
  assert.equal(update.page, `${releases}/tag/1.3.5`);
  assert.equal(update.download, `${releases}/download/1.3.5/${stable.assets[0].name}`);
  for (const installed of ['1.3.5-0014', '1.3.5-0015', '1.3.10-0001', '2.0.0-0001']) {
    assert.equal(await app.findUpdate(installed), null);
  }

  response = { ok: true, json: async () => ({
    ...stable, tag_name: 'v1.3.10-0020', assets: [asset('1.3.10-0020')],
  }) };
  assert.equal((await app.findUpdate('1.3.9-0099')).version, '1.3.10-0020');
  response = { ok: true, json: async () => ({
    ...stable, assets: [asset('1.3.5-0100'), asset('1.3.5-0014')],
  }) };
  assert.equal((await app.findUpdate('1.3.5-0099')).version, '1.3.5-0100');

  for (const invalid of [
    { prerelease: true }, { draft: true }, { tag_name: '1.3.5-rc.1' },
    { tag_name: '../other' }, { tag_name: 'v1.3.5-0013' }, { assets: [] },
    { assets: [asset('1.3.4-0014')] }, { assets: [{ ...asset('1.3.5-0014'), state: 'starter' }] },
    { assets: [{ state: 'uploaded', name: 'other-1.3.5-0014-noarch.spk' }] },
  ]) {
    response = { ok: true, json: async () => ({ ...stable, ...invalid }) };
    assert.equal(await app.findUpdate('1.3.3-0001'), null);
  }
  for (response of [new Error('Offline'), { ok: false }, { ok: true, json: async () => JSON.parse('!') }]) {
    assert.equal(await app.findUpdate('1.3.3-0001'), null);
  }
  console.log('OK: stable GitHub updates, DSM build comparison, SPK selection and offline behavior');
}

test().catch((error) => { console.error(error); process.exitCode = 1; });
