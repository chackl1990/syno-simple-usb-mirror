const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const project = __dirname;
const source = fs.readFileSync(path.join(project,'payload/ui/assets/rights.js'), 'utf8');
const schedule = fs.readFileSync(path.join(project,'payload/ui/assets/schedule.js'), 'utf8');
const asset = fs.readFileSync(path.join(project,'payload/ui/assets/grant-permissions.txt'), 'utf8');
const digest = crypto.createHash('sha256').update(asset.replace(/\n+$/, '')).digest('hex');
const store = new Map();
const calls = [];
let task;
let report;
let finishedHistory = [];
let refuseStart = false;
let allowDelete = true;
const browser = {
  window: { location: { protocol: 'https:' }, parent: { SYNO: { SDS: { Session: { SynoToken: 'test-token' } } } } },
  crypto,
  localStorage: {
    getItem: (key) => store.get(key) || null,
    setItem: (key,value) => store.set(key,value),
    removeItem: (key) => store.delete(key),
  },
  fetch: async (target, options) => {
    assert.match(target, /^api\.cgi\?rights-result=[0-9a-f]{32}$/);
    assert.equal(options.headers['X-SYNO-TOKEN'], 'test-token');
    return { status: report ? 200 : 404, ok: Boolean(report), text: async () => report };
  },
  DsmSchedule: {
    repairScript: vm.runInNewContext(schedule + '\nDsmSchedule.repairScript;'),
    webApi: async (api, version, method, fields) => {
      calls.push(method);
      switch (method) {
        case 'auth':
          assert.equal(fields.password, 'test-confirm');
          return {SynoConfirmPWToken:'confirmation'};
        case 'create':
          assert.equal(api, 'SYNO.Core.TaskScheduler.Root');
          assert.equal(fields.enable, false);
          assert.equal(fields.owner, 'root');
          assert.equal(fields.SynoConfirmPWToken, 'confirmation');
          assert.match(fields.name, /^USBMirror (Permissions|Repair) [a-f0-9]{32}$/);
          task = { ...fields, id: 17 };
          return { id: 17 };
        case 'list':
          return { tasks: task ? [task] : [], total: task ? 1 : 0 };
        case 'get':
          assert.equal(fields.id, 17);
          return task;
        case 'run':
          assert.equal(task.enable, false);
          assert.match(fields.tasks, /"id":17/);
          if (refuseStart) throw Object.assign(new Error('DSM rejected the start request.'), {dsmRejected:true});
          return {};
        case 'get_history_status_list':
          return finishedHistory;
        case 'delete':
          assert.ok(allowDelete);
          assert.match(fields.tasks, /"id":17/);
          task = null;
          return {};
        default:
          throw new Error(method);
      }
    },
  },
};

function load(sourceCode = source) {
  return vm.runInNewContext(sourceCode + '\nDsmRights;', { ...browser });
}

async function main() {
  const api = load();
  const id = await api.requestRun('test-confirm');
  const cmd = api.rootCommand(id);
  assert.match(cmd,/sha256sum/);
  assert.ok(cmd.includes(digest));
  assert.ok(Buffer.byteLength(cmd,'utf8') < 4095);
  assert.equal(spawnSync('bash',['-n'],{input:cmd}).status,0);
  assert.equal(api.pending(),id);
  await assert.rejects(api.requestRun('test-confirm'), /still pending/);
  assert.equal(await api.completed(id),null);
  assert.ok(!calls.includes('delete'));
  const restored = load();
  assert.equal(restored.pending(),id);
  finishedHistory = [{timestamp:'1',stop_time:'2000-01-01 00:01:00',exit_code:0}];
  assert.equal(await restored.completed(id),null);
  report = '1\nTest error\n';
  const received = await restored.completed(id);
  assert.equal(received.exit,1);
  assert.match(received.output,/^Test error/);
  await restored.remove(id);
  restored.forget(id);
  assert.equal(restored.pending(),null);
  assert.equal(task,null);

  report = undefined;
  refuseStart = true;
  await assert.rejects(api.requestRun('test-confirm'), /rejected the start/);
  assert.equal(task,null);
  assert.equal(api.pending(),null);
  browser.window.location.protocol='http:';
  const before = calls.length;
  await assert.rejects(api.requestRun('test-confirm'), /HTTPS/);
  assert.equal(calls.length,before);

  browser.window.location.protocol='https:';
  refuseStart = false;
  const repair = vm.runInNewContext(source + '\nDsmRepair;', { ...browser });
  const target = { job: 'j'.repeat(32), key: 'k'.repeat(32), mount: '35:8:1', ticket: 't'.repeat(32) };
  for (const field of Object.keys(target)) {
    await assert.rejects(repair.requestRun('test-confirm', { ...target, [field]: 'invalid' }), /Invalid manual repair/);
  }
  const rid = await repair.requestRun('test-confirm', target);
  const command = JSON.parse(task.extra).script;
  assert.equal(api.pending(), null);
  assert.equal(task.name, 'USBMirror Repair ' + rid);
  assert.ok(!command.includes('test-confirm'));
  assert.ok(command.includes('usb-check ' + Object.values(target).join(' ')));
  assert.equal(spawnSync('bash',['-n'],{input:command}).status,0);
  assert.ok(Buffer.byteLength(command,'utf8') < 4095);
  const reopened = vm.runInNewContext(source + '\nDsmRepair;', { ...browser });
  assert.equal(reopened.pending(),rid);
  assert.equal(await reopened.completed(rid),null);
  task.extra = JSON.stringify({script: command + '\necho changed'});
  await assert.rejects(reopened.remove(rid), /does not match/);
  task.extra = JSON.stringify({script:command});
  report = '69\n';
  assert.equal((await reopened.completed(rid)).exit,69);
  await reopened.remove(rid);
  reopened.forget(rid);
  assert.equal(repair.pending(),null);
  assert.equal(task,null);
  console.log('OK: manual repair task validates its mount, preserves unrelated tasks and cleans up after reload.');

  const tmp = fs.mkdtempSync(path.join(project,'rights-fixture-'));
  try {
    const pkg = path.join(tmp,'pkg');
    const tools = path.join(tmp,'tools');
    fs.mkdirSync(path.join(pkg,'target/ui/assets'),{recursive:true});
    fs.mkdirSync(path.join(pkg,'target/bin'),{recursive:true});
    fs.mkdirSync(tools);
    const mockPayload = "#!/bin/bash\nprintf 'Testausgabe\\n'\nexit 0\n";
    const mockDigest = crypto.createHash('sha256').update(mockPayload.trimEnd()).digest('hex');
    const payloadPath = path.join(pkg,'target/ui/assets/grant-permissions.txt');
    fs.writeFileSync(payloadPath,mockPayload);
    const write = (target,text)=>fs.writeFileSync(target,'#!/bin/bash\n'+text+'\n',{mode:0o755});
    write(path.join(tools,'stat'),'echo synosimpleusbmirror');
    write(path.join(tools,'su'),'/bin/bash -c "$4"');
    const tested = load(source.replace(digest,mockDigest)).rootCommand(id)
      .replaceAll('/var/packages/synosimpleusbmirror',pkg)
      .replace('/run/synosimpleusbmirror-rights.lock',path.join(tmp,'task.lock'))
      .replace('PATH=/usr/syno/sbin:', 'PATH='+tools+':/usr/syno/sbin:');
    const good = spawnSync('bash',{input:tested,encoding:'utf8'});
    assert.equal(good.status,0,good.stderr);
    const result = path.join(pkg,'var/mirror/rights',id+'.result');
    assert.equal(fs.readFileSync(result,'utf8'),'0\nTestausgabe');
    assert.ok(!fs.existsSync(path.join(pkg,'var/mirror/jobs')));
    assert.ok(!tested.includes('write-rights-logs'));
    fs.writeFileSync(payloadPath,"echo 'UNGEPRUEFT'\n");
    const bad=spawnSync('bash',{input:tested,encoding:'utf8'});
    assert.equal(bad.status,1,bad.stderr);
    assert.ok(!bad.stdout.includes('UNGEPRUEFT'));
    assert.match(fs.readFileSync(result,'utf8'),/^1\nThe permissions script checksum/);
    // Execute the one-shot task with an inert helper and a simulated package user.
    const checker = path.join(pkg,'target/lib/check-usb-v3.sh');
    fs.mkdirSync(path.dirname(checker));
    const fake = '[[ "$*" == "' + Object.values(target).join(' ') + '" ]] || exit 1\nexit 69';
    fs.writeFileSync(checker, fake);
    const testedRepair = command.replaceAll('/var/packages/synosimpleusbmirror',pkg)
      .replaceAll('PATH=/usr/bin:', 'PATH='+tools+':/usr/bin:')
      .replace(/[0-9a-f]{64}/, crypto.createHash('sha256').update(fake).digest('hex'));
    const run = spawnSync('bash',{input:testedRepair,encoding:'utf8'});
    assert.equal(run.status,69,run.stderr);
    const outcome=path.join(pkg,'var/mirror/rights',rid+'.result');
    assert.equal(fs.readFileSync(outcome,'utf8'),'69\n');
    fs.writeFileSync(checker, 'exit 0');
    assert.equal(spawnSync('bash',{input:testedRepair}).status,1);
    assert.equal(fs.readFileSync(outcome,'utf8'),'1\n');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  console.log('OK: disabled root task, startup, results, cleanup, resuming, integrity checks and shell execution.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
