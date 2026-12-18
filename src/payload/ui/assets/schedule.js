'use strict';

const DsmSchedule = (() => {
  const taskApi = 'SYNO.Core.TaskScheduler';
  const weekdays = [0, 1, 2, 3, 4, 5, 6];
  const notificationDefaults = { notify_enable: false, notify_mail: '', notify_if_error: false };
  const parse = (value) => typeof value === 'string' ? JSON.parse(value) : value;

  function flag(value) {
    if ([true, 1, '1', 'true'].includes(value)) return true;
    if ([false, 0, '0', 'false'].includes(value)) return false;
    return null;
  }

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

  function scriptFor(id) {
    if (!/^[a-z0-9]{32}$/.test(id)) throw new Error('Invalid backup job.');
    return "PATH=/usr/bin:/bin:/usr/sbin:/sbin\nexec su -s /bin/bash -c 'exec /var/packages/synosimpleusbmirror/target/bin/run-backup scheduled " +
      id + "' synosimpleusbmirror";
  }

  // SHA-256 of the fixed command prefix in RC3, RC4–7 and RC8. Recognize
  // only exact old DSM tasks for this job. Never run or recreate that command.
  const legacyPrefixes = new Set([
    '23f0c155dddcc8c3e2e6c266f008050d1980df38b66fd427ed1c2eb5d0f59fb4',
    'd3ad5d7199f0d48dacbb43275786f0ca59931653a1b092db7d0edab856f3b6f9',
    '7e6341fdfaf5c4dff7a941863ea5dc7ded8eea121030712b1db9a3dbbc9517ee',
  ]);

  async function isLegacyTask(script, id) {
    const suffix = / ([a-z0-9]{32}) [a-z0-9]{32}$/.exec(script);
    if (suffix?.[1] !== id) return false;
    if (!window.crypto?.subtle) throw new Error('Open DSM over HTTPS to verify the previous schedule.');
    const data = new TextEncoder().encode(script.slice(0, suffix.index));
    const hash = new Uint8Array(await window.crypto.subtle.digest('SHA-256', data));
    return legacyPrefixes.has(Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join(''));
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
          action.includes('/synosimpleusbmirror/target/lib/');
        if (!nameMatches && !possibleMirror) continue;
        if (candidate.type !== 'script' || candidate.real_owner !== 'root' ||
            !/^\d+$/.test(String(candidate.id))) {
          if (nameMatches) conflict = true;
          continue;
        }
        const task = await webApi(taskApi, 4, 'get', { id: candidate.id, real_owner: 'root' });
        const extra = parse(task?.extra);
        const script = normalizeScript(extra?.script);
        const legacy = await isLegacyTask(script, job.id);
        if (String(task?.id) === String(candidate.id) && task.real_owner === 'root' &&
            (task.type === undefined || task.type === 'script') &&
            (task.owner === undefined || task.owner === 'root') &&
            (legacy || script === command)) {
          matches.push({ ...task, extra, legacy });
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
      enabled: flag(task.enable) === true,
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
    if (task?.legacy) throw new Error('Reopen Schedule to update the existing DSM task first.');
    await writeTask(job, task, schedule, settings.enabled, password);
    const saved = await readBack(job, task, settings.enabled);
    const verified = formValues(saved);
    if (!verified.supported || verified.enabled !== settings.enabled ||
        verified.time !== settings.time || [...verified.days].sort((a, b) => a - b).join(',') !== days.join(',')) {
      throw new Error('Could not verify the saved schedule in DSM. Check the task in Task Scheduler.');
    }
  }

  async function writeTask(job, task, schedule, enabled, password) {
    if (window.location.protocol !== 'https:') throw new Error('Open DSM over HTTPS to change tasks.');
    if (!password) throw new Error('Enter your DSM password to confirm.');
    const script = scriptFor(job.id);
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
      extra: JSON.stringify({ ...notificationDefaults, ...extra, script }),
      SynoConfirmPWToken: auth.SynoConfirmPWToken,
    });
  }

  async function readBack(job, task, enabled) {
    const saved = await find(job);
    if (!saved || saved.legacy || (task && String(saved.id) !== String(task.id)) ||
        flag(saved.enable) !== enabled) {
      throw new Error('DSM did not confirm the requested task. Check Task Scheduler.');
    }
    return saved;
  }

  // Compare all JSON fields, including advanced rules the weekly form cannot
  // represent. Object key order carries no meaning. Array order normally does.
  function sameSettings(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' ||
        Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every(key => Object.hasOwn(b, key) && sameSettings(a[key], b[key]));
  }

  // Normalize only known DSM encodings for comparison. Send the original
  // plan back unchanged, including fields added by newer DSM versions.
  function comparablePlan(plan) {
    if (!plan || typeof plan !== 'object' || Array.isArray(plan) || !Object.keys(plan).length) {
      throw new Error('Missing schedule.');
    }
    const result = { ...plan };
    for (const key of ['date_type', 'repeat_date', 'hour', 'minute', 'repeat_hour', 'repeat_min', 'last_work_hour']) {
      if (typeof plan[key] === 'string' && /^\d+$/.test(plan[key]) && Number.isSafeInteger(Number(plan[key]))) {
        result[key] = Number(plan[key]);
      }
    }
    if (typeof plan.week_day === 'string' && /^[0-6](,[0-6])*$/.test(plan.week_day)) {
      result.week_day = plan.week_day.split(',').sort().join(',');
    }
    if (typeof plan.monthly_week === 'string' && plan.monthly_week.trim().startsWith('[')) {
      result.monthly_week = JSON.parse(plan.monthly_week);
    }
    return result;
  }

  function notifications(extra) {
    const settings = {};
    for (const [key, value] of Object.entries(extra)) {
      if (key.startsWith('notify_')) settings[key] = value;
    }
    for (const key of ['notify_enable', 'notify_if_error']) {
      if (!Object.hasOwn(settings, key)) continue;
      settings[key] = flag(settings[key]);
      if (settings[key] === null) throw new Error('Unknown notification setting.');
    }
    return settings;
  }

  function verificationError(field) {
    const error = new Error('Could not verify the updated ' + field +
      '. Check the task in DSM Task Scheduler before the next backup.');
    error.reviewSchedule = true;
    return error;
  }

  async function migrate(job, taskId, password) {
    const task = await find(job);
    if (!task?.legacy || String(task.id) !== String(taskId)) {
      throw new Error('The previous DSM task has changed. Reopen Schedule and check it again.');
    }
    const enabled = flag(task.enable);
    if (enabled === null) throw new Error('Could not read the previous DSM task state. Check DSM Task Scheduler.');
    let plan, expectedPlan, expectedNotifications;
    try {
      plan = parse(task.schedule);
      expectedPlan = comparablePlan(plan);
      expectedNotifications = notifications(task.extra);
    } catch {
      throw new Error('Could not read the previous DSM schedule or notification settings. Check DSM Task Scheduler.');
    }
    await writeTask(job, task, plan, enabled, password);
    // A successful set may already have changed the task. Never repeat the
    // write or restore the obsolete command if verification fails.
    let saved, savedPlan, savedNotifications;
    try {
      saved = await readBack(job, task, enabled);
      savedPlan = comparablePlan(parse(saved.schedule));
      savedNotifications = notifications(saved.extra);
    } catch {
      throw verificationError('task');
    }
    if (saved.name !== task.name) throw verificationError('task name');
    if (!sameSettings(expectedPlan, savedPlan)) throw verificationError('schedule');
    // DSM may omit defaults on both reads, but a value that was explicitly
    // present before the migration must still be present afterwards.
    for (const [key, value] of Object.entries(notificationDefaults)) {
      if (!Object.hasOwn(expectedNotifications, key) && savedNotifications[key] === value) {
        delete savedNotifications[key];
      }
    }
    if (!sameSettings(expectedNotifications, savedNotifications)) throw verificationError('notification settings');
  }

  async function remove(job) {
    const task = await find(job);
    if (!task) return false;
    if (window.location.protocol !== 'https:') throw new Error('Open DSM over HTTPS to remove the schedule.');
    await webApi(taskApi, 2, 'delete', { tasks: JSON.stringify([{ id: task.id, real_owner: 'root' }]) });
    if (await find(job)) throw new Error('DSM still lists the schedule.');
    return true;
  }

  return { webApi, find, formValues, save, migrate, remove };
})();
