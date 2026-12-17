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
const location = {protocol: 'https:', origin: 'https://nas.example.test:5001'};
const scope = vm.createContext({
  URL, URLSearchParams,
  window: {location, parent: {SYNO: {SDS: {Session: {SynoToken: 'test-token'}}}}},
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
}

main().catch(error => { console.error(error); process.exitCode = 1; });
