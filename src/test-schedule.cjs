const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require('node:path').join(__dirname, 'payload/ui/assets/schedule.js'), 'utf8');
const job = {id: '0123456789abcdefghijklmnopqrstuv', name: "Photos ' \" \` $(cmd)"};
const other = {
  id: 80, name: 'Unrelated task', owner: 'root', real_owner: 'root', type: 'script',
  extra: {script: 'echo unrelated'},
};
const calls = [];
const tasks = [other];
let nextId = 81;
let showLegacyAction = false;
let denyConfirmation = false;
let afterSet;
const location = {protocol: 'https:', origin: 'https://nas.example.test:5001'};
const scope = vm.createContext({
  URL, URLSearchParams, TextEncoder,
  window: {location, crypto: require('node:crypto').webcrypto, parent: {SYNO: {SDS: {Session: {SynoToken: 'test-token'}}}}},
  fetch: async (target, options) => {
    const url = new URL(target);
    const p = Object.fromEntries(options.body);
    assert.equal(url.origin, location.origin);
    assert.equal(url.pathname, '/webapi/entry.cgi');
    assert.equal(url.searchParams.get('SynoToken'), 'test-token');
    assert.ok(!target.includes('secret-value'));
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    calls.push(p);
    let data;
    if (p.api === 'SYNO.Core.User.PasswordConfirm') {
      assert.equal(p.version, '2');
      assert.equal(p.password, 'secret-value');
      if (denyConfirmation) return {ok: true, json: async () => ({success: false, error: {code: 105}})};
      data = {SynoConfirmPWToken: 'confirmation'};
    } else if (p.method === 'list') {
      assert.equal(p.version, '3');
      data = {
        tasks: tasks.map((t) => ({
          ...t, extra: undefined,
          action: showLegacyAction ? 'Run: '+t.extra.script : (t.id === 80 ? 'Unrelated task' : ''),
        })),
        total: tasks.length,
      };
    } else if (p.method === 'get') {
      assert.equal(p.version, '4');
      data = tasks.find(t => t.id === Number(p.id));
    } else if (p.method === 'create' || p.method === 'set') {
      assert.equal(p.api, 'SYNO.Core.TaskScheduler.Root');
      assert.equal(p.version, '4');
      assert.equal(p.owner, 'root');
      assert.equal(p.SynoConfirmPWToken, 'confirmation');
      const existing = tasks.find(t => t.id === Number(p.id));
      const task = existing || {id: nextId++, type: p.type};
      Object.assign(task, {
        name: p.name, owner: p.owner, real_owner: p.real_owner, enable: p.enable === 'true',
        schedule: JSON.parse(p.schedule), extra: JSON.parse(p.extra),
      });
      if (existing && afterSet) afterSet(task);
      if (!existing) tasks.push(task);
      data = {id: task.id};
    } else if (p.method === 'delete') {
      assert.equal(p.api, 'SYNO.Core.TaskScheduler');
      const selected = JSON.parse(p.tasks);
      assert.equal(selected.length, 1);
      const index = tasks.findIndex(t => t.id === selected[0].id);
      assert.ok(index > 0);
      tasks.splice(index, 1);
    } else throw new Error('unexpected API call');
    return {ok: true, json: async () => ({success: true, data})};
  },
});

async function main() {
  const api = vm.runInContext(source + '\nDsmSchedule;', scope);
  assert.equal(await api.find(job), null);
  const weekly = {enabled: true, time: '21:35', days: [5, 1]};
  const daily = {enabled: false, time: '03:07', days: [0, 1, 2, 3, 4, 5, 6]};
  await api.save(job, weekly, 'secret-value');
  assert.equal(tasks.length, 2);
  assert.match(tasks[1].extra.script, /exec su -s \/bin\/bash/);
  assert.ok(!tasks[1].extra.script.includes(job.name));
  assert.equal(tasks[1].schedule.repeat_date, 1002);
  assert.equal(tasks[1].schedule.week_day, '1,5');
  assert.equal(api.formValues(await api.find(job)).time, '21:35');
  assert.equal(calls.filter(p => p.method === 'create').length, 1);

  // The earlier app gave users precisely this command for manual DSM tasks.
  tasks[1].name = 'Manually created task';
  tasks[1].extra.notify_enable = true;
  tasks[1].extra.notify_mail = 'local@example.test';
  showLegacyAction = true;
  await api.save(job, daily, 'secret-value');
  assert.equal(tasks.length, 2);
  assert.equal(tasks[1].name, 'Manually created task');
  assert.equal(tasks[1].extra.notify_enable, true);
  assert.equal(tasks[1].schedule.repeat_date, 1001);
  assert.equal(tasks[1].enable, false);

  const scheduled = tasks[1];
  tasks.push({...scheduled, id: 82});
  await assert.rejects(api.save(job, weekly, 'secret-value'), /duplicate or mismatched/);
  tasks.pop();
  denyConfirmation = true;
  await assert.rejects(api.save(job, weekly, 'secret-value'), /Code 105/);
  denyConfirmation = false;
  assert.equal(tasks[1].schedule.repeat_date, 1001);
  location.protocol = 'http:';
  const before = calls.length;
  await assert.rejects(api.save(job, weekly, 'secret-value'), /HTTPS/);
  assert.equal(calls.length, before);
  location.protocol = 'https:';
  await api.remove(job);
  assert.deepEqual(tasks, [other]);
  assert.equal(await api.remove(job), false);
  assert.equal(calls.filter(p => p.method === 'create').length, 1);
  console.log('OK: DSM task creation, verification, adoption, editing, disabling and removal preserve unrelated tasks.');

  // These are the exact on-disk DSM task commands from RC3 through RC8.
  const previous = [
    ['check-usb.sh', 'e5801272dc60feaddaf9d95f780cd607b0114e38cd214829105187702f1d1d6a'],
    ['check-usb-v2.sh', '0d14618d308e4ad377b702a56516d0fde5e1dec087f6eb010020910d92e90e90'],
    ['check-usb-v3.sh', '059abbb3e7bcf5aa82d2fbd5bcd3b52a1964ecff57de5c3e6f54b325ce797147'],
  ];
  let legacyTask;
  for (const [file, hash] of previous) {
    const command = [
      'export PATH=/usr/bin:/bin:/usr/sbin:/sbin',
      'unset BASH_ENV ENV',
      'payload=$(cat /var/packages/synosimpleusbmirror/target/lib/' + file + ') || exit 1',
      'digest=$(printf %s "$payload" | sha256sum) || exit 1',
      '[ "${digest%% *}" = "' + hash + '" ] || exit 1',
      'exec /bin/bash -p -c "$payload" usb-check ' + job.id + ' ' + 'x'.repeat(32),
    ].join('\r\n');
    const customPlan = { ...scheduled.schedule, repeat_hour: 2, monthly_week: '[2]' };
    const plan = JSON.stringify(customPlan);
    const enabled = file !== 'check-usb-v2.sh';
    const old = {
      ...scheduled, id: nextId++, name: 'USBMirror ' + job.id.slice(0,12) + ' Photos',
      enable: file === 'check-usb.sh' ? '1' : enabled,
      schedule: customPlan, extra: {script:command, notify_enable:true, notify_mail:'local@example.test'},
    };
    legacyTask = structuredClone(old);
    tasks.push(old);
    assert.equal((await api.find(job)).legacy,true);
    await assert.rejects(api.migrate(job,old.id,''), /password/);
    await assert.rejects(api.migrate(job,old.id+1,'secret-value'), /changed/);
    assert.equal(old.extra.script,command);
    old.extra.script = command.replace(hash, '0'.repeat(64));
    await assert.rejects(api.migrate(job,old.id,'secret-value'), /mismatched/);
    old.extra.script = command + ' 35:8:1 ' + 't'.repeat(32);
    await assert.rejects(api.migrate(job,old.id,'secret-value'), /mismatched/);
    old.extra.script = command;
    await api.migrate(job, old.id, 'secret-value');
    const updated = await api.find(job);
    assert.equal(updated.id,old.id);
    assert.equal(updated.legacy,false);
    assert.equal(JSON.stringify(updated.schedule),plan);
    assert.equal(updated.enable,enabled);
    assert.equal(updated.extra.notify_mail,'local@example.test');
    assert.equal(updated.extra.script,scheduled.extra.script);
    assert.ok(!updated.extra.script.includes('secret-value'));
    await assert.rejects(api.migrate(job,old.id,'secret-value'), /changed/);
    // Disabled tasks can also be removed without updating them first.
    if (!enabled) old.extra.script = command;
    await api.remove(job);
    assert.deepEqual(tasks, [other]);
  }
  console.log('OK: RC3–RC8 tasks upgrade in place, preserving advanced schedules and disabled states.');

  // Simulate DSM acknowledging set but returning different data on get.
  legacyTask.enable = false;
  Object.assign(legacyTask.schedule, {
    repeat_date: 1002, week_day: '1,5', repeat_min: 15,
    exceptions: [{month: 8, days: [1, 3]}],
  });
  legacyTask.extra.notify_if_error = false;
  legacyTask.extra.notify_options = {channels: ['email']};
  const changes = [
    ['hour', t => t.schedule.hour++],
    ['minute', t => t.schedule.minute++],
    ['weekday', t => { t.schedule.week_day = '1,6'; }],
    ['repeat mode', t => { t.schedule.repeat_date = 1001; }],
    ['interval', t => t.schedule.repeat_hour++],
    ['minutes', t => t.schedule.repeat_min++],
    ['end time', t => { delete t.schedule.last_work_hour; }],
    ['monthly week', t => { t.schedule.monthly_week = '[3]'; }],
    ['nested setting', t => { t.schedule.exceptions[0].days[1] = 4; }],
    ['new setting', t => { t.schedule.end_date = '2030-01-01'; }],
    ['missing schedule', t => { delete t.schedule; }],
    ['malformed schedule', t => { t.schedule = '{'; }],
    ['email', t => { t.extra.notify_mail = 'other@example.test'; }],
    ['notifications', t => { t.extra.notify_enable = false; }],
    ['errors only', t => { t.extra.notify_if_error = true; }],
    ['error notifications', t => { delete t.extra.notify_if_error; }],
    ['other notification options', t => { t.extra.notify_options.channels = []; }],
    ['disabled flag missing', t => { delete t.enable; }],
    ['disabled flag changed', t => { t.enable = true; }],
    ['command', t => { t.extra.script = 'echo changed'; }],
    ['task ID', t => { t.id++; }],
    ['task name', t => { t.name = 'Another backup'; }],
    ['task owner', t => { t.owner = 'another user'; }],
    ['real owner', t => { t.real_owner = 'another user'; }],
    ['task type', t => { t.type = 'another type'; }],
  ];
  for (const [name, change] of changes) {
    const item = structuredClone(legacyTask);
    tasks.push(item);
    afterSet = change;
    const start = calls.length;
    await assert.rejects(api.migrate(job, item.id, 'secret-value'), error =>
      error.reviewSchedule === true && /DSM Task Scheduler/.test(error.message) &&
      !/secret-value|@example/.test(error.message), name);
    assert.deepEqual(calls.slice(start).filter(p => !['list','get'].includes(p.method)).map(p => p.method),
      ['auth', 'set'], name);
    tasks.pop();
  }
  afterSet = undefined;

  // Do not write anything if the old task cannot be read reliably.
  for (const invalid of [{schedule: null}, {schedule: '{}'}, {schedule: []}, {schedule: '{'},
                         {enable: undefined}, {enable: 'unknown'},
                         {extra: {...legacyTask.extra, notify_enable: 'unknown'}}]) {
    tasks.push({...structuredClone(legacyTask), ...invalid});
    const start = calls.length;
    await assert.rejects(api.migrate(job, legacyTask.id, 'secret-value'), /previous DSM/);
    assert.ok(calls.slice(start).every(p => ['list','get'].includes(p.method)));
    tasks.pop();
  }

  // DSM can encode records as strings and reorder object keys and weekdays.
  tasks.push({...legacyTask, schedule: JSON.stringify(legacyTask.schedule)});
  afterSet = t => {
    t.enable = '0';
    t.schedule = JSON.stringify({...t.schedule, hour: '03', week_day: '5,1', monthly_week: [2],
      exceptions: [{days: [1, 3], month: 8}]});
    t.extra = JSON.stringify({...t.extra, notify_enable: '1', notify_if_error: 0});
  };
  await api.migrate(job, legacyTask.id, 'secret-value');
  tasks.pop();
  assert.deepEqual(tasks, [other]);
  assert.equal(calls.filter(p=>p.method==='create').length,1);
  assert.equal(calls.filter(p=>p.method==='run').length,0);
  console.log('OK: migration checks full schedules, notifications and identity on readback.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
