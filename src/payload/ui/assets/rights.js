'use strict';

// Both administrator operations use separate disabled, short-lived tasks.
// Verify the full command before starting or removing a task, including on reload.
function temporaryTask(repair) {
  const scriptHash = '40b15f156d571c6420b12b292bad57bda203029b2b1b7f7b63f58d13f1fe405f';
  const taskApi = 'SYNO.Core.TaskScheduler';
  const key = repair ? 'synosimpleusbmirror.repairRun' : 'synosimpleusbmirror.permissionRun';
  const operation = repair ? 'repair' : 'permissions';
  const startKey = key + '.started';
  const asset = '/var/packages/synosimpleusbmirror/target/ui/assets/grant-permissions.txt';
  const valid = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
  const taskName = (id) => (repair ? 'USBMirror Repair ' : 'USBMirror Permissions ') + id;
  const quote = (text) => "'" + text.replace(/'/g, "'\\''") + "'";

  function rootCommand(id, target) {
    if (!valid(id)) throw new Error('Invalid run ID.');
    const writer = [
      'set -e',
      'umask 077',
      'dir=/var/packages/synosimpleusbmirror/var/mirror/rights',
      'mkdir -p -- "$dir"',
      'tmp=$(mktemp "$dir/.result.XXXXXX")',
      "trap 'rm -f -- \"$tmp\"' EXIT",
      'cat > "$tmp"',
      'mv -f -- "$tmp" "$dir/' + id + '.result"',
    ].join('\n');

    if (repair) {
      // Run the pinned helper in a subshell. Only the result code goes to
      // the temporary task record. The package worker logs all diagnostics.
      return [
        'export PATH=/usr/bin:/bin:/usr/sbin:/sbin',
        'unset BASH_ENV ENV',
        '(', DsmSchedule.repairScript(target), ')',
        'code=$?',
        'printf "%s\\n" "$code" | su -s /bin/bash -c ' + quote(writer) + ' synosimpleusbmirror || exit 74',
        'exit "$code"',
      ].join('\n');
    }

    return [
      "/bin/bash <<'USBMIRROR_RIGHTS_RUN'",
      'export PATH=/usr/syno/sbin:/usr/syno/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      'unset BASH_ENV ENV',
      'umask 077',
      'account=$(stat -Lc %U /var/packages/synosimpleusbmirror/target/bin/run-backup) || exit 1',
      'case "$account" in synosimpleusbmirror|sc-synosimpleusbmirror) ;; *) exit 1 ;; esac',
      'apply_rights() {',
      '    if ! { exec 9>/run/synosimpleusbmirror-rights.lock; } || ! flock -n 9; then',
      "        echo 'A permissions task is already running or the lock is unavailable.' >&2",
      '        return 73',
      '    fi',
      '    payload=$(cat ' + asset + ') || return 1',
      '    digest=$(printf %s "$payload" | sha256sum) || return 1',
      '    if [[ "${digest%% *}" != "' + scriptHash + '" ]]; then',
      "        echo 'The permissions script checksum does not match.' >&2",
      '        return 1',
      '    fi',
      '    printf \'%s\\n\' "$payload" | /bin/bash',
      '}',
      'output=$(apply_rights 2>&1)',
      'code=$?',
      'printf \'%s\\n\' "$output"',
      'writer=' + quote(writer),
      '{ printf \'%s\\n\' "$code"; printf %s "$output" | tail -c 65536; } |',
      '    su -s /bin/bash -c "$writer" "$account" || exit 74',
      'exit "$code"',
      'USBMIRROR_RIGHTS_RUN',
    ].join('\n');
  }

  function pending() {
    const id = localStorage.getItem(key);
    return valid(id) ? id : null;
  }

  function forget(id) {
    if (pending() === id) {
      localStorage.removeItem(key);
      localStorage.removeItem(startKey);
      if (repair) localStorage.removeItem(key + '.target');
    }
  }

  async function findTask(id) {
    const limit = 100;
    const matches = [];
    for (let offset = 0; ; offset += limit) {
      const page = await DsmSchedule.webApi(taskApi, 3, 'list', { sort_by: 'name', sort_direction: 'ASC', offset, limit });
      if (!Array.isArray(page?.tasks)) throw new Error('DSM did not return a task list.');
      matches.push(...page.tasks.filter((task) => task.name === taskName(id)));
      if (page.tasks.length < limit || offset + page.tasks.length >= Number(page.total)) break;
    }
    if (!matches.length) return null;
    const candidate = matches[0];
    if (matches.length !== 1 || candidate.real_owner !== 'root' || candidate.type !== 'script' ||
        !/^\d+$/.test(String(candidate.id))) throw new Error('The temporary DSM task could not be uniquely identified.');
    const task = await DsmSchedule.webApi(taskApi, 4, 'get', { id: candidate.id, real_owner: 'root' });
    const extra = typeof task?.extra === 'string' ? JSON.parse(task.extra) : task?.extra;
    if (String(task?.id) !== String(candidate.id) || task.name !== taskName(id) ||
        task.real_owner !== 'root' || task.enable !== false ||
        extra?.script?.replace(/\r\n/g, '\n').trim() !== rootCommand(id,
          repair ? JSON.parse(localStorage.getItem(key + '.target')) : undefined)) {
      throw new Error('The temporary DSM task does not match the expected script.');
    }
    return task;
  }

  async function remove(id) {
    const task = await findTask(id);
    if (!task) return;
    await DsmSchedule.webApi(taskApi, 2, 'delete', {
      tasks: JSON.stringify([{ id: task.id, real_owner: 'root' }]),
    });
    if (await findTask(id)) throw new Error('DSM still lists the temporary task.');
  }

  async function requestRun(password, target) {
    if (window.location.protocol !== 'https:') throw new Error('Open DSM over HTTPS to run this task.');
    if (!password) throw new Error('Enter your DSM password to confirm.');
    if (pending()) throw new Error('A ' + operation + ' task is still pending.');
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
    const script = rootCommand(id, target);
    const auth = await DsmSchedule.webApi('SYNO.Core.User.PasswordConfirm', 2, 'auth', { password });
    if (typeof auth?.SynoConfirmPWToken !== 'string' || !auth.SynoConfirmPWToken) {
      throw new Error('DSM did not return password confirmation.');
    }

    if (pending()) throw new Error('A ' + operation + ' task is still pending.');
    if (repair) localStorage.setItem(key + '.target', JSON.stringify(target));
    localStorage.setItem(startKey, String(Math.floor(Date.now() / 1000)));
    localStorage.setItem(key, id);
    try {
      await DsmSchedule.webApi(taskApi + '.Root', 4, 'create', {
        name: taskName(id), owner: 'root', real_owner: 'root', enable: false, type: 'script',
        schedule: JSON.stringify({
          date_type: 0, repeat_date: 1001, week_day: '0,1,2,3,4,5,6', hour: 0, minute: 0,
          repeat_hour: 0, repeat_min: 0, last_work_hour: 0, monthly_week: '[]',
        }),
        extra: JSON.stringify({ notify_enable: false, notify_mail: '', notify_if_error: false, script }),
        SynoConfirmPWToken: auth.SynoConfirmPWToken,
      });
    } catch (error) {
      if (error.dsmRejected && !await findTask(id)) forget(id);
      throw error;
    }
    const task = await findTask(id);
    if (!task) throw new Error('DSM has not confirmed the temporary task yet.');
    try {
      await DsmSchedule.webApi(taskApi, 2, 'run', {
        tasks: JSON.stringify([{ id: task.id, real_owner: 'root' }]),
      });
    } catch (error) {
      if (error.dsmRejected) {
        await remove(id);
        forget(id);
      }
      throw error;
    }
    return id;
  }

  async function readResult(id) {
    if (!valid(id)) throw new Error('Invalid run ID.');
    const token = window.parent.SYNO?.SDS?.Session?.SynoToken;
    const response = await fetch('api.cgi?rights-result=' + id, {
      credentials: 'same-origin', cache: 'no-store',
      headers: { 'X-USB-Mirror-Request': '1', ...(token ? { 'X-SYNO-TOKEN': token } : {}) },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error((await response.text()).trim());
    const [code, ...output] = (await response.text()).split('\n');
    if (!/^\d{1,3}$/.test(code) || Number(code) > 255) throw new Error('DSM returned an invalid result.');
    return { exit: Number(code), output: output.join('\n').trimEnd() };
  }

  async function completed(id) {
    const result = await readResult(id);
    if (result) return result;
    const task = await findTask(id);
    if (!task) {
      if (repair) return { exit: 1, output: 'The temporary repair task was not found.' };
      return null;
    }
    const history = await DsmSchedule.webApi(taskApi, 1, 'get_history_status_list', { id: task.id })
      .catch((error) => { if (error.dsmRejected) return null; throw error; });
    if (!Array.isArray(history)) return null;
    const started = Number(localStorage.getItem(startKey));
    const terminal = started > 0 && history.find((run) =>
      Number(run.timestamp) >= started && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(run.stop_time) &&
      /^\d{1,3}$/.test(String(run.exit_code)));
    if (!terminal) return null;
    return await readResult(id) || {
      exit: Number(terminal.exit_code),
      output: 'DSM reports that the task ended. The app did not receive a result file.',
    };
  }

  return { pending, forget, requestRun, completed, remove, rootCommand };
}

const DsmRights = temporaryTask(false);
const DsmRepair = temporaryTask(true);
