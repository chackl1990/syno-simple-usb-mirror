'use strict';

const $ = (id) => document.getElementById(id);
const actionMenu = $('actions-menu');
const labels = {
  never: 'Ready', waiting: 'Queued', running: 'Running',
  cancelling: 'Cancelling', finalizing: 'Flushing writes',
  cancelled: 'Cancelled', interrupted: 'Interrupted', success: 'Succeeded', error: 'Failed',
  warning: 'Succeeded with warning',
};
const activeStates = ['waiting', 'running', 'cancelling', 'finalizing'];
let editId = '';
let savingJob = false;
let markerId = '';
let logId = '';
let loading = false;
let signature = '';
const usbSamples = new Map();
let scheduleJob = null;
let scheduleBusy = false;
let previousTaskId = null;
const scheduleNotices = new Map();
let rightsBusy = false;
let openActionMenu = null;

async function request(action, id = '', method = 'GET', body) {
  // The app page and DSM window share the same origin.
  const token = window.parent.SYNO?.SDS?.Session?.SynoToken;
  const response = await fetch('api.cgi?' + action + (id ? '=' + id : ''), {
    method, body, credentials: 'same-origin', cache: 'no-store',
    headers: {
      'X-USB-Mirror-Request': '1',
      ...(typeof token === 'string' && token ? { 'X-SYNO-TOKEN': token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'text/plain; charset=UTF-8' }),
    },
  });
  if (!response.ok) throw new Error((await response.text()).trim());
  return ['list', 'choices'].includes(action) ? response.json() : response.text();
}

function feedback(message, error = false) {
  $('feedback').textContent = message;
  $('feedback').dataset.error = error;
}

function action(label, handler, disabled) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.disabled = Boolean(disabled);
  button.onclick = () => {
    closeActions(true);
    return Promise.resolve().then(handler).catch((error) => feedback(error.message, true));
  };
  return button;
}

function closeActions(restoreFocus = false) {
  if (!openActionMenu) return;
  const { trigger } = openActionMenu;
  openActionMenu = null;
  actionMenu.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus({ preventScroll: true });
}

function positionActions() {
  const bounds = openActionMenu.trigger.getBoundingClientRect();
  const edge = 6;
  const { clientHeight, clientWidth } = document.documentElement;
  const left = Math.min(bounds.right, clientWidth - edge) - actionMenu.offsetWidth;
  const below = bounds.bottom + 4;
  const top = below + actionMenu.offsetHeight <= clientHeight - edge
    ? below : bounds.top - actionMenu.offsetHeight - 4;
  actionMenu.style.left = Math.max(edge, left) + 'px';
  actionMenu.style.top = Math.max(edge, top) + 'px';
}

function populateActions(job) {
  const focused = actionMenu.contains(document.activeElement) ? document.activeElement.textContent : '';
  const active = activeStates.includes(job.status);
  const buttons = [
    action('Run', () => change('start', job.id), active),
    action('Cancel', async () => {
      await change('stop', job.id);
      await showLog(job);
    }, !['waiting', 'running'].includes(job.status)),
    action('Edit', () => edit(job.id), active),
    action('Schedule', () => openSchedule(job)),
    action('Key file', () => marker(job.id), active),
    action('Log', () => showLog(job)),
    action('Delete', () => {
      if (window.confirm('Delete job “' + job.name + '”? USB data will be kept.')) {
        return deleteJob(job);
      }
    }, active),
  ];
  actionMenu.setAttribute('aria-label', 'Actions for ' + job.name);
  actionMenu.replaceChildren(...buttons);
  if (focused) {
    const enabled = buttons.filter((button) => !button.disabled);
    (enabled.find((button) => button.textContent === focused) || enabled[0]).focus({ preventScroll: true });
  }
}

function toggleActions(job, trigger) {
  if (openActionMenu?.trigger === trigger) {
    closeActions(true);
    return;
  }
  closeActions();
  openActionMenu = { job, trigger };
  populateActions(job);
  actionMenu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  positionActions();
  actionMenu.querySelector('button:not(:disabled)').focus({ preventScroll: true });
}

function timestamp(value) {
  const time = document.createElement('time');
  time.className = 'timestamp';
  time.dateTime = value.replace(' ', 'T');
  time.textContent = value;
  return time;
}

function usbRates(job) {
  const sample = job.usbIO;
  const previous = usbSamples.get(job.id);
  if (sample) usbSamples.set(job.id, sample);
  else usbSamples.delete(job.id);
  if (!sample || previous?.mount !== sample.mount) return ['—', '—'];
  const seconds = sample.time - previous.time;
  if (seconds <= 0 || seconds > 15) return ['—', '—'];
  // Linux reports both disk counters in 512-byte sectors.
  return ['read', 'written'].map((key) => {
    const sectors = sample[key] - previous[key];
    return sectors >= 0 ? (sectors * 512 / seconds / 1e6).toFixed(1) : '—';
  });
}

function formatFreeSpace(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 MB';
  if (bytes < 1e6) return '<1 MB';
  if (bytes < 1e9) return (bytes / 1e6).toFixed(1) + ' MB';
  if (bytes < 1e12) return (bytes / 1e9).toFixed(1) + ' GB';
  return (bytes / 1e12).toFixed(2) + ' TB';
}

function render(jobs) {
  const next = JSON.stringify(jobs);
  if (next === signature) return;
  signature = next;
  $('counts').textContent = jobs.filter((job) => activeStates.includes(job.status) && job.status !== 'waiting').length +
    ' running · ' + jobs.filter((job) => job.status === 'waiting').length + ' queued';
  const body = $('jobs');
  const columns = body.closest('table').tHead.rows[0].cells.length;
  const previous = new Map(Array.from(body.rows, (row) => [row.dataset.jobId, row]));
  for (const [index, job] of jobs.entries()) {
    let row = previous.get(job.id);
    if (!row) {
      row = body.insertRow(index);
      row.dataset.jobId = job.id;
      for (let column = 0; column < columns; column++) row.insertCell();
      const actions = row.cells[columns - 1];
      actions.className = 'actions';
      const trigger = actions.appendChild(document.createElement('button'));
      trigger.type = 'button';
      trigger.className = 'actions-toggle';
      trigger.textContent = 'Actions';
      trigger.setAttribute('aria-controls', actionMenu.id);
      trigger.setAttribute('aria-expanded', 'false');
    } else if (row !== body.rows[index]) {
      body.insertBefore(row, body.rows[index]);
    }
    previous.delete(job.id);
    const [name, state, drive, read, write, usage, free, started, success, actions] = row.cells;
    name.className = 'job-name';
    name.textContent = job.name;
    state.textContent = labels[job.status] || job.status;
    if (job.status === 'running' && job.currentSource && job.totalSources) {
      state.textContent += ` (${job.currentSource}/${job.totalSources})`;
    }
    if (job.status === 'warning' && job.warningThreshold) {
      state.appendChild(document.createElement('small')).textContent =
        `USB usage exceeded ${job.warningThreshold}% at backup completion.`;
    }
    const notice = scheduleNotices.get(job.id);
    if (notice) {
      const button = state.appendChild(action(notice, () => openSchedule(job)));
      button.className = 'schedule-notice';
      button.title = 'Review the DSM task before the next scheduled backup.';
    }
    state.dataset.state = job.status;
    drive.className = 'drive-status';
    if (job.driveConflict) {
      drive.textContent = 'Multiple matching drives. Connect only one at a time.';
    } else if (job.driveCompleted) {
      drive.replaceChildren('Last completed ', timestamp(job.driveCompleted));
    } else {
      drive.textContent = job.driveFound ? 'Not yet completed' : 'Drive not found';
    }
    if (job.readOnly) drive.appendChild(document.createElement('strong')).textContent = 'Read-only';
    read.className = write.className = 'speed';
    [read.textContent, write.textContent] = usbRates(job);
    usage.className = free.className = 'capacity';
    usage.textContent = job.usbSpace?.usage ?? '—';
    usage.dataset.high = Boolean(job.usbSpace?.overLimit);
    usage.title = job.spaceThreshold === 100 ? 'Space warnings off' : `Warn above ${job.spaceThreshold}%`;
    free.textContent = formatFreeSpace(job.usbSpace?.freeBytes);
    started.replaceChildren(job.lastStarted ? timestamp(job.lastStarted) : '—');
    success.replaceChildren(job.lastSuccess ? timestamp(job.lastSuccess) : '—');
    const trigger = actions.firstElementChild;
    trigger.setAttribute('aria-label', 'Actions for ' + job.name);
    trigger.onclick = () => toggleActions(job, trigger);
    if (openActionMenu?.trigger === trigger &&
        (openActionMenu.job.status !== job.status || openActionMenu.job.name !== job.name)) {
      openActionMenu.job = job;
      populateActions(job);
    }
  }
  for (const [id, row] of previous) {
    usbSamples.delete(id);
    row.remove();
  }
  if (!jobs.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = columns;
    cell.textContent = 'No backup jobs yet.';
  }
  if (openActionMenu) {
    if (openActionMenu.trigger.isConnected) positionActions();
    else closeActions();
  }
}

async function checkForUpdates() {
  const update = await findUpdate($('installed-version').textContent);
  if (!update) return;
  $('available-version').textContent = update.version;
  $('update-release').href = update.page;
  $('update-download').href = update.download;
  // Don't interrupt an editor or password prompt opened while GitHub responded.
  const active = document.querySelector('dialog[open]');
  const show = () => $('update-dialog').showModal();
  if (active) active.addEventListener('close', show, { once: true });
  else show();
}

// Inspect only jobs that referenced a previous DSM task, once per app session.
// The normal Run action is independent of Task Scheduler.
async function reviewSchedule(job) {
  scheduleNotices.set(job.id, '');
  try {
    const task = await DsmSchedule.find(job);
    if (!task?.legacy) return;
    scheduleNotices.set(job.id, 'Update schedule');
  } catch {
    scheduleNotices.set(job.id, 'Review schedule');
  }
  signature = '';
  await refresh();
}

function setScheduleNotice(job, notice) {
  scheduleNotices.set(job.id, notice);
  signature = '';
  void refresh();
}

async function refresh() {
  if (loading) return;
  loading = true;
  try {
    const { jobs } = await request('list');
    render(jobs);
    for (const job of jobs) {
      if (job.legacySchedule && !scheduleNotices.has(job.id)) void reviewSchedule(job);
    }
    if ($('feedback').textContent.startsWith('Connecting to DSM')) feedback('');
    if (logId) await refreshLog(logId);
  } catch (error) {
    feedback(error.message, true);
  } finally {
    loading = false;
  }
}

async function refreshShares() {
  const list = $('share-list');
  try {
    const { sources } = await request('choices');
    const items = sources.map(({ path, readable }) => {
      const item = document.createElement('li');
      item.textContent = path + (readable ? '' : ' (backup access unavailable)');
      return item;
    });
    if (!items.length) {
      const item = document.createElement('li');
      item.textContent = 'No shared folders found.';
      items.push(item);
    }
    list.replaceChildren(...items);
  } catch (error) {
    const item = document.createElement('li');
    item.textContent = error.message;
    list.replaceChildren(item);
  }
}

async function change(actionName, id) {
  feedback((await request(actionName, id, 'POST')).trim());
  if (actionName === 'delete' && logId === id) $('closelog').click();
  await refresh();
}

async function deleteJob(job) {
  const { jobs } = await request('list');
  if (jobs.some(({ id, status }) => id === job.id && activeStates.includes(status))) {
    throw new Error('The backup is running or queued.');
  }
  await DsmSchedule.remove(job);
  await change('delete', job.id);
}

const log = $('log');
const autoScroll = $('log-autoscroll');

function followLog() {
  if (logId && autoScroll.checked) log.scrollTop = log.scrollHeight;
}

autoScroll.onchange = followLog;
// The log also resizes when the table or permissions panel changes height.
if (typeof ResizeObserver === 'function') new ResizeObserver(followLog).observe(log);
else window.addEventListener('resize', followLog);

async function refreshLog(id) {
  let text;
  try { text = (await request('log', id)).trimEnd() || 'No log yet.'; }
  catch (error) { text = error.message; }
  if (logId === id && log.textContent !== text) {
    const position = log.scrollTop;
    log.textContent = text;
    log.scrollTop = autoScroll.checked ? log.scrollHeight : position;
  }
}

async function showLog(job) {
  if (logId !== job.id) log.textContent = '';
  logId = job.id;
  $('logtitle').textContent = $('logtitle').title = 'Log · ' + job.name;
  $('logpanel').hidden = false;
  await refreshLog(job.id);
}

$('editor').addEventListener('cancel', (event) => {
  if (savingJob) event.preventDefault();
});

async function edit(id = '') {
  const [values, choices] = await Promise.all([
    id ? request('edit', id) : request('key'),
    request('choices'),
  ]);
  const [name, key, ...selected] = id ? values.trimEnd().split('\n') : ['', values.trim()];
  const options = selected[0]?.startsWith('options=') ? selected.shift().slice(8).split(',') : [];
  if ($('editor').open) return;
  editId = id;
  $('edit-title').textContent = id ? 'Edit backup' : 'Create backup';
  $('name').value = name;
  $('key').value = key;
  $('delete-first').checked = options[0] === '1';
  $('space-threshold').value = options[2] ?? $('space-threshold').defaultValue;
  $('edit-error').textContent = '';
  for (const label of $('sources').querySelectorAll('label')) label.remove();
  const access = new Map(choices.sources.map(({ path, readable }) => [path, readable]));
  for (const source of [...new Set([...access.keys(), ...selected])].sort()) {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = source;
    checkbox.checked = selected.includes(source);
    checkbox.disabled = !access.get(source) && !checkbox.checked;
    label.append(checkbox, ' ' + source + (access.get(source) ? '' : ' (backup access unavailable)'));
    $('sources').append(label);
  }
  $('editor').showModal();
}

async function marker(id) {
  const [values, choices] = await Promise.all([request('edit', id), request('choices')]);
  if ($('marker').open) return;
  markerId = id;
  $('markername').textContent = '.drvky-mirror-' + values.split('\n')[1];
  $('drive').replaceChildren(...choices.drives.map((path) => new Option(path, path)));
  $('marker-error').textContent = choices.drives.length ? '' : 'No USB drive found.';
  $('marker').showModal();
}

function scheduleInputs(task) {
  const values = DsmSchedule.formValues(task);
  const secure = window.location.protocol === 'https:';
  previousTaskId = task?.legacy ? task.id : null;
  const updating = previousTaskId !== null;
  const editable = values.supported && secure && !updating;
  $('schedule-title').textContent = updating ? 'Update existing DSM task' : 'Schedule in DSM Task Scheduler';
  $('schedule-fields').hidden = updating;
  $('schedule-enabled').checked = values.enabled;
  $('schedule-time').value = values.time;
  for (const box of $('schedule-days').querySelectorAll('input')) {
    box.checked = values.days.includes(Number(box.value));
  }
  for (const field of ['schedule-enabled', 'schedule-time', 'schedule-days']) {
    $(field).disabled = !editable;
  }
  $('schedule-password').disabled = $('schedule-save').disabled = !secure || (!updating && !editable);
  $('schedule-save').textContent = updating ? 'Update schedule' : 'Save schedule';
  $('schedule-remove').hidden = !task;
  $('schedule-remove').disabled = !secure;
  $('schedule-message').textContent = !secure
    ? 'Open DSM over HTTPS to edit schedules.'
    : updating ? 'This task points to a removed script. Confirm once to update the command. The app will verify the schedule, notifications and current state after saving. The task is ' + (values.enabled ? 'enabled.' : 'disabled.')
    : !values.supported ? 'Edit this advanced schedule in DSM Task Scheduler.' : '';
}

async function openSchedule(job) {
  if (scheduleBusy || $('schedule').open) return;
  scheduleBusy = true;
  try {
    const task = await DsmSchedule.find(job);
    scheduleJob = job;
    $('schedule-job').textContent = job.name;
    $('schedule-password').value = '';
    scheduleInputs(task);
    $('schedule').showModal();
  } finally {
    scheduleBusy = false;
  }
}

$('schedule-form').onsubmit = async (event) => {
  event.preventDefault();
  if (scheduleBusy || !scheduleJob || $('schedule-save').disabled) return;
  scheduleBusy = true;
  $('schedule-save').disabled = true;
  feedback('');
  $('schedule-message').textContent = 'Saving the schedule in DSM…';
  const password = $('schedule-password').value;
  $('schedule-password').value = '';
  try {
    if (previousTaskId !== null) {
      await DsmSchedule.migrate(scheduleJob, previousTaskId, password);
    } else {
      const days = [...$('schedule-days').querySelectorAll('input:checked')].map((input) => Number(input.value));
      await DsmSchedule.save(scheduleJob, {
        time: $('schedule-time').value,
        enabled: $('schedule-enabled').checked,
        days,
      }, password);
    }
    setScheduleNotice(scheduleJob, '');
    $('schedule').close();
    feedback('Schedule saved in DSM Task Scheduler.');
  } catch (error) {
    $('schedule-message').textContent = error.message;
    if (error.reviewSchedule) {
      // DSM accepted the write. Reopen to read the current task before making further changes.
      $('schedule-password').disabled = $('schedule-remove').disabled = true;
      setScheduleNotice(scheduleJob, 'Review schedule');
      feedback(error.message, true);
    }
  } finally {
    $('schedule-save').disabled = $('schedule-password').disabled;
    scheduleBusy = false;
  }
};

$('schedule-remove').onclick = async () => {
  if (scheduleBusy || !scheduleJob || !window.confirm('Remove the schedule for this backup?')) return;
  scheduleBusy = true;
  try {
    await DsmSchedule.remove(scheduleJob);
    setScheduleNotice(scheduleJob, '');
    $('schedule').close();
    feedback('Schedule removed from DSM Task Scheduler.');
  } catch (error) {
    $('schedule-message').textContent = error.message;
  } finally {
    scheduleBusy = false;
  }
};
$('schedule').addEventListener('cancel', (event) => {
  if (scheduleBusy) event.preventDefault();
});
$('schedule').addEventListener('close', () => {
  $('schedule-password').value = '';
  scheduleJob = null;
});

$('settings').onsubmit = async (event) => {
  event.preventDefault();
  if (savingJob) return;
  savingJob = true;
  const submit = event.submitter;
  submit.disabled = true;
  $('settings').querySelector('[data-close]').disabled = true;
  try {
    const sources = [...$('sources').querySelectorAll('input:checked')].map((input) => input.value);
    const name = $('name').value;
    const key = $('key').value;
    const threshold = $('space-threshold').valueAsNumber;
    const options = `options=${Number($('delete-first').checked)},0,${threshold}`;
    const body = [name, key, options, ...sources].join('\n');
    await request('save', editId, 'POST', body);
    $('editor').close();
    feedback('Job saved.');
    await refresh();
  } catch (error) {
    $('edit-error').textContent = error.message;
  } finally {
    savingJob = false;
    $('settings').querySelector('[data-close]').disabled = false;
    submit.disabled = false;
  }
};
$('markerform').onsubmit = async (event) => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  try {
    feedback((await request('marker', markerId, 'POST', $('drive').value)).trim());
    $('marker').close();
  } catch (error) {
    $('marker-error').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
};
async function copyText(field) {
  try {
    await navigator.clipboard.writeText(field.value);
    return true;
  } catch {
    field.select();
    return document.execCommand('copy');
  }
}

async function loadPermissionsScript() {
  const field = $('permissions-script');
  if (field.value) return;
  try {
    const response = await fetch('assets/grant-permissions.txt', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    field.value = await response.text();
    $('copy-permissions').disabled = false;
    $('permissions-feedback').textContent = '';
  } catch {
    $('permissions-feedback').textContent = 'Could not load the script.';
  }
}

$('copy-permissions').onclick = async () => {
  const copied = await copyText($('permissions-script'));
  $('permissions-feedback').textContent = copied ? 'Copied.' : 'Script selected. Press Ctrl+C or Command+C to copy.';
};

function updateRightsButton() {
  $('run-permissions').disabled = rightsBusy;
  $('run-permissions').textContent = DsmRights.pending() ? 'Check status' : 'Grant share permissions';
}

async function watchRights(id) {
  const until = Date.now() + 120000;
  $('rights-feedback').textContent = 'Waiting for the permissions task…';
  while (Date.now() < until) {
    const result = await DsmRights.completed(id);
    if (result) {
      $('rights-output').hidden = false;
      $('rights-output').textContent = 'Exit code ' + result.exit + '\n' +
        (result.output || 'No additional output.');
      await DsmRights.remove(id);
      await request('rights-clear', id, 'POST');
      DsmRights.forget(id);
      $('rights-feedback').textContent = result.exit === 0
        ? 'Share permissions granted. Temporary task removed.'
        : 'The permissions task reported errors. Temporary task removed.';
      await refreshShares();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2200));
  }
  $('rights-feedback').textContent = 'DSM has yet to report a result. Check the status again.';
}

async function runRightsOperation(operation) {
  rightsBusy = true;
  updateRightsButton();
  try {
    await operation();
  } catch (error) {
    $('rights-feedback').textContent = error.message;
  } finally {
    rightsBusy = false;
    updateRightsButton();
  }
}

$('run-permissions').onclick = () => {
  if (rightsBusy) return;
  if (window.location.protocol !== 'https:') {
    $('rights-feedback').textContent = 'Open DSM over HTTPS to grant share permissions.';
    return;
  }
  const pending = DsmRights.pending();
  if (pending) {
    void runRightsOperation(() => watchRights(pending));
  } else {
    $('rights-password').value = '';
    $('rights-dialog').showModal();
  }
};
$('rights-form').onsubmit = (event) => {
  event.preventDefault();
  if (rightsBusy) return;
  const password = $('rights-password').value;
  $('rights-password').value = '';
  $('rights-dialog').close();
  $('rights-output').hidden = true;
  $('rights-feedback').textContent = 'Creating a temporary root task in DSM…';
  void runRightsOperation(async () => watchRights(await DsmRights.requestRun(password)));
};
$('rights-dialog').addEventListener('close', () => { $('rights-password').value = ''; });
for (const button of document.querySelectorAll('[data-close]')) {
  button.onclick = () => {
    if (button.dataset.close !== 'schedule' || !scheduleBusy) $(button.dataset.close).close();
  };
}
$('help').onclick = () => $('help-dialog').showModal();
$('new').onclick = () => edit().catch((error) => feedback(error.message, true));
$('refresh').onclick = () => {
  void refresh();
  if ($('share-overview').open) {
    void refreshShares();
    void loadPermissionsScript();
  }
};
$('share-overview').addEventListener('toggle', () => {
  if ($('share-overview').open) {
    void refreshShares();
    const pending = DsmRights.pending();
    if (pending && !rightsBusy && window.location.protocol === 'https:') {
      void runRightsOperation(() => watchRights(pending));
    }
  }
});
$('manual-permissions').addEventListener('toggle', () => {
  if ($('manual-permissions').open) void loadPermissionsScript();
});
$('closelog').onclick = () => { logId = ''; $('logpanel').hidden = true; };
document.addEventListener('pointerdown', (event) => {
  if (openActionMenu && !actionMenu.contains(event.target) && !openActionMenu.trigger.contains(event.target)) {
    closeActions();
  }
});
document.addEventListener('keydown', (event) => {
  if (openActionMenu && event.key === 'Escape') {
    event.preventDefault();
    closeActions(true);
  }
});
actionMenu.addEventListener('focusout', (event) => {
  if (event.relatedTarget && !actionMenu.contains(event.relatedTarget) && event.relatedTarget !== openActionMenu?.trigger) {
    closeActions();
  }
});
document.addEventListener('scroll', (event) => {
  if (event.target !== actionMenu) closeActions();
}, true);
window.addEventListener('resize', () => closeActions());
void refresh();
void checkForUpdates();
updateRightsButton();
setInterval(() => {
  const frame = window.frameElement;
  if (!document.hidden && (!frame || frame.getClientRects().length)) void refresh();
}, 5000);
