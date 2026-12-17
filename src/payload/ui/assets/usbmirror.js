'use strict';

const $ = (id) => document.getElementById(id);
const labels = {
  never: 'Ready', waiting: 'Queued', running: 'Running',
  cancelling: 'Cancelling', finalizing: 'Flushing writes',
  cancelled: 'Cancelled', interrupted: 'Interrupted', success: 'Succeeded', error: 'Failed',
};
const activeStates = ['waiting', 'running', 'cancelling', 'finalizing'];
let editId = '';
let markerId = '';
let logId = '';
let loading = false;
let signature = '';
let scheduleJob = null;
let scheduleBusy = false;
let rightsBusy = false;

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
  button.textContent = label;
  button.disabled = Boolean(disabled);
  button.onclick = () => Promise.resolve().then(handler)
    .catch((error) => feedback(error.message, true));
  return button;
}

function render(jobs) {
  const next = JSON.stringify(jobs);
  if (next === signature) return;
  signature = next;
  $('counts').textContent = jobs.filter((job) => activeStates.includes(job.status) && job.status !== 'waiting').length +
    ' running · ' + jobs.filter((job) => job.status === 'waiting').length + ' queued';
  $('jobs').replaceChildren();
  if (!jobs.length) {
    const row = $('jobs').insertRow();
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.textContent = 'No backup jobs yet.';
  }
  for (const job of jobs) {
    const row = $('jobs').insertRow();
    row.insertCell().textContent = job.name;
    const state = row.insertCell();
    state.textContent = labels[job.status] || job.status;
    state.dataset.state = job.status;
    row.insertCell().textContent = job.updated || '—';
    const controls = row.insertCell().appendChild(document.createElement('div'));
    controls.className = 'row-actions';
    const active = activeStates.includes(job.status);
    controls.append(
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
    );
  }
}

async function refresh() {
  if (loading) return;
  loading = true;
  try {
    const { jobs } = await request('list');
    render(jobs);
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

async function refreshLog(id) {
  let text;
  try { text = (await request('log', id)).trimEnd() || 'No log yet.'; }
  catch (error) { text = error.message; }
  if (logId === id && $('log').textContent !== text) {
    const log = $('log');
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    log.textContent = text;
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
}

async function showLog(job) {
  logId = job.id;
  $('logtitle').textContent = 'Log · ' + job.name;
  $('logpanel').hidden = false;
  await refreshLog(job.id);
}

async function edit(id = '') {
  const [values, choices] = await Promise.all([
    id ? request('edit', id) : request('key'),
    request('choices'),
  ]);
  if ($('editor').open) return;
  editId = id;
  const [name, key, ...selected] = id ? values.trimEnd().split('\n') : ['', values.trim()];
  $('edit-title').textContent = id ? 'Edit backup' : 'Create backup';
  $('name').value = name;
  $('key').value = key;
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

function scheduleInputs(values, hasTask) {
  const secure = window.location.protocol === 'https:';
  const editable = values.supported && secure;
  $('schedule-enabled').checked = values.enabled;
  $('schedule-time').value = values.time;
  for (const box of $('schedule-days').querySelectorAll('input')) {
    box.checked = values.days.includes(Number(box.value));
  }
  for (const field of ['schedule-enabled', 'schedule-time', 'schedule-days', 'schedule-password', 'schedule-save']) {
    $(field).disabled = !editable;
  }
  $('schedule-remove').hidden = !hasTask;
  $('schedule-remove').disabled = !secure;
  $('schedule-message').textContent = !secure
    ? 'Open DSM over HTTPS to edit schedules.'
    : values.supported ? '' : 'Edit this advanced schedule in DSM Task Scheduler.';
}

async function openSchedule(job) {
  if (scheduleBusy || $('schedule').open) return;
  scheduleBusy = true;
  try {
    const task = await DsmSchedule.find(job);
    scheduleJob = job;
    $('schedule-job').textContent = job.name;
    $('schedule-password').value = '';
    scheduleInputs(DsmSchedule.formValues(task), Boolean(task));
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
  $('schedule-message').textContent = 'Saving the schedule in DSM…';
  const password = $('schedule-password').value;
  $('schedule-password').value = '';
  try {
    const days = [...$('schedule-days').querySelectorAll('input:checked')].map((input) => Number(input.value));
    await DsmSchedule.save(scheduleJob, {
      time: $('schedule-time').value,
      enabled: $('schedule-enabled').checked,
      days,
    }, password);
    $('schedule').close();
    feedback('Schedule saved in DSM Task Scheduler.');
  } catch (error) {
    $('schedule-message').textContent = error.message;
  } finally {
    $('schedule-save').disabled = false;
    scheduleBusy = false;
  }
};

$('schedule-remove').onclick = async () => {
  if (scheduleBusy || !scheduleJob || !window.confirm('Remove the schedule for this backup?')) return;
  scheduleBusy = true;
  try {
    await DsmSchedule.remove(scheduleJob);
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
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const sources = [...$('sources').querySelectorAll('input:checked')].map((input) => input.value);
    await request('save', editId, 'POST', [$('name').value, $('key').value, ...sources].join('\n'));
    $('editor').close();
    feedback('Job saved.');
    await refresh();
  } catch (error) {
    $('edit-error').textContent = error.message;
  } finally {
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
    const response = await fetch('assets/grant-permissions.txt');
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
void refresh();
updateRightsButton();
setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
