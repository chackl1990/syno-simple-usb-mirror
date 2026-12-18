'use strict';

const DsmSchedule = (() => {
  const taskApi = 'SYNO.Core.TaskScheduler';
  const weekdays = [0, 1, 2, 3, 4, 5, 6];
  const parse = (value) => typeof value === 'string' ? JSON.parse(value) : value;

  async function webApi(api, version, method, fields = {}) {
    const token = window.parent.SYNO?.SDS?.Session?.SynoToken;
    const url = new URL('/webapi/entry.cgi', window.location.origin);
    if (typeof token === 'string' && token) url.searchParams.set('SynoToken', token);
    const response = await fetch(url.href, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      body: new URLSearchParams({ api, version, method, ...fields }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || !answer?.success) {
      const code = answer?.error?.code;
      const error = new Error('DSM rejected the request' + (code ? ' (Code ' + code + ')' : '') + '.');
      error.dsmRejected = answer?.success === false;
      throw error;
    }
    return answer.data;
  }

  // Keep previously approved scripts intact until an administrator explicitly
  // saves the backup settings. Editing the schedule alone must preserve them.
  const checker = { file: 'check-usb-v3.sh', hash: '059abbb3e7bcf5aa82d2fbd5bcd3b52a1964ecff57de5c3e6f54b325ce797147' };
  const previousCheckers = [
    { file: 'check-usb-v2.sh', hash: '0d14618d308e4ad377b702a56516d0fde5e1dec087f6eb010020910d92e90e90' },
    { file: 'check-usb.sh', hash: 'e5801272dc60feaddaf9d95f780cd607b0114e38cd214829105187702f1d1d6a' },
  ];

  function scriptFor(id, key = '', helper = checker) {
    if (!/^[a-z0-9]{32}$/.test(id)) throw new Error('Invalid backup job.');
    if (key) {
      if (!/^[a-z0-9]{32}$/.test(key)) throw new Error('Invalid USB key.');
      // Pin the exact bytes executed as root, even if the package files change.
      return [
        'export PATH=/usr/bin:/bin:/usr/sbin:/sbin',
        'unset BASH_ENV ENV',
        'payload=$(cat /var/packages/synosimpleusbmirror/target/lib/' +
          helper.file + ') || exit 1',
        'digest=$(printf %s "$payload" | sha256sum) || exit 1',
        '[ "${digest%% *}" = "' + helper.hash + '" ] || exit 1',
        'exec /bin/bash -p -c "$payload" usb-check ' + id + ' ' + key,
      ].join('\n');
    }
    return "PATH=/usr/bin:/bin:/usr/sbin:/sbin\nexec su -s /bin/bash -c 'exec /var/packages/synosimpleusbmirror/target/bin/run-backup scheduled " +
      id + "' synosimpleusbmirror";
  }

  function repairScript(target) {
    if (!target || ![target.job, target.key, target.ticket].every((value) =>
      typeof value === 'string' && /^[a-z0-9]{32}$/.test(value)) ||
      typeof target.mount !== 'string' || !/^\d+:\d+:\d+$/.test(target.mount)) {
      throw new Error('Invalid manual repair request.');
    }
    return scriptFor(target.job, target.key) + ' ' + target.mount + ' ' + target.ticket;
  }

  function taskPrefix(id) {
    return 'USBMirror-' + id.slice(0, 12) + ' ';
  }

  function taskName(job) {
    const label = job.name.replace(/[^a-zA-Z0-9 ]/g, ' ').replace(/ +/g, ' ').trim().slice(0, 40).trim();
    return ('USBMirror ' + job.id.slice(0, 12) + ' ' + label).trim();
  }

  function normalizeScript(value) {
    return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
  }

  async function find(job) {
    const command = scriptFor(job.id);
    const prefix = taskPrefix(job.id);
    const matches = [];
    let conflict = false;
    const limit = 100;
    for (let offset = 0; ; offset += limit) {
      const page = await webApi(taskApi, 3, 'list', { sort_by: 'name', sort_direction: 'ASC', offset, limit });
      if (!Array.isArray(page?.tasks)) throw new Error('DSM did not return a task list.');
      for (const candidate of page.tasks) {
        const nameMatches = typeof candidate.name === 'string' &&
          (candidate.name.startsWith(prefix) ||
            candidate.name === 'USBMirror ' + job.id.slice(0, 12) ||
            candidate.name.startsWith('USBMirror ' + job.id.slice(0, 12) + ' '));
        const action = typeof candidate.action === 'string' ? candidate.action : '';
        const possibleMirror = !action || action.includes('/synosimpleusbmirror/target/bin/run-backup') ||
          action.includes('/synosimpleusbmirror/target/lib/check-usb');
        if (!nameMatches && !possibleMirror) continue;
        if (candidate.type !== 'script' || candidate.real_owner !== 'root' ||
            !/^\d+$/.test(String(candidate.id))) {
          if (nameMatches) conflict = true;
          continue;
        }
        const task = await webApi(taskApi, 4, 'get', { id: candidate.id, real_owner: 'root' });
        const extra = parse(task?.extra);
        const script = normalizeScript(extra?.script);
        const checkKey = / usb-check [a-z0-9]{32} ([a-z0-9]{32})$/.exec(script)?.[1] || '';
        const legacyCheck = Boolean(checkKey && previousCheckers.some(
          (helper) => script === scriptFor(job.id, checkKey, helper)));
        if (String(task?.id) === String(candidate.id) && task.real_owner === 'root' &&
            (legacyCheck || script === (checkKey ? scriptFor(job.id, checkKey) : command))) {
          matches.push({ ...task, extra, checkKey, legacyCheck });
        } else if (nameMatches) {
          conflict = true;
        }
      }
      if (page.tasks.length < limit || offset + page.tasks.length >= Number(page.total)) break;
    }
    if (conflict || matches.length > 1) {
      throw new Error('There are duplicate or mismatched tasks for this backup. Check the entries in DSM Task Scheduler.');
    }
    return matches[0] || null;
  }

  function formValues(task) {
    if (!task) return { enabled: true, time: '02:00', days: weekdays, supported: true };
    const plan = parse(task.schedule) || {};
    const hour = Number(plan.hour);
    const minute = Number(plan.minute);
    const days = Number(plan.repeat_date) === 1001 ? weekdays : String(plan.week_day || '').split(',').filter(Boolean).map(Number);
    const supported = Number(plan.date_type) === 0 && [1001, 1002].includes(Number(plan.repeat_date)) &&
      !Number(plan.repeat_hour) && !Number(plan.repeat_min) &&
      Number.isInteger(hour) && hour >= 0 && hour <= 23 &&
      Number.isInteger(minute) && minute >= 0 && minute <= 59 &&
      days.length > 0 && days.every((day) => weekdays.includes(day));
    return {
      enabled: task.enable === true || task.enable === 1 || task.enable === 'true',
      time: supported ? [hour, minute].map((n) => String(n).padStart(2, '0')).join(':') : '02:00',
      days,
      supported,
    };
  }

  async function save(job, settings, password) {
    if (window.location.protocol !== 'https:') throw new Error('Open DSM over HTTPS to save the schedule.');
    if (!password) throw new Error('Enter your DSM password to confirm.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(settings.time)) throw new Error('Enter a valid start time.');
    const days = [...new Set(settings.days)].sort((a, b) => a - b);
    if (!days.length || !days.every((day) => weekdays.includes(day))) throw new Error('Select at least one day of the week.');
    const [hour, minute] = settings.time.split(':').map(Number);
    const schedule = {
      date_type: 0,
      repeat_date: days.length === weekdays.length ? 1001 : 1002,
      week_day: days.join(','),
      hour, minute,
      repeat_hour: 0,
      repeat_min: 0,
      last_work_hour: hour,
      monthly_week: '[]',
    };
    const task = await find(job);
    if (task && !formValues(task).supported) throw new Error('Edit this advanced schedule in DSM Task Scheduler.');
    if (job.checkUsb && !task?.checkKey) throw new Error('Save the backup again to authorize file system checks.');
    const saved = await writeTask(job, task, schedule, settings.enabled, task?.checkKey || '', password, task?.legacyCheck);
    const verified = formValues(saved);
    if (!verified.supported || verified.enabled !== settings.enabled ||
        verified.time !== settings.time || [...verified.days].sort((a, b) => a - b).join(',') !== days.join(',')) {
      throw new Error('Could not verify the saved schedule in DSM. Check the task in Task Scheduler.');
    }
  }

  async function writeTask(job, task, schedule, enabled, checkKey, password, preserveChecker = false) {
    if (window.location.protocol !== 'https:') throw new Error('Open DSM over HTTPS to change tasks.');
    if (!password) throw new Error('Enter your DSM password to confirm.');
    const script = preserveChecker ? normalizeScript(task.extra.script) : scriptFor(job.id, checkKey);
    const auth = await webApi('SYNO.Core.User.PasswordConfirm', 2, 'auth', { password });
    if (typeof auth?.SynoConfirmPWToken !== 'string' || !auth.SynoConfirmPWToken) {
      throw new Error('DSM did not return password confirmation.');
    }
    const extra = task?.extra || {};
    await webApi(taskApi + '.Root', 4, task ? 'set' : 'create', {
      ...(task ? { id: task.id } : { type: 'script' }),
      name: task?.name || taskName(job),
      owner: 'root',
      real_owner: 'root',
      enable: enabled,
      schedule: JSON.stringify(schedule),
      extra: JSON.stringify({
        notify_enable: false,
        notify_mail: '',
        notify_if_error: false,
        ...extra,
        script,
      }),
      SynoConfirmPWToken: auth.SynoConfirmPWToken,
    });
    const saved = await find(job);
    if (!saved || normalizeScript(saved.extra.script) !== script || saved.checkKey !== checkKey ||
        formValues(saved).enabled !== enabled) {
      throw new Error('DSM did not confirm the requested task. Check Task Scheduler.');
    }
    return saved;
  }

  async function setCheck(job, key, password) {
    const task = await find(job);
    if (!task?.legacyCheck && (task?.checkKey || '') === key) return;
    // Keep an existing schedule intact. A new task runs only on demand.
    const plan = task ? parse(task.schedule) : {
      date_type: 0, repeat_date: 1001, week_day: weekdays.join(','), hour: 2, minute: 0,
      repeat_hour: 0, repeat_min: 0, last_work_hour: 2, monthly_week: '[]',
    };
    await writeTask(job, task, plan, Boolean(task && formValues(task).enabled), key, password);
  }

  async function runChecked(job) {
    if (window.location.protocol !== 'https:') throw new Error('Open DSM over HTTPS to run this backup.');
    const task = await find(job);
    if (!task?.checkKey) throw new Error('Save the backup again to authorize file system checks.');
    await webApi(taskApi, 2, 'run', { tasks: JSON.stringify([{ id: task.id, real_owner: 'root' }]) });
    return task.legacyCheck;
  }

  async function remove(job) {
    const task = await find(job);
    if (!task) return false;
    if (window.location.protocol !== 'https:') throw new Error('Open DSM over HTTPS to remove the schedule.');
    await webApi(taskApi, 2, 'delete', { tasks: JSON.stringify([{ id: task.id, real_owner: 'root' }]) });
    if (await find(job)) throw new Error('DSM still lists the schedule.');
    return true;
  }

  return { webApi, find, formValues, save, setCheck, runChecked, remove, repairScript };
})();
